use serde_json::Value;
use std::{
    io::{self, BufRead, BufReader, ErrorKind, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_millis(25);
const DEADLINE: Duration = Duration::from_millis(1400);
const MAX_RESPONSE: usize = 64 * 1024;

pub(super) fn request(
    port: u16,
    key: &str,
    body: &str,
    cancelled: impl Fn() -> bool,
    progress: impl FnMut(&str),
) -> Result<Option<Value>, String> {
    if cancelled() {
        return Ok(None);
    }
    let started = Instant::now();
    // This socket can only reach the local engine. Dropping it cancels its generation.
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut socket = TcpStream::connect_timeout(&addr, POLL).map_err(|err| err.to_string())?;
    socket.set_write_timeout(Some(POLL)).map_err(|err| err.to_string())?;
    socket.set_read_timeout(Some(POLL)).map_err(|err| err.to_string())?;
    let wire = format!(
        "POST /infill HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {key}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len(),
    );
    socket.write_all(wire.as_bytes()).map_err(|err| err.to_string())?;
    let mut received = 0;
    let reader = |buffer: &mut [u8]| loop {
        if cancelled() {
            return Err(io::Error::new(ErrorKind::ConnectionAborted, "Подсказка отменена"));
        }
        if started.elapsed() >= DEADLINE {
            return Err(io::Error::new(ErrorKind::TimedOut, "Истекло время генерации подсказки"));
        }
        match socket.read(buffer) {
            Ok(count) => {
                received += count;
                if received > MAX_RESPONSE {
                    return Err(io::Error::new(ErrorKind::InvalidData, "Ответ модели слишком велик"));
                }
                return Ok(count);
            }
            Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
            Err(err) => return Err(err),
        }
    };
    let response = read_http(BufReader::new(FromFn(reader)), progress);
    if cancelled() { Ok(None) } else { response.map(Some) }
}

struct FromFn<F>(F);
impl<F: FnMut(&mut [u8]) -> io::Result<usize>> Read for FromFn<F> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> { (self.0)(buffer) }
}

fn read_http(mut reader: impl BufRead, mut progress: impl FnMut(&str)) -> Result<Value, String> {
    let mut header = String::new();
    reader.read_line(&mut header).map_err(|err| err.to_string())?;
    let status = header.split_whitespace().nth(1).and_then(|code| code.parse::<u16>().ok())
        .ok_or("Неизвестный HTTP-статус движка локальных подсказок")?;
    if status != 200 {
        return Err(format!("Движок локальных подсказок вернул HTTP {status}"));
    }
    let mut chunked = false;
    let mut stream = false;
    loop {
        header.clear();
        if reader.read_line(&mut header).map_err(|err| err.to_string())? == 0 {
            return Err("Неполные заголовки ответа модели".into());
        }
        if header == "\r\n" {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("Transfer-Encoding") {
                chunked = value.trim().eq_ignore_ascii_case("chunked");
            }
            if name.eq_ignore_ascii_case("Content-Type") {
                stream = value.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("text/event-stream");
            }
        }
    }

    let mut response = Vec::new();
    let mut generated = String::new();
    let mut buffer = [0; 4096];
    loop {
        if chunked {
            header.clear();
            reader.read_line(&mut header).map_err(|err| err.to_string())?;
            let size = usize::from_str_radix(header.split(';').next().unwrap_or("").trim(), 16)
                .ok().filter(|size| *size <= MAX_RESPONSE).ok_or("Неверная длина фрагмента ответа модели")?;
            if size == 0 {
                break;
            }
            let start = response.len();
            response.resize(start + size, 0);
            reader.read_exact(&mut response[start..]).map_err(|err| err.to_string())?;
            let mut end = [0; 2];
            reader.read_exact(&mut end).map_err(|err| err.to_string())?;
            if end != *b"\r\n" {
                return Err("Неполный фрагмент ответа модели".into());
            }
        } else {
            let count = reader.read(&mut buffer).map_err(|err| err.to_string())?;
            if count == 0 {
                break;
            }
            response.extend_from_slice(&buffer[..count]);
        }
        if stream {
            let mut parsed = 0;
            while let Some(offset) = response[parsed..].iter().position(|byte| *byte == b'\n') {
                let end = parsed + offset;
                let line = &response[parsed..end];
                parsed = end + 1;
                let Some(data) = line.strip_prefix(b"data: ") else { continue };
                if data == b"[DONE]" || data == b"[DONE]\r" {
                    return Err("Поток модели завершился без финального ответа".into());
                }
                let mut event: Value = serde_json::from_slice(data).map_err(|_| "Некорректный фрагмент ответа модели")?;
                if let Some(delta) = event["content"].as_str().filter(|text| !text.is_empty()) {
                    generated.push_str(delta);
                    progress(&generated);
                }
                if event["stop"] == true {
                    event["content"] = Value::String(generated);
                    return Ok(event);
                }
            }
            response.drain(..parsed);
        }
    }
    if stream {
        return Err("Поток модели завершился без финального ответа".into());
    }
    serde_json::from_slice(&response).map_err(|_| "Некорректный ответ движка локальных подсказок".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, sync::mpsc, thread};

    #[test]
    fn reads_split_events_and_keeps_the_real_stop_reason() {
        let mut response = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
        for chunk in [
            &b"data: {\"content\":\"look"[..],
            &b"up()\",\"stop\":false}\r\n\r\n"[..],
            &b"data: {\"content\":\"\",\"stop\":true,\"stop_type\":\"limit\"}\n\n"[..],
        ] {
            write!(response, "{:x}\r\n", chunk.len()).unwrap();
            response.extend_from_slice(chunk);
            response.extend_from_slice(b"\r\n");
        }
        let mut previews = Vec::new();
        let final_response = read_http(&response[..], |text| previews.push(text.to_owned())).unwrap();
        assert_eq!(previews, ["lookup()"]);
        assert_eq!(final_response["content"], "lookup()");
        assert_eq!(final_response["stop_type"], "limit");
        assert!(read_http(&response[..response.len() - 8], |_| {}).is_err());
    }

    #[test]
    fn delivers_progress_before_the_end_and_drops_a_cancelled_request() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (preview, seen) = mpsc::channel();
        thread::scope(|scope| {
            let server = scope.spawn(|| {
                let (mut socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut header = String::new();
                let mut reader = BufReader::new(&mut socket);
                while header != "\r\n" {
                    header.clear();
                    assert!(reader.read_line(&mut header).unwrap() > 0);
                }
                reader.read_exact(&mut [0; 2]).unwrap();
                socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: {\"content\":\"ready()\",\"stop\":false}\n\n").unwrap();
                assert_eq!(socket.read(&mut [0u8; 1]).unwrap(), 0);
            });
            let cancelled = std::cell::Cell::new(false);
            let response = request(port, "test", "{}", || cancelled.get(), |text| {
                preview.send(text.to_owned()).unwrap();
                cancelled.set(true);
            }).unwrap();
            assert!(response.is_none());
            assert_eq!(seen.try_recv().unwrap(), "ready()");
            server.join().unwrap();
        });
    }
}
