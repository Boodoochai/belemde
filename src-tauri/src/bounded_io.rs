//! Bounded, cancellable reads for auxiliary private stores.
use std::{fs::File, io::{self, Read}, path::Path, sync::atomic::{AtomicBool, Ordering}};

pub fn read(path: &Path, limit: usize, cancel: Option<&AtomicBool>) -> io::Result<Vec<u8>> {
    let check_cancel = || {
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            Err(io::Error::new(io::ErrorKind::Interrupted, "Cancelled"))
        } else { Ok(()) }
    };
    check_cancel()?;
    let mut input = File::open(path)?;
    let metadata = input.metadata()?;
    if !metadata.is_file() || metadata.len() > limit as u64 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "File exceeds bounded read"));
    }
    let mut bytes = Vec::with_capacity((metadata.len() as usize).min(limit));
    let mut buffer = [0u8; 65536];
    loop {
        check_cancel()?;
        let allowed = limit.saturating_sub(bytes.len()).saturating_add(1).min(buffer.len());
        let count = input.read(&mut buffer[..allowed])?;
        if count == 0 { return Ok(bytes); }
        if count > limit.saturating_sub(bytes.len()) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "File grew beyond bounded read"));
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::atomic::AtomicUsize, time::{SystemTime, UNIX_EPOCH}};
    static NEXT_FILE: AtomicUsize = AtomicUsize::new(0);
    fn file() -> std::path::PathBuf {
        let count = NEXT_FILE.fetch_add(1, Ordering::Relaxed);
        let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("bounded-{}-{time}-{count}", std::process::id()))
    }
    #[test]
    fn exact_limit_and_empty_file_are_read_without_truncation() {
        let path = file();
        fs::write(&path, b"1234").unwrap();
        assert_eq!(read(&path, 4, None).unwrap(), b"1234");
        assert_eq!(read(&path, 3, None).unwrap_err().kind(), io::ErrorKind::InvalidData);
        fs::write(&path, b"").unwrap();
        assert!(read(&path, 0, None).unwrap().is_empty());
        fs::remove_file(path).unwrap();
    }
    #[test]
    fn cancelled_and_large_sparse_files_are_rejected_before_allocation() {
        let path = file();
        let input = File::create(&path).unwrap();
        input.set_len(128 * 1024 * 1024).unwrap();
        drop(input);
        assert_eq!(read(&path, 1024, None).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(read(&path, 128 * 1024 * 1024, Some(&AtomicBool::new(true))).unwrap_err().kind(), io::ErrorKind::Interrupted);
        fs::remove_file(path).unwrap();
    }
}
