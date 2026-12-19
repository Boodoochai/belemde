//! Optional loopback-only Competitive Companion inbox. Receiving never edits contest files.
use crate::{runner, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
pub const DEFAULT_PORT: u16 = 27121;
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_INBOX: usize = 64 * 1024 * 1024;
type Sink = Arc<dyn Fn(Value) + Send + Sync>;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub url: String,
    pub group: String,
    pub title: String,
    pub problem_code: String,
    pub time_limit_ms: Option<u64>,
    pub memory_limit_mb: Option<u64>,
    pub interactive: bool,
    pub input_mode: String,
    pub output_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub round_size: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub statement_media: Option<StatementMedia>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct StatementMedia {
    pub saved: usize,
    pub total: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sample {
    pub input: String,
    pub output: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Batch {
    pub id: String,
    pub size: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Problem {
    pub name: String,
    pub source: Source,
    pub tests: Vec<Sample>,
    pub batch: Batch,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub statement: Option<crate::codeforces::Statement>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub problem: Problem,
}
#[derive(Clone, Serialize, Deserialize)]
struct Inbox {
    enabled: bool,
    port: u16,
    entries: Vec<Entry>,
}
impl Default for Inbox {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PORT,
            entries: vec![],
        }
    }
}
fn short(text: &str, max: usize) -> bool {
    text.encode_utf16().count() <= max && !text.chars().any(|c| c < ' ' && c != '\t')
}
pub fn canonical_url(text: &str) -> Result<String, String> {
    if text.len() > 4096 {
        return Err("Ссылка задачи слишком длинная".into());
    }
    let mut u = url::Url::parse(text).map_err(|_| "Некорректная ссылка задачи")?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err("Нужна HTTP(S)-ссылка задачи без пароля".into());
    }
    u.set_fragment(None);
    let host = u.host_str().unwrap().to_lowercase();
    if host == "codeforces.com" || host.ends_with(".codeforces.com") {
        let parts: Vec<_> = u.path().split('/').filter(|p| !p.is_empty()).collect();
        let code = match parts.as_slice() {
            ["contest", n, "problem", p] | ["problemset", "problem", n, p] => {
                Some(("contest", *n, *p))
            }
            ["gym", n, "problem", p] | ["problemset", "gymProblem", n, p] => Some(("gym", *n, *p)),
            _ => None,
        };
        if let Some((kind, n, p)) = code {
            return Ok(format!("https://codeforces.com/{kind}/{n}/problem/{p}"));
        }
    }
    if host == "atcoder.jp" || host == "www.atcoder.jp" {
        u.set_query(None);
    }
    Ok(u.to_string())
}
pub fn valid_source(value: &Value) -> bool {
    let Ok(s) = serde_json::from_value::<Source>(value.clone()) else {
        return false;
    };
    canonical_url(&s.url).is_ok_and(|url| url == s.url)
        && short(&s.group, 512)
        && short(&s.title, 512)
        && short(&s.problem_code, 16)
        && s.time_limit_ms.is_none_or(|n| (1..=600000).contains(&n))
        && s.memory_limit_mb.is_none_or(|n| (1..=1048576).contains(&n))
        && matches!(s.input_mode.as_str(), "stdin" | "file" | "regex")
        && matches!(s.output_mode.as_str(), "stdout" | "file")
        && s.round_size.is_none_or(|n| (2..=128).contains(&n))
        && s.statement_media.is_none_or(|media| {
            crate::codeforces::valid_problem(&s.url) && media.saved <= media.total && media.total <= 32
        })
}
fn optional_limit(v: &Value, max: u64) -> Result<Option<u64>, String> {
    if v.is_null() || v == 0 {
        return Ok(None);
    }
    v.as_u64()
        .filter(|n| *n <= max && *n > 0)
        .map(Some)
        .ok_or("Недопустимый лимит задачи".into())
}
pub fn normalize(v: &Value) -> Result<Problem, String> {
    let name = v["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && short(s, 512))
        .ok_or("Некорректное название задачи")?
        .to_string();
    let group = v["group"]
        .as_str()
        .filter(|s| short(s, 512))
        .ok_or("Некорректное название контеста")?
        .to_string();
    let url = canonical_url(v["url"].as_str().ok_or("Нет ссылки задачи")?)?;
    let tests = v["tests"]
        .as_array()
        .filter(|t| t.len() <= 64)
        .ok_or("Не более 64 примеров на задачу")?;
    let tests = tests
        .iter()
        .map(|t| {
            let input = t["input"]
                .as_str()
                .filter(|s| s.len() <= 1048576)
                .ok_or("Ввод примера должен быть текстом до 1 МиБ")?;
            let output = t["output"]
                .as_str()
                .filter(|s| s.len() <= 1048576)
                .ok_or("Ответ примера должен быть текстом до 1 МиБ")?;
            Ok(Sample {
                input: input.into(),
                output: output.into(),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let mut code = regex::Regex::new(r"^([A-Za-z]{1,3}[0-9]{0,2})\s*[.\-:]\s+")
        .unwrap()
        .captures(&name)
        .map(|c| c[1].to_uppercase())
        .unwrap_or_default();
    if let Ok(u) = url::Url::parse(&url) {
        let parts: Vec<_> = u.path().split('/').filter(|p| !p.is_empty()).collect();
        if u.host_str() == Some("codeforces.com") {
            code = parts.last().unwrap_or(&"").to_uppercase();
        } else if u.host_str() == Some("atcoder.jp") && code.is_empty() {
            code = parts
                .last()
                .and_then(|p| p.rsplit('_').next())
                .filter(|p| p.len() <= 3 && p.chars().all(|c| c.is_ascii_alphabetic()))
                .unwrap_or("")
                .to_uppercase();
        }
    }
    if !short(&code, 16) {
        code.clear();
    }
    let mut source = Source {
        url,
        group,
        title: name.clone(),
        problem_code: code,
        time_limit_ms: optional_limit(&v["timeLimit"], 600000)?,
        memory_limit_mb: optional_limit(&v["memoryLimit"], 1048576)?,
        interactive: match v.get("interactive") {
            None => false,
            Some(Value::Bool(b)) => *b,
            _ => return Err("Некорректный тип задачи".into()),
        },
        input_mode: v["input"]["type"].as_str().unwrap_or("stdin").into(),
        output_mode: v["output"]["type"].as_str().unwrap_or("stdout").into(),
        round_size: None,
        statement_media: None,
    };
    if !valid_source(&json!(source)) {
        return Err("Некорректные сведения задачи".into());
    }
    let batch = if v.get("batch").is_none() {
        Batch {
            id: runner::hash(source.url.as_bytes()),
            size: 1,
        }
    } else {
        Batch {
            id: v["batch"]["id"]
                .as_str()
                .filter(|s| !s.is_empty() && short(s, 128))
                .ok_or("Некорректный идентификатор пакета")?
                .into(),
            size: v["batch"]["size"]
                .as_u64()
                .filter(|n| (1..=128).contains(n))
                .ok_or("В пакете должно быть 1–128 задач")? as usize,
        }
    };
    let statement = v.get("statement").map(|value| {
        serde_json::from_value::<crate::codeforces::Statement>(value.clone())
            .ok()
            .filter(|statement| crate::codeforces::valid_problem(&source.url) && crate::codeforces::valid_statement(statement))
            .ok_or("Некорректное условие Codeforces")
    }).transpose()?;
    source.round_size = (batch.size > 1).then_some(batch.size);
    Ok(Problem {
        name,
        source,
        tests,
        batch,
        statement,
    })
}
struct Running {
    address: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}
pub struct Manager {
    path: PathBuf,
    inbox: Arc<Mutex<Inbox>>,
    running: Mutex<Option<Running>>,
    sink: Sink,
    error: Arc<Mutex<Option<String>>>,
    blocked: bool,
    codeforces: Arc<crate::codeforces_link::Link>,
}
impl Manager {
    pub fn new(data: PathBuf, sink: Sink) -> Self {
        let path = data.join("companion.json");
        let loaded = (|| -> Result<Inbox, String> {
            if !path.exists() {
                return Ok(Inbox::default());
            }
            if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_INBOX as u64 {
                return Err("Файл входящих превышает 64 МиБ".into());
            }
            let bytes = fs::read(&path).map_err(|e| e.to_string())?;
            let i: Inbox = serde_json::from_slice(&bytes)
                .map_err(|_| "Файл входящих повреждён; сохранён без изменений")?;
            if i.port < 1024
                || i.entries.len() > 128
                || i.entries.iter().any(|e| {
                    e.id != runner::hash(&serde_json::to_vec(&e.problem).unwrap_or_default())
                        || !valid_source(&json!(e.problem.source))
                        || e.problem.statement.as_ref().is_some_and(|statement| {
                            !crate::codeforces::valid_problem(&e.problem.source.url) || !crate::codeforces::valid_statement(statement)
                        })
                        || !short(&e.problem.name, 512)
                        || e.problem.tests.len() > 64
                        || e.problem
                            .tests
                            .iter()
                            .any(|s| s.input.len() > 1048576 || s.output.len() > 1048576)
                })
            {
                return Err("Некорректные входящие; файл сохранён без изменений".into());
            }
            Ok(i)
        })();
        let blocked = loaded.is_err();
        let error = loaded.as_ref().err().cloned();
        let inbox = loaded.unwrap_or_default();
        let enabled = inbox.enabled;
        let port = inbox.port;
        let manager = Self {
            path,
            inbox: Arc::new(Mutex::new(inbox)),
            running: Mutex::new(None),
            sink,
            error: Arc::new(Mutex::new(error)),
            blocked,
            codeforces: Arc::new(crate::codeforces_link::Link::new(data.join("codeforces-link.json"))),
        };
        if enabled {
            if let Err(e) = manager.start(port) {
                *manager.error.lock().unwrap() = Some(e);
            }
        }
        manager
    }
    fn save(path: &PathBuf, inbox: &Inbox) -> Result<(), String> {
        let data = serde_json::to_vec(inbox).map_err(|e| e.to_string())?;
        if data.len() > MAX_INBOX {
            return Err("Входящие заполнены (64 МиБ)".into());
        }
        storage::atomic_write(path, &data)
    }
    pub fn status(&self) -> Result<Value, String> {
        let running = self.running.lock().map_err(|_| "Receiver lock")?;
        let inbox = self.inbox.lock().map_err(|_| "Inbox lock")?;
        let entries: Vec<_> = inbox.entries.iter().map(|entry| {
            let problem = &entry.problem;
            let mut source = problem.source.clone();
            if let Some(statement) = &problem.statement {
                source.statement_media = Some(StatementMedia {
                    saved: statement.images.len(),
                    total: statement.image_count.unwrap_or(statement.images.len()),
                });
            }
            json!({"id":entry.id,"hasStatement":problem.statement.is_some(),
                "problem":{"name":problem.name,"source":source,"tests":problem.tests,"batch":problem.batch}})
        }).collect();
        Ok(
            json!({"enabled":inbox.enabled,"active":running.as_ref().is_some_and(|r|!r.thread.is_finished()),"port":inbox.port,"entries":entries,"error":*self.error.lock().map_err(|_|"Receiver error lock")?}),
        )
    }
    pub fn start(&self, port: u16) -> Result<Value, String> {
        if self.blocked {
            return Err(
                "Файл companion.json повреждён; восстановите его из копии. Остальная IDE работает."
                    .into(),
            );
        }
        if port != 0 && port < 1024 {
            return Err("Порт должен быть от 1024 до 65535".into());
        }
        let mut running = self.running.lock().map_err(|_| "Receiver lock")?;
        if running.as_ref().is_some_and(|r| !r.thread.is_finished()) {
            drop(running);
            return self.status();
        }
        if let Some(old) = running.take() {
            let _ = old.thread.join();
        }
        let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,port)).map_err(|_|format!("Не удалось открыть локальный порт {port}. Закройте другой приёмник или выберите другой порт."))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let address = listener.local_addr().map_err(|e| e.to_string())?;
        {
            let mut inbox = self.inbox.lock().map_err(|_| "Inbox lock")?;
            let mut next = inbox.clone();
            next.port = port;
            next.enabled = true;
            Self::save(&self.path, &next)?;
            *inbox = next;
        }
        let stop = Arc::new(AtomicBool::new(false));
        let cancel = stop.clone();
        let inbox = self.inbox.clone();
        let path = self.path.clone();
        let sink = self.sink.clone();
        let error = self.error.clone();
        let codeforces = self.codeforces.clone();
        let thread = thread::Builder::new()
            .name("companion-inbox".into())
            .spawn(move || {
                while !cancel.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, peer)) => {
                            if !cancel.load(Ordering::SeqCst) && peer.ip().is_loopback() {
                                serve(&mut stream, port, &cancel, &inbox, &path, &sink, &error, &codeforces)
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(20))
                        }
                        Err(e)
                            if matches!(
                                e.kind(),
                                std::io::ErrorKind::Interrupted
                                    | std::io::ErrorKind::ConnectionAborted
                                    | std::io::ErrorKind::ConnectionReset
                            ) => {}
                        Err(e) => {
                            report_error(&error, &sink, format!("Ошибка приёмника: {e}"));
                            break;
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        *running = Some(Running {
            address,
            stop,
            thread,
        });
        *self.error.lock().map_err(|_| "Receiver error lock")? = None;
        drop(running);
        self.status()
    }
    pub fn shutdown(&self) {
        if let Ok(mut slot) = self.running.lock() {
            if let Some(r) = slot.take() {
                r.stop.store(true, Ordering::SeqCst);
                self.codeforces.stop();
                let _ = TcpStream::connect_timeout(&r.address, Duration::from_millis(100));
                let _ = r.thread.join();
            }
        }
    }
    pub fn codeforces(&self, action: &str, request: Value) -> Result<Value, String> {
        let port = self.inbox.lock().map_err(|_| "Inbox lock")?.port;
        if action == "pair" {
            self.start(port)?;
        }
        let mut status = self.codeforces.command(action, request)?;
        status["port"] = json!(port);
        Ok(status)
    }
    pub fn command(
        &self,
        action: &str,
        port: Option<u16>,
        ids: Vec<String>,
    ) -> Result<Value, String> {
        match action {
            "status" => {}
            "start" => return self.start(port.unwrap_or(DEFAULT_PORT)),
            "stop" | "ack" | "clear" => {
                if self.blocked {
                    return Err("Повреждённые входящие оставлены без изменений".into());
                }
                if ids.len() > 128 {
                    return Err("Слишком много идентификаторов".into());
                }
                {
                    let mut inbox = self.inbox.lock().map_err(|_| "Inbox lock")?;
                    let mut next = inbox.clone();
                    match action {
                        "stop" => next.enabled = false,
                        "clear" => next.entries.clear(),
                        _ => {
                            for entry in next.entries.iter().filter(|e| ids.contains(&e.id)) {
                                if let Some(statement) = &entry.problem.statement {
                                    let profile = self.path.parent().ok_or("Нет папки профиля")?;
                                    crate::codeforces::cache_statement(profile, &entry.problem.source.url, statement)?;
                                }
                            }
                            next.entries.retain(|e| !ids.contains(&e.id));
                        }
                    }
                    Self::save(&self.path, &next)?;
                    *inbox = next;
                }
                if action == "stop" {
                    self.shutdown();
                }
            }
            _ => return Err("Неизвестное действие импорта".into()),
        }
        self.status()
    }
}
impl Drop for Manager {
    fn drop(&mut self) {
        self.shutdown();
    }
}
fn origin_allowed(origin: &str) -> bool {
    if origin.bytes().any(|b| b <= 32 || b >= 127) {
        return false;
    }
    url::Url::parse(origin).is_ok_and(|u| {
        matches!(u.scheme(), "chrome-extension" | "moz-extension")
            && u.host_str().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && matches!(u.path(), "" | "/")
            && u.query().is_none()
            && u.fragment().is_none()
    })
}
fn response(stream: &mut TcpStream, code: u16, origin: Option<&str>, body: Value) {
    let body = if code == 204 {
        String::new()
    } else {
        body.to_string()
    };
    let cors = origin
        .map(|o| format!("Access-Control-Allow-Origin: {o}\r\nVary: Origin\r\n"))
        .unwrap_or_default();
    let reason = match code {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        403 => "Forbidden",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        426 => "Upgrade Required",
        429 => "Too Many Requests",
        _ => "Service Unavailable",
    };
    let _=write!(stream,"HTTP/1.1 {code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Private-Network: true\r\n{cors}\r\n{body}",body.len());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}
fn serve(
    stream: &mut TcpStream,
    port: u16,
    stop: &Arc<AtomicBool>,
    inbox: &Mutex<Inbox>,
    path: &PathBuf,
    sink: &Sink,
    error: &Mutex<Option<String>>,
    codeforces: &Arc<crate::codeforces_link::Link>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut bytes = vec![];
    let end = loop {
        if let Some(i) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if bytes.len() > 16384 || !read_more(stream, &mut bytes, stop, deadline) {
            response(
                stream,
                400,
                None,
                json!({"error":"Неверный HTTP-заголовок"}),
            );
            return;
        }
    };
    if end > 16384 {
        response(
            stream,
            413,
            None,
            json!({"error":"Заголовок слишком большой"}),
        );
        return;
    }
    let Ok(header) = std::str::from_utf8(&bytes[..end]) else {
        response(
            stream,
            400,
            None,
            json!({"error":"Неверный HTTP-заголовок"}),
        );
        return;
    };
    let mut lines = header.split("\r\n");
    let request = lines.next().unwrap_or("").to_string();
    let mut headers = std::collections::HashMap::new();
    for line in lines.filter(|s| !s.is_empty()) {
        let Some((key, value)) = line.split_once(':') else {
            response(
                stream,
                400,
                None,
                json!({"error":"Неверный HTTP-заголовок"}),
            );
            return;
        };
        let key = key.trim().to_ascii_lowercase();
        if headers.insert(key, value.trim().to_string()).is_some() {
            response(
                stream,
                400,
                None,
                json!({"error":"Повторный HTTP-заголовок"}),
            );
            return;
        }
    }
    let origin = headers.get("origin").cloned();
    if origin.as_ref().is_some_and(|o| !origin_allowed(o)) {
        response(
            stream,
            403,
            None,
            json!({"error":"Разрешены только запросы расширения или локальных инструментов"}),
        );
        return;
    }
    if !headers.get("host").is_some_and(|h| {
        h.eq_ignore_ascii_case(&format!("localhost:{port}")) || h == &format!("127.0.0.1:{port}")
    }) {
        response(
            stream,
            403,
            origin.as_deref(),
            json!({"error":"Неверный Host"}),
        );
        return;
    }
    if headers.contains_key("transfer-encoding")
        || headers
            .get("content-encoding")
            .is_some_and(|v| v != "identity")
    {
        response(
            stream,
            400,
            origin.as_deref(),
            json!({"error":"Нужен обычный JSON с Content-Length"}),
        );
        return;
    }
    if request == "GET /health HTTP/1.1" {
        response(stream, 200, origin.as_deref(), json!({"product":"belemde","codeforcesStatements":true,"codeforcesBatch":true,"codeforcesLink":true}));
        return;
    }
    if matches!(request.as_str(), "OPTIONS / HTTP/1.1" | "OPTIONS /cf/pair HTTP/1.1" | "OPTIONS /cf/next HTTP/1.1" | "OPTIONS /cf/finish HTTP/1.1" | "OPTIONS /cf/materials HTTP/1.1") {
        response(stream, 204, origin.as_deref(), Value::Null);
        return;
    }
    let materials = request == "POST /cf/materials HTTP/1.1";
    let link = materials || matches!(request.as_str(), "POST /cf/pair HTTP/1.1" | "POST /cf/next HTTP/1.1" | "POST /cf/finish HTTP/1.1");
    if request != "POST / HTTP/1.1" && !link {
        response(
            stream,
            405,
            origin.as_deref(),
            json!({"error":"Используйте POST /"}),
        );
        return;
    }
    let Some(length) = headers
        .get("content-length")
        .and_then(|n| n.parse::<usize>().ok())
        .filter(|n| *n > 0 && *n <= if link && !materials { 256 * 1024 } else { MAX_BODY })
    else {
        response(
            stream,
            413,
            origin.as_deref(),
            json!({"error":"Нужен JSON до 8 МиБ с Content-Length"}),
        );
        return;
    };
    while bytes.len() < end + length {
        if !read_more(stream, &mut bytes, stop, deadline) {
            response(
                stream,
                400,
                origin.as_deref(),
                json!({"error":"Неполное тело запроса"}),
            );
            return;
        }
    }
    if stop.load(Ordering::SeqCst) {
        return;
    }
    if link {
        let Some(origin) = origin.filter(|origin| origin.starts_with("chrome-extension://")) else {
            response(stream, 403, None, json!({"error":"Нужно подключённое расширение Chromium."}));
            return;
        };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes[end..end + length]) else {
            response(stream, 400, Some(&origin), json!({"error":"Некорректный JSON"}));
            return;
        };
        if request == "POST /cf/pair HTTP/1.1" {
            match codeforces.pair(&origin, &value) {
                Ok(result) => response(stream, 200, Some(&origin), result),
                Err(error) => response(stream, 403, Some(&origin), json!({"error":error})),
            }
            return;
        }
        let token = value["token"].as_str().unwrap_or("").to_owned();
        if !codeforces.authorize(&origin, &token) {
            response(stream, 403, Some(&origin), json!({"error":"Подключение отозвано или устарело."}));
            return;
        }
        if materials {
            match codeforces.save_materials(&origin, &token, value) {
                Ok(result) => response(stream, 200, Some(&origin), result),
                Err(error) => response(stream, 400, Some(&origin), json!({"error":error})),
            }
            return;
        }
        if request == "POST /cf/finish HTTP/1.1" {
            match codeforces.finish(&origin, &token, value) {
                Ok(result) => response(stream, 200, Some(&origin), result),
                Err(error) => response(stream, 400, Some(&origin), json!({"error":error})),
            }
            return;
        }
        let protocol = value["protocol"].as_u64().unwrap_or(0);
        if !matches!(protocol, 2..=6) {
            response(stream, 426, Some(&origin), json!({"error":"Обновите расширение belemde до 1.4.0."}));
            return;
        }
        let Ok(mut copy) = stream.try_clone() else {
            response(stream, 503, Some(&origin), json!({"error":"Соединение недоступно."}));
            return;
        };
        if !codeforces.reserve() {
            response(stream, 429, Some(&origin), json!({"error":"Вкладка подключения уже открыта."}));
            return;
        }
        let connection = Arc::clone(codeforces);
        let stopped = Arc::clone(stop);
        if thread::Builder::new().name("codeforces-link".into()).spawn(move || {
            connection.wait(&origin, &token, protocol, &stopped, |status, body| response(&mut copy, status, Some(&origin), body));
        }).is_err() {
            codeforces.release();
            response(stream, 503, None, json!({"error":"Не удалось подключить браузер."}));
        }
        return;
    }
    let parsed = serde_json::from_slice::<Value>(&bytes[end..end + length])
        .map_err(|_| "Некорректный JSON".to_string())
        .and_then(|v| {
            if let Some(batch) = v.get("problems") {
                let entries = batch.as_array().filter(|list| (1..=16).contains(&list.len()))
                    .ok_or("Пакет должен содержать от 1 до 16 задач")?;
                entries.iter().map(normalize).collect::<Result<Vec<_>, _>>()
            } else {
                normalize(&v).map(|problem| vec![problem])
            }
        });
    let problems = match parsed {
        Ok(p) => p,
        Err(e) => {
            report_error(error, sink, e.clone());
            response(stream, 400, origin.as_deref(), json!({"error":e}));
            return;
        }
    };
    let result = (|| -> Result<usize, String> {
        let mut inbox = inbox.lock().map_err(|_| "Inbox lock")?;
        let mut next = inbox.clone();
        for mut problem in problems {
            let old = next.entries.iter().position(|entry| entry.problem.source.url == problem.source.url);
            if let Some(index) = old {
                let previous = &next.entries[index].problem;
                problem.source.round_size = problem.source.round_size.max(previous.source.round_size);
                if problem.statement.is_none() && problem.batch.size == 1 && previous.batch.size > 1 {
                    problem.batch = previous.batch.clone();
                    problem.source.group = previous.source.group.clone();
                }
                if problem.statement.is_none() && problem.tests.is_empty() && previous.statement.is_some() {
                    let batch = problem.batch;
                    problem = previous.clone();
                    problem.batch = batch;
                }
                if let Some(previous_statement) = &previous.statement {
                    if let Some(statement) = &mut problem.statement {
                        crate::codeforces::keep_known_images(statement, previous_statement.clone());
                    } else {
                        problem.statement = Some(previous_statement.clone());
                    }
                }
            }
            if let Some(statement) = &mut problem.statement {
                if statement.image_count.is_some_and(|total| statement.images.len() < total) {
                    if let Some(cached) = path.parent().and_then(|profile| crate::codeforces::cached_statement(profile, &problem.source.url)) {
                        crate::codeforces::keep_known_images(statement, cached);
                    }
                }
            }
            let entry = Entry {
                id: runner::hash(&serde_json::to_vec(&problem).map_err(|e| e.to_string())?),
                problem,
            };
            if let Some(index) = old {
                next.entries[index] = entry;
            } else {
                if next.entries.len() >= 128 {
                    return Err("Входящие заполнены: сначала импортируйте или очистите задачи".into());
                }
                next.entries.push(entry);
            }
        }
        Manager::save(path, &next)?;
        let n = next.entries.len();
        *inbox = next;
        Ok(n)
    })();
    match result {
        Ok(n) => {
            if let Ok(mut old) = error.lock() {
                *old = None;
            }
            response(
                stream,
                200,
                origin.as_deref(),
                json!({"status":"accepted","queued":n}),
            );
            sink(json!({"event":"companion-change","data":{"pending":n}}));
        }
        Err(e) => {
            report_error(error, sink, e.clone());
            response(stream, 503, origin.as_deref(), json!({"error":e}))
        }
    }
}
fn report_error(error: &Mutex<Option<String>>, sink: &Sink, text: String) {
    if let Ok(mut old) = error.lock() {
        *old = Some(text.clone());
    }
    sink(json!({"event":"companion-change","data":{"error":text}}));
}
fn read_more(
    stream: &mut TcpStream,
    bytes: &mut Vec<u8>,
    stop: &AtomicBool,
    deadline: Instant,
) -> bool {
    let mut buffer = [0u8; 8192];
    while !stop.load(Ordering::SeqCst) && Instant::now() < deadline {
        match stream.read(&mut buffer) {
            Ok(0) => return false,
            Ok(n) => {
                bytes.extend_from_slice(&buffer[..n]);
                return true;
            }
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(_) => return false,
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    fn payload() -> Value {
        json!({"name":"A. Сумма 🐍","group":"Round","url":"https://codeforces.com/problemset/problem/123/A#x","timeLimit":1500,"memoryLimit":256,"tests":[{"input":"1 2\r\n","output":"3\r\n"}],"batch":{"id":"batch","size":2}})
    }
    #[test]
    fn normalization_preserves_exact_sample_bytes_and_canonical_identity() {
        let p = normalize(&payload()).unwrap();
        assert_eq!(p.source.url, "https://codeforces.com/contest/123/problem/A");
        assert_eq!(p.tests[0].input, "1 2\r\n");
        assert_eq!(p.source.problem_code, "A");
        assert!(valid_source(&json!(p.source)));
        for key in ["name", "url", "tests", "batch"] {
            let mut v = payload();
            v[key] = Value::Null;
            assert!(normalize(&v).is_err(), "{key}");
        }
        assert!(canonical_url("file:///c:/x").is_err());
        assert!(canonical_url("https://user:password@example.test/").is_err());
    }
    #[test]
    fn origins_cannot_be_web_pages_or_injected_headers() {
        assert!(origin_allowed("chrome-extension://abcdefghijkl"));
        assert!(origin_allowed("moz-extension://1234-5678"));
        for o in [
            "https://evil.test",
            "null",
            "chrome-extension://x/evil",
            "chrome-extension://x\r\nInjected: y",
        ] {
            assert!(!origin_allowed(o), "{o}");
        }
    }
    #[test]
    fn receiver_is_opt_in_and_corrupt_inbox_is_not_overwritten() {
        let data = std::env::temp_dir().join(format!("companion-corrupt-{}", std::process::id()));
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("companion.json"), b"broken").unwrap();
        let m = Manager::new(data.clone(), Arc::new(|_| {}));
        assert!(!m.status().unwrap()["active"].as_bool().unwrap());
        assert!(m.start(0).is_err());
        assert_eq!(fs::read(data.join("companion.json")).unwrap(), b"broken");
    }
    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "companion-http-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&p).unwrap();
        p
    }
    fn http(port: u16, method: &str, body: &str, extra: &str) -> String {
        let mut s = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(format!("{method} / HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: {}\r\n{extra}\r\n{body}",body.len()).as_bytes()).unwrap();
        let mut result = String::new();
        s.read_to_string(&mut result).unwrap();
        result
    }
    #[test]
    fn actual_http_persists_before_ack_and_repeated_url_replaces_only_the_inbox_receipt() {
        let data = temp();
        let m = Manager::new(data.clone(), Arc::new(|_| {}));
        assert!(!data.join("companion.json").exists());
        let port = m.start(0).unwrap()["port"].as_u64().unwrap() as u16;
        let response = http(
            port,
            "POST",
            &payload().to_string(),
            "Origin: chrome-extension://testextension\r\n",
        );
        assert!(response.starts_with("HTTP/1.1 200"));
        let first = m.status().unwrap()["entries"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let saved: Value =
            serde_json::from_slice(&fs::read(data.join("companion.json")).unwrap()).unwrap();
        assert_eq!(saved["entries"].as_array().unwrap().len(), 1);
        let mut changed = payload();
        changed["batch"]["id"] = json!("new-batch");
        assert!(http(port, "POST", &changed.to_string(), "").starts_with("HTTP/1.1 200"));
        m.command("ack", None, vec![first]).unwrap();
        assert_eq!(m.status().unwrap()["entries"].as_array().unwrap().len(), 1);
        drop(m);
        let reopened = Manager::new(data, Arc::new(|_| {}));
        assert_eq!(
            reopened.status().unwrap()["entries"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(reopened.status().unwrap()["active"], true);
        reopened.command("stop", None, vec![]).unwrap();
        assert_eq!(reopened.status().unwrap()["active"], false);
    }
    #[test]
    fn actual_http_rejects_web_origins_malformed_data_and_conflicting_port_without_queue_writes() {
        let m = Manager::new(temp(), Arc::new(|_| {}));
        let port = m.start(0).unwrap()["port"].as_u64().unwrap() as u16;
        assert!(
            http(port, "OPTIONS", "", "Origin: moz-extension://test\r\n")
                .starts_with("HTTP/1.1 204")
        );
        assert!(http(
            port,
            "POST",
            &payload().to_string(),
            "Origin: https://evil.test\r\n"
        )
        .starts_with("HTTP/1.1 403"));
        assert!(http(port, "POST", "{bad", "").starts_with("HTTP/1.1 400"));
        assert!(http(port, "GET", "", "").starts_with("HTTP/1.1 405"));
        assert!(
            http(port, "POST", "{}", "Transfer-Encoding: chunked\r\n").starts_with("HTTP/1.1 400")
        );
        assert!(
            http(port, "POST", "{}", "Content-Length: 100000000\r\n").starts_with("HTTP/1.1 400")
        );
        let second = Manager::new(temp(), Arc::new(|_| {}));
        assert!(second.start(port).is_err());
        assert_eq!(m.status().unwrap()["entries"].as_array().unwrap().len(), 0);
    }
    #[test]
    fn failed_inbox_storage_is_not_reported_as_http_success() {
        let data = temp();
        let m = Manager::new(data.clone(), Arc::new(|_| {}));
        let port = m.start(0).unwrap()["port"].as_u64().unwrap() as u16;
        fs::remove_file(data.join("companion.json")).unwrap();
        fs::create_dir(data.join("companion.json")).unwrap();
        assert!(http(port, "POST", &payload().to_string(), "").starts_with("HTTP/1.1 503"));
        assert_eq!(m.status().unwrap()["entries"].as_array().unwrap().len(), 0);
    }
}
