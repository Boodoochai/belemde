//! Bounded private source history. Restoration returns text and never writes a user file.
use crate::{runner::hash, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH},
};

const FORMAT: &str = "sport-ide/history/1";
const MAX_SOURCE: usize = 1024 * 1024;
const MAX_VERSIONS: usize = 20;
const MAX_DOCUMENT: usize = 22 * 1024 * 1024;
const MAX_GROUPS: usize = 100;
const MAX_TOTAL: u64 = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Entry { id: String, time: u64, reason: String, text: String }

#[derive(Serialize, Deserialize)]
struct Document { format: String, entries: Vec<Entry> }

fn valid_reason(reason: &str) -> bool {
    matches!(reason, "save" | "run" | "debug" | "before_restore" | "previous_save")
}
impl Document {
    fn load(file: &Path) -> Result<Self, String> {
        let bytes = match crate::bounded_io::read(file, MAX_DOCUMENT, None) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound =>
                return Ok(Self { format: FORMAT.into(), entries: Vec::new() }),
            Err(error) => return Err(format!("Не удалось прочитать историю: {error}")),
        };
        let doc: Self = serde_json::from_slice(&bytes)
            .map_err(|_| "История повреждена; исходный код не изменён")?;
        if doc.format != FORMAT || doc.entries.len() > MAX_VERSIONS {
            return Err("Неизвестный или повреждённый формат истории".into());
        }
        // Validate all entries before mutation. Never replace a damaged journal.
        for entry in &doc.entries {
            if entry.text.len() > MAX_SOURCE || !valid_reason(&entry.reason)
                || entry.id != hash(entry.text.as_bytes()) {
                return Err("Контрольная сумма или данные версии истории не совпадают".into());
            }
        }
        Ok(doc)
    }
    fn write(&mut self, file: &Path) -> Result<(), String> {
        if self.entries.len() > MAX_VERSIONS {
            self.entries.drain(..self.entries.len() - MAX_VERSIONS);
        }
        loop {
            let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
            // Escaped JSON can expand text six times. A count limit alone
            // did not guarantee that the next load could read the journal.
            if bytes.len() <= MAX_DOCUMENT { return storage::atomic_write(file, &bytes); }
            if self.entries.len() <= 1 { return Err("Версия истории превышает размер".into()); }
            self.entries.remove(0);
        }
    }
}
pub struct History { root: PathBuf, lock: Mutex<()> }
impl History {
    pub fn new(data: &Path) -> Self {
        Self { root: data.join("history"), lock: Mutex::new(()) }
    }
    fn file(&self, key: &str) -> Result<PathBuf, String> {
        if key.is_empty() || key.len() > 4096 || key.contains('\0') {
            return Err("Недопустимый файл истории".into());
        }
        Ok(self.root.join(format!("{}.json", hash(key.as_bytes()))))
    }
    pub fn command(&self, action: &str, key: &str, text: Option<&str>, reason: Option<&str>, revision: Option<&str>) -> Result<Value, String> {
        let _guard = self.lock.lock().map_err(|_| "History lock")?;
        let file = self.file(key)?;
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let mut doc = Document::load(&file)?;
        match action {
            "inherit" => {
                let previous = text.ok_or("Нет прежнего файла истории")?;
                let path = self.file(previous)?;
                if previous == key { return Ok(Value::Null); }
                doc.entries.extend(Document::load(&path)?.entries);
                doc.entries.sort_by_key(|entry| entry.time);
                doc.entries.dedup_by(|a, b| a.id == b.id);
            }
            "record" => {
                let text = text.ok_or("Нет кода")?;
                if text.len() > MAX_SOURCE { return Err("Код превышает 1 МиБ".into()); }
                let reason = reason.unwrap_or("save");
                if !valid_reason(reason) { return Err("Неизвестная причина снимка".into()); }
                let id = hash(text.as_bytes());
                if doc.entries.last().is_none_or(|entry| entry.id != id) {
                    doc.entries.push(Entry { id, text: text.into(), reason: reason.into(), time: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 });
                }
            }
            "read" => {
                let id = revision.ok_or("Нет версии")?;
                let entry = doc.entries.iter().rev().find(|entry| entry.id == id).ok_or("Версия больше не хранится")?;
                return Ok(json!(entry.text));
            }
            "list" => return Ok(Value::Array(doc.entries.iter().rev().map(|entry| json!({ "id": entry.id, "time": entry.time, "reason": entry.reason, "bytes": entry.text.len() })).collect())),
            _ => return Err("Неизвестная команда истории".into()),
        }
        doc.write(&file)?;
        self.prune(&file)?;
        Ok(Value::Null)
    }
    fn prune(&self, current: &Path) -> Result<(), String> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.root).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !entry.file_type().map_err(|e| e.to_string())?.is_file()
                || name.len() != 69 || !name.ends_with(".json")
                || !name[..64].bytes().all(|b| b.is_ascii_hexdigit()) { continue; }
            let metadata = entry.metadata().map_err(|e| e.to_string())?;
            files.push((entry.path(), metadata.modified().ok(), metadata.len()));
        }
        files.sort_by_key(|file| file.1);
        let mut bytes: u64 = files.iter().map(|file| file.2).sum();
        let mut count = files.len();
        for (path, _, size) in files {
            if bytes <= MAX_TOTAL && count <= MAX_GROUPS { break; }
            if path == current { continue; }
            fs::remove_file(path).map_err(|e| e.to_string())?;
            bytes = bytes.saturating_sub(size);
            count -= 1;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn history(name: &str) -> History {
        let root = std::env::temp_dir().join(format!("sport-history-{}-{name}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        History::new(&root)
    }
    #[test]
    fn history_deduplicates_bounds_and_checks_integrity() {
        let h = history("bounds");
        for n in 0..23 { h.command("record", "draft:test", Some(&n.to_string()), Some("run"), None).unwrap(); }
        let versions = h.command("list", "draft:test", None, None, None).unwrap();
        assert_eq!(versions.as_array().unwrap().len(), MAX_VERSIONS);
        let id = versions[0]["id"].as_str().unwrap();
        assert_eq!(h.command("read", "draft:test", None, None, Some(id)).unwrap(), "22");
        assert!(h.command("read", "draft:test", None, None, Some("missing")).is_err());
        h.command("record", "draft:test", Some("22"), Some("save"), None).unwrap();
        assert_eq!(h.command("list", "draft:test", None, None, None).unwrap().as_array().unwrap().len(), MAX_VERSIONS);
    }
    #[test]
    fn escaped_source_never_makes_its_journal_unreadable() {
        let h = history("escaped");
        for n in 0..6 {
            let text = format!("{n}{}", "\0".repeat(MAX_SOURCE - 1));
            h.command("record", "escaped", Some(&text), Some("run"), None).unwrap();
            let doc = Document::load(&h.file("escaped").unwrap()).unwrap();
            assert_eq!(doc.entries.last().unwrap().text, text);
            assert!(fs::metadata(h.file("escaped").unwrap()).unwrap().len() <= MAX_DOCUMENT as u64);
        }
    }
    #[test]
    fn damaged_entry_blocks_all_mutations_without_overwriting() {
        let h = history("corrupt");
        h.command("record", "bad", Some("original"), Some("save"), None).unwrap();
        let file = h.file("bad").unwrap();
        let mut doc = Document::load(&file).unwrap();
        doc.entries[0].text = "changed outside".into();
        let bytes = serde_json::to_vec(&doc).unwrap();
        fs::write(&file, &bytes).unwrap();
        for action in ["list", "record", "inherit"] {
            assert!(h.command(action, "bad", Some("next"), Some("run"), None).is_err());
            assert_eq!(fs::read(&file).unwrap(), bytes);
        }
    }
    #[test]
    fn inherit_validates_source_and_deduplicates_shared_versions() {
        let h = history("inherit");
        for key in ["draft", "file"] { h.command("record", key, Some("shared"), Some("save"), None).unwrap(); }
        h.command("record", "draft", Some("latest"), Some("run"), None).unwrap();
        h.command("inherit", "file", Some("draft"), None, None).unwrap();
        let versions = h.command("list", "file", None, None, None).unwrap();
        assert_eq!(versions.as_array().unwrap().len(), 2);
        assert_eq!(versions[0]["id"], hash(b"latest"));
        assert!(h.command("inherit", "file", Some(""), None, None).is_err());
    }
}
