//! Product services, independent of the window: explicit file grants and batch execution.
use crate::{
    runner::{self, Checker, Limits, Request, Response, Tool},
    storage,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

pub const MAX_DOCUMENT: usize = 16 * 1024 * 1024;
pub const MAX_SESSION: usize = 64 * 1024 * 1024;
pub const MAX_OUTPUT: usize = 1024 * 1024;

pub fn open_location_target(kind: &str, target: &str, access: &FileAccess) -> Result<String, String> {
    if target.len() > 4096 || target.chars().any(char::is_control) { return Err("Некорректный путь или ссылка".into()); }
    match kind {
        "url" => {
            let parsed = url::Url::parse(target).map_err(|_| "Некорректная ссылка")?;
            if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() { return Err("Разрешены только HTTP(S)-ссылки без пароля".into()); }
            Ok(parsed.to_string())
        }
        "file" => Ok(access.allowed_path(target)?.parent().ok_or("Нет папки файла")?.to_string_lossy().into_owned()),
        "folder" => Ok(access.allowed_folder(target)?.to_string_lossy().into_owned()),
        _ => Err("Неизвестное расположение".into()),
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct FileData {
    pub path: String,
    pub text: String,
    pub hash: String,
}

#[derive(Default, Clone)]
pub struct FileAccess {
    files: Arc<Mutex<HashSet<PathBuf>>>,
    directories: Arc<Mutex<HashSet<PathBuf>>>,
    writes: Arc<Mutex<()>>,
}

/// Normalize to a normal DOS path for display and tool compatibility, after canonicalization.
pub fn display_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_owned()
    }
}

fn normalized(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.to_string_lossy().contains('\0') {
        return Err("Нужен абсолютный путь к файлу".into());
    }
    if path.exists() {
        if !path.is_file() {
            return Err("Выберите обычный файл".into());
        }
        return path
            .canonicalize()
            .map(|p| display_path(&p))
            .map_err(|e| e.to_string());
    }
    let parent = path.parent().ok_or("Не удалось определить папку")?;
    let name = path.file_name().ok_or("Не указано имя файла")?;
    Ok(display_path(&parent.canonicalize().map_err(|e| e.to_string())?).join(name))
}

pub fn private_write_target(data: &Path, path: &Path) -> bool {
    let (Ok(data), Ok(path)) = (
        data.canonicalize().map(|p| display_path(&p)),
        normalized(path),
    ) else {
        return false;
    };
    #[cfg(windows)]
    let (data, path) = (
        PathBuf::from(data.to_string_lossy().to_lowercase()),
        PathBuf::from(path.to_string_lossy().to_lowercase()),
    );
    let Ok(relative) = path.strip_prefix(&data) else { return false };
    if ["runs", "tmp", "webview", "lsp", "lab", "file-edits", "codeforces-statements"]
        .iter().any(|name| relative.starts_with(name)) {
        return true;
    }
    let Some(name) = relative.to_str() else { return false };
    [
        "session.json",
        "session.lock",
        "window.json",
        "contests.json",
        "companion.json",
        "judge-submissions.json",
        "session-before-0.39.json",
        "workspace-previous.json",
        "draft-previous.json",
        "recovery-before-0.7.json",
        "session-v2-before-upgrade.json",
        "session-v3-before-upgrade.json",
    ]
    .contains(&name)
        || relative.components().count() == 1
            && (name.starts_with("session-invalid-") || name.starts_with("contest-conflict-"))
}

#[cfg(test)]
pub(crate) fn session_fixture() -> Value {
    let mut fixture: Value = serde_json::from_str(
        include_str!("../../tests/fixtures/product-0.4.json"),
    ).unwrap();
    if !cfg!(windows) {
        fixture["session"]["recent"][0]["path"] = "/Review/closed.py".into();
    }
    fixture
}

impl FileAccess {
    pub fn allowed_path(&self, path: &str) -> Result<PathBuf, String> {
        self.permitted(path)
    }
    pub fn allowed_folder(&self, path: &str) -> Result<PathBuf, String> {
        let p = Path::new(path);
        if !p.is_absolute() || !p.is_dir() {
            return Err("Папка недоступна".into());
        }
        let p = display_path(&p.canonicalize().map_err(|e| e.to_string())?);
        if !self.folder_permitted(&p)? {
            return Err("Сначала откройте папку в IDE".into());
        }
        Ok(p)
    }
    pub fn grant_folder(&self, path: &Path) -> Result<PathBuf, String> {
        if !path.is_absolute() || !path.is_dir() {
            return Err("Выберите существующую папку".into());
        }
        let path = display_path(&path.canonicalize().map_err(|e| e.to_string())?);
        self.directories
            .lock()
            .map_err(|_| "Folder grant lock")?
            .insert(path.clone());
        Ok(path)
    }
    fn folder_permitted(&self, path: &Path) -> Result<bool, String> {
        Ok(self
            .directories
            .lock()
            .map_err(|_| "Folder grant lock")?
            .iter()
            .any(|root| path.starts_with(root)))
    }
    pub fn read_folder(&self, path: &str) -> Result<Value, String> {
        let path = Path::new(path);
        if !path.is_absolute() || !path.is_dir() {
            return Err("Папка недоступна".into());
        }
        let path = display_path(&path.canonicalize().map_err(|e| e.to_string())?);
        if !self.folder_permitted(&path)? {
            return Err("Сначала выберите папку через «Открыть папку»".into());
        }
        let mut entries = Vec::new();
        for (index, entry) in fs::read_dir(&path).map_err(|e| e.to_string())?.enumerate() {
            let entry = entry.map_err(|e| e.to_string())?;
            if index >= 2000 {
                return Err(
                    "В папке больше 2000 элементов. Откройте вложенную папку отдельно.".into(),
                );
            }
            let canonical = match entry.path().canonicalize() {
                Ok(p) => display_path(&p),
                Err(_) => continue,
            };
            // Junctions/symlinks cannot expand the chosen folder grant.
            if !self.folder_permitted(&canonical)? {
                continue;
            }
            let directory = canonical.is_dir();
            if !directory && !canonical.is_file() {
                continue;
            }
            entries.push(serde_json::json!({"path":canonical,"name":entry.file_name().to_string_lossy(),"directory":directory}));
        }
        entries.sort_by(|a, b| {
            b["directory"]
                .as_bool()
                .cmp(&a["directory"].as_bool())
                .then_with(|| {
                    a["name"]
                        .as_str()
                        .unwrap()
                        .to_lowercase()
                        .cmp(&b["name"].as_str().unwrap().to_lowercase())
                })
        });
        Ok(serde_json::json!({"path":path,"entries":entries}))
    }
    /// Called only after a native user file choice, or for a validated own session.
    pub fn grant(&self, path: &Path) -> Result<PathBuf, String> {
        let path = normalized(path)?;
        self.files
            .lock()
            .map_err(|_| "File grant lock")?
            .insert(path.clone());
        Ok(path)
    }
    fn permitted(&self, path: &str) -> Result<PathBuf, String> {
        let path = normalized(Path::new(path))?;
        if !self.folder_permitted(&path)?
            && !self
                .files
                .lock()
                .map_err(|_| "File grant lock")?
                .contains(&path)
        {
            return Err("Сначала выберите этот файл через «Открыть» или «Сохранить как»".into());
        }
        Ok(path)
    }
    pub fn read(&self, path: &str) -> Result<FileData, String> {
        let path = self.permitted(path)?;
        if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_DOCUMENT as u64 {
            return Err("В первом MVP можно открыть файл размером до 16 МиБ".into());
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        let hash = runner::hash(&bytes);
        let text = String::from_utf8(bytes)
            .map_err(|_| "Файл не в UTF-8. Пересохраните его в UTF-8 и откройте снова")?;
        Ok(FileData {
            path: path.to_string_lossy().into_owned(),
            text,
            hash,
        })
    }
    pub fn save(&self, path: &str, text: &str, expected: Option<&str>) -> Result<String, String> {
        let _guard = self.writes.lock().map_err(|_| "File write lock")?;
        if text.len() > MAX_DOCUMENT {
            return Err("Файл превышает лимит 16 МиБ".into());
        }
        storage::save_checked(&self.permitted(path)?, text.as_bytes(), expected)
    }
    pub fn hash_granted(&self, path: &str) -> Result<String, String> {
        let path = self.permitted(path)?;
        if fs::metadata(&path).map_err(|e| e.to_string())?.len()
            > super::bundles::MAX_TRANSFER as u64
        {
            return Err("Файл превышает 64 МиБ".into());
        }
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        if bytes.len() > super::bundles::MAX_TRANSFER {
            return Err("Файл превышает 64 МиБ".into());
        }
        Ok(runner::hash(&bytes))
    }
    pub fn read_workspace(&self, path: &str) -> Result<FileData, String> {
        let path = self.permitted(path)?;
        if fs::metadata(&path).map_err(|e| e.to_string())?.len()
            > super::bundles::MAX_TRANSFER as u64
        {
            return Err("Набор превышает 64 МиБ".into());
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        let text = String::from_utf8(bytes.clone()).map_err(|_| "Набор должен быть в UTF-8")?;
        if !super::bundles::valid_workspace(&text) {
            return Err("Неверный формат сеанса".into());
        }
        Ok(FileData {
            path: path.to_string_lossy().into_owned(),
            text,
            hash: runner::hash(&bytes),
        })
    }
    pub fn read_transfer(&self, path: &str) -> Result<Vec<u8>, String> {
        let path = self.permitted(path)?;
        crate::bounded_io::read(&path, super::bundles::MAX_TRANSFER, None)
            .map_err(|e| format!("Не удалось прочитать архив: {e}"))
    }
    pub fn save_transfer(
        &self,
        path: &str,
        bytes: &[u8],
        expected: Option<&str>,
    ) -> Result<String, String> {
        let _guard = self.writes.lock().map_err(|_| "File write lock")?;
        if bytes.len() > super::bundles::MAX_TRANSFER {
            return Err("Файл превышает 64 МиБ".into());
        }
        storage::save_checked(&self.permitted(path)?, bytes, expected)
    }
}

pub fn checkpoint(data: &Path, session: &Value) -> Result<(), String> {
    if !valid_session(session) {
        return Err("Неверный формат резервной сессии".into());
    }
    let bytes = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SESSION {
        return Err("Резервная сессия превышает 64 МиБ".into());
    }
    storage::atomic_write(&data.join("workspace-previous.json"), &bytes)
}
pub fn previous_workspace(data: &Path, access: &FileAccess) -> Result<Option<Value>, String> {
    read_recovery(data, "workspace-previous.json", access)
}
fn read_recovery(data: &Path, name: &str, access: &FileAccess) -> Result<Option<Value>, String> {
    let path = data.join(name);
    if !path.exists() {
        return Ok(None);
    }
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_SESSION as u64 {
        return Err("Резервная сессия превышает 64 МиБ".into());
    }
    let mut value: Value = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if !valid_session(&value) {
        return Err("Резервная сессия повреждена".into());
    }
    for doc in value["docs"].as_array_mut().unwrap() {
        if let Some(path) = doc["path"].as_str().map(str::to_owned) {
            if access.grant(Path::new(&path)).is_err() {
                doc["path"] = Value::Null;
                doc["hash"] = "".into();
                doc["savedText"] = "".into();
            }
        }
    }
    if let Some(path) = value["workspace"]["path"].as_str().map(str::to_owned) {
        if access.grant(Path::new(&path)).is_err() {
            value["workspace"] = serde_json::json!({"path":null,"hash":"","dirty":true});
        }
    }
    if value["version"] == 4 {
        if let Some(folder) = value["folder"].as_str().map(str::to_owned) {
            if access.grant_folder(Path::new(&folder)).is_err() {
                value["folder"] = Value::Null;
            }
        }
    }
    Ok(Some(value))
}

pub fn checkpoint_draft(data: &Path, session: &Value) -> Result<(), String> {
    let single_file = session["docs"].as_array().map(Vec::len) == Some(1)
        && session["tasks"].as_array().map(Vec::len) == Some(1);
    let tabbed = session["editorLayout"]["root"].is_object()
        && session["editorLayout"]["focused"].as_str().is_some_and(safe_id);
    if !valid_session(session)
        || session["version"] != 4
        || !(single_file || tabbed)
        || !session["folder"].is_null()
        || session["recent"].as_array().map(Vec::len) != Some(0)
    {
        return Err("Неверный формат черновика".into());
    }
    let bytes = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SESSION {
        return Err("Черновик превышает 64 МиБ".into());
    }
    storage::atomic_write(&data.join("draft-previous.json"), &bytes)
}
pub fn previous_draft(data: &Path, access: &FileAccess) -> Result<Option<Value>, String> {
    read_recovery(data, "draft-previous.json", access)
}
pub fn archive_recovery(data: &Path, session: &Value) -> Result<(), String> {
    let path = data.join("recovery-before-0.7.json");
    if path.exists() {
        return Ok(());
    }
    if !valid_session(session) {
        return Err("Неверный формат прежних черновиков".into());
    }
    let bytes = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SESSION {
        return Err("Прежняя работа превышает 64 МиБ".into());
    }
    storage::atomic_write(&path, &bytes)
}
pub fn recovered_drafts(data: &Path, access: &FileAccess) -> Result<Option<Value>, String> {
    read_recovery(data, "recovery-before-0.7.json", access)
}
/// Desktop-only metadata. The shared CLI response remains byte-for-byte compatible in shape.
pub fn desktop_result(response: &Response) -> Value {
    let mut result = serde_json::to_value(response).unwrap();
    result["stdout_utf8_valid"] = Value::Bool(response.stdout_utf8_valid);
    result["cache_hit"] = Value::Bool(response.notes.iter().any(|n|n=="compile_cache=hit"));
    result["peak_memory_bytes"] = serde_json::json!(response.peak_memory_bytes);
    result["tool_version"] = serde_json::json!(response.tool_version);
    result["checker_mode"] = serde_json::json!(response.checker_mode);
    result["score"] = serde_json::json!(response.score);
    result["score_max"] = serde_json::json!(response.score_max);
    if response.notes.iter().any(|n| n == "custom_checker=check.cpp") {
        result["custom_checker"] = Value::Bool(true);
    }
    result
}
pub fn check_output(
    row: &Value,
    expected: Option<&str>,
    checker: &Checker,
) -> Result<Value, String> {
    check_output_answers(row, expected, &[], checker)
}
pub fn check_output_answers(
    row: &Value,
    expected: Option<&str>,
    alternatives: &[String],
    checker: &Checker,
) -> Result<Value, String> {
    let actual = row["stdout"].as_str().ok_or("Нет вывода программы")?;
    let verdict = row["verdict"].as_str().ok_or("Нет результата запуска")?;
    if actual.len() > MAX_OUTPUT
        || expected.is_some_and(|s| s.len() > MAX_DOCUMENT)
        || !runner::valid_checker(&checker.mode)
        || !valid_alternatives(expected.is_some(), alternatives)
        || !checker.absolute_epsilon.is_finite()
        || !checker.relative_epsilon.is_finite()
        || checker.absolute_epsilon < 0.0
        || checker.relative_epsilon < 0.0
    {
        return Err("Неверные параметры сравнения".into());
    }
    let result = |verdict: &str, difference: Option<String>| serde_json::json!({"verdict":verdict,"first_difference":difference});
    if !matches!(verdict, "executed" | "passed" | "mismatch") {
        return Ok(result(
            verdict,
            row["first_difference"].as_str().map(str::to_owned),
        ));
    }
    if row["exit_code"].as_i64() != Some(0) {
        return Ok(result("runtime_error", None));
    }
    if row["truncated"] != false {
        return Ok(result(
            "output_limit",
            Some("Вывод усечён; сравнение недоступно".into()),
        ));
    }
    if expected.is_none() {
        return Ok(result("executed", None));
    }
    if row["stdout_utf8_valid"] != true {
        return Ok(result(
            "mismatch",
            Some("Некорректный UTF-8 в исходных байтах вывода".into()),
        ));
    }
    let difference = runner::compare_answers(actual.as_bytes(), expected, alternatives, checker)?;
    Ok(result(
        if difference.is_none() {
            "passed"
        } else {
            "mismatch"
        },
        difference,
    ))
}

pub fn valid_templates(value: &Value) -> bool {
    let Some(map) = value.as_object() else {
        return false;
    };
    map.len() == 2
        && ["cpp", "python"].iter().all(|language| {
            let t = &value[*language];
            let Some(text) = t["text"].as_str() else {
                return false;
            };
            text.len() <= MAX_OUTPUT
                && ["anchor", "head"].iter().all(|k| {
                    t[*k]
                        .as_u64()
                        .is_some_and(|n| n <= text.encode_utf16().count() as u64)
                })
        })
}

fn valid_stress_templates(value: &Value) -> bool {
    value.as_object().is_some_and(|map| map.len() == 3)
        && ["generator", "reference", "comparator"].iter().all(|role| {
            let entry = &value[*role];
            matches!(entry["language"].as_str(), Some("cpp" | "python"))
                && valid_templates(&entry["templates"])
        })
}
fn valid_palette(value: &Value) -> bool {
    let Some(palette) = value.as_object() else {
        return false;
    };
    if !matches!(value["preset"].as_str(), Some("blue" | "teal" | "violet" | "graphite" | "polar")) {
        return false;
    }
    palette.iter().all(|(mode, colors)| match mode.as_str() {
        "preset" => true,
        "light" | "dark" => colors.as_object().is_some_and(|colors| {
            colors.iter().all(|(name, color)| {
                matches!(
                    name.as_str(),
                    "surface" | "text" | "accent" | "selection" | "keyword" | "function"
                        | "type" | "literal" | "string" | "property" | "comment" | "constructorName"
                )
                    && color.as_str().is_some_and(|hex| {
                        hex.strip_prefix('#').is_some_and(|digits| {
                            digits.len() == 6 && digits.bytes().all(|byte| byte.is_ascii_hexdigit())
                        })
                    })
            })
        }),
        _ => false,
    })
}

pub fn valid_session(s: &Value) -> bool {
    if s.get("lastView").is_some()
        && !matches!(
            s["lastView"].as_str(),
            Some("editor" | "contests" | "tasks")
        )
    {
        return false;
    }
    let settings = &s["settings"];
    if settings.get("keymap").is_some_and(|keys| !keys.as_object().is_some_and(|map| map.len() <= 24 &&
        map.iter().all(|(key, value)| safe_id(key) && value.as_str().is_some_and(|s| s.len() <= 32 &&
            s.bytes().all(|b| b.is_ascii_alphanumeric() || b"+,".contains(&b)))))) { return false; }
    if settings.get("solve_later").is_some_and(|rows| !rows.as_array().is_some_and(|rows| rows.len() <= 1024 &&
        rows.iter().all(|row| row.as_str().is_some_and(|url| url.starts_with("https://codeforces.com/contest/") &&
            crate::codeforces::valid_problem(url))))) { return false; }
    if settings.get("judge_profile").is_some_and(|p| {
        !["run_ms", "compile_ms"].iter().all(|key| p[*key].as_u64().is_some_and(|n| (1..=600_000).contains(&n))) ||
        !p["output_bytes"].as_u64().is_some_and(|n| (1..=MAX_OUTPUT as u64).contains(&n)) ||
        !["cpp", "python"].iter().all(|lang| {
            let tool = &p["tools"][*lang];
            let bounded = |value: &Value| value.as_str().is_some_and(|s| s.encode_utf16().count() <= 4096 && !s.contains('\0'));
            bounded(&tool["executable"]) &&
                tool["arguments"].as_array().is_some_and(|args| args.len() <= 128 && args.iter().all(bounded))
        })
    }) { return false; }
    if settings.get("palette").is_some_and(|value| !valid_palette(value)) {
        return false;
    }
    if settings.get("codeforces_handle").is_some_and(|value| !value.as_str().is_some_and(crate::codeforces::valid_handle)) {
        return false;
    }
    if settings.get("ui_scale").is_some_and(|n| !n.as_u64().is_some_and(|n| [100,110,125,150].contains(&n)))
        || settings.get("panel_width").is_some_and(|n| !n.as_u64().is_some_and(|n| (260..=1600).contains(&n)))
        || settings.get("recent_files").is_some_and(|v| !v.as_array().is_some_and(|rows| rows.len()<=20 && rows.iter().all(|p| p.as_str().is_some_and(|p| p.len()<=4096 && !p.contains('\0') && Path::new(p).is_absolute())))) { return false; }
    let Some(docs) = s["docs"].as_array() else {
        return false;
    };
    let modern = s["version"] == 4;
    let current = modern || s["version"] == 3;
    if (!current && s["version"] != 2) || docs.is_empty() || docs.len() > 32 {
        return false;
    }
    let mut task_ids = HashSet::new();
    if current {
        let Some(tasks) = s["tasks"].as_array() else {
            return false;
        };
        if tasks.is_empty() || tasks.len() > if modern { 4128 } else { 32 } {
            return false;
        }
        for t in tasks {
            if !t["id"]
                .as_str()
                .is_some_and(|i| safe_id(i) && task_ids.insert(i))
                || !t["name"].as_str().is_some_and(|n| {
                    (modern || !n.trim().is_empty()) && n.encode_utf16().count() <= 120
                })
                || !t["contest"]
                    .as_str()
                    .is_some_and(|n| n.encode_utf16().count() <= 120)
                || !valid_test_collection(t, true)
            {
                return false;
            }
        }
        let w = &s["workspace"];
        if !(w["path"].is_null()
            || w["path"]
                .as_str()
                .is_some_and(|p| Path::new(p).is_absolute()))
            || !w["hash"].is_string()
            || !w["dirty"].is_boolean()
        {
            return false;
        }
    }
    let mut ids = HashSet::new();
    for d in docs {
        let Some(id) = d["id"].as_str() else {
            return false;
        };
        if !safe_id(id)
            || !ids.insert(id)
            || !matches!(d["language"].as_str(), Some("cpp" | "python"))
        {
            return false;
        }
        if !d["text"].as_str().is_some_and(|t| t.len() <= MAX_DOCUMENT)
            || !d["savedText"].is_string()
            || !d["hash"].is_string()
            || !d["name"].is_string()
            || !(d["path"].is_null()
                || d["path"]
                    .as_str()
                    .is_some_and(|p| Path::new(p).is_absolute()))
        {
            return false;
        }
        if current {
            if !d["taskId"].as_str().is_some_and(|i| task_ids.contains(i)) {
                return false;
            }
        } else if !valid_test_collection(d, false) {
            return false;
        }
    }
    let mut used: HashSet<&str> = docs.iter().filter_map(|d| d["taskId"].as_str()).collect();
    if modern {
        let Some(recent) = s["recent"].as_array() else {
            return false;
        };
        if recent.len() > 4096
            || !(s["folder"].is_null()
                || s["folder"]
                    .as_str()
                    .is_some_and(|p| Path::new(p).is_absolute()))
            || !matches!(s["lastLanguage"].as_str(), Some("cpp" | "python"))
        {
            return false;
        }
        let mut paths = HashSet::new();
        for f in recent {
            let (Some(path), Some(set)) = (f["path"].as_str(), f["taskId"].as_str()) else {
                return false;
            };
            if !Path::new(path).is_absolute()
                || !paths.insert(path.to_lowercase())
                || !task_ids.contains(set)
                || !matches!(f["language"].as_str(), Some("cpp" | "python"))
            {
                return false;
            }
            used.insert(set);
        }
    }
    if current && task_ids.iter().any(|id| !used.contains(id)) {
        return false;
    }
    if !s["activeId"].as_str().is_some_and(|i| ids.contains(i)) {
        return false;
    }
    let c = &s["settings"];
    for lang in ["cpp", "python"] {
        if !c["tools"][lang]["executable"].is_string()
            || !c["tools"][lang]["arguments"]
                .as_array()
                .is_some_and(|v| v.iter().all(Value::is_string))
        {
            return false;
        }
    }
    c.get("snippets")
        .is_none_or(crate::workbench::valid_snippets)
        && c.get("templates").is_none_or(valid_templates)
        && c.get("stress_templates").is_none_or(valid_stress_templates)
        && c.get("editor_themes").is_none_or(|themes| {
            themes.as_object().is_some_and(|map| map.len() == 2)
                && ["cpp", "python"].iter().all(|lang| {
                    matches!(themes[*lang].as_str(), Some("inherit" | "light" | "dark"))
                })
        })
        && matches!(c["theme"].as_str(), Some("light" | "dark" | "system"))
        && c["pairs"].is_boolean()
        && c["onboarding_complete"].is_boolean()
        && [
            "intelligence",
            "live_diagnostics",
            "completion_enter",
            "inline_completion",
            "qwen_completion",
            "qwen_parallel",
            "format_on_save",
            "format_on_edit",
            "problem_time_limits",
        ]
        .iter()
        .all(|k| c.get(*k).is_none_or(Value::is_boolean))
        && c.get("qwen_model").is_none_or(|model| {
            model.as_str().is_some_and(|id| {
                (1..=64).contains(&id.len())
                    && id.bytes().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'-')
            })
        })
        && c["font_size"]
            .as_u64()
            .is_some_and(|n| (11..=24).contains(&n))
        && c["run_ms"]
            .as_u64()
            .is_some_and(|n| (1..=600_000).contains(&n))
        && c["compile_ms"]
            .as_u64()
            .is_some_and(|n| (1..=600_000).contains(&n))
        && c["output_bytes"]
            .as_u64()
            .is_some_and(|n| (1..=MAX_OUTPUT as u64).contains(&n))
        && c["autosave_ms"]
            .as_u64()
            .is_some_and(|n| (500..=60_000).contains(&n))
        && ["absolute_epsilon", "relative_epsilon"]
            .iter()
            .all(|k| c[*k].as_f64().is_some_and(|n| n.is_finite() && n >= 0.0))
}

pub(crate) fn valid_test_collection(owner: &Value, extended: bool) -> bool {
    if owner.get("note").is_some_and(|n| !n.as_str().is_some_and(|s| s.encode_utf16().count() <= 32768)) { return false; }
    if owner.get("solutionId").is_some_and(|v| !v.as_str().is_some_and(safe_id)) { return false; }
    if owner.get("runProfile").is_some_and(|v| !matches!(v.as_str(), Some("fast" | "diagnostic" | "judge"))) { return false; }
    if owner.get("outputOnly").is_some_and(|v| !v.is_boolean()) { return false; }
    if owner.get("scoreMax").is_some_and(|v| !v.as_f64().is_some_and(|n| (0.001..=1_000_000.0).contains(&n))) { return false; }
    if owner.get("stressPreset").is_some_and(|p| {
        !p["seed"].as_str().is_some_and(|s| s.parse::<u64>().is_ok()) ||
        !p["count"].as_u64().is_some_and(|v| (1..=100_000).contains(&v)) ||
        !p["wallMs"].as_u64().is_some_and(|v| (1..=600_000).contains(&v)) ||
        !p["checker"].as_str().is_some_and(runner::valid_checker) ||
        p.get("sizes").is_some_and(|sizes| !sizes.as_array().is_some_and(|a| a.len() == 2 &&
            a[0].as_u64().zip(a[1].as_u64()).is_some_and(|(min,max)| min > 0 && min <= max && max <= 10_000_000)))
    }) { return false; }
    if owner.get("acceptedAccounts").is_some_and(|v| !v.as_array().is_some_and(|accounts|
        accounts.len() <= 24 && accounts.iter().all(|account| account.as_str().is_some_and(|s|
            !s.is_empty() && s.len() <= 40 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        )))) { return false; }
    if owner.get("localLimitMs").is_some_and(|n| !n.as_u64().is_some_and(|n| (1..=600_000).contains(&n))) { return false; }
    if owner
        .get("source")
        .is_some_and(|s| !crate::companion::valid_source(s))
    {
        return false;
    }
    let Some(tests) = owner["tests"].as_array() else {
        return false;
    };
    if tests.is_empty() || tests.len() > 64 {
        return false;
    }
    let mut ids = HashSet::new();
    for t in tests {
        if !t["id"]
            .as_str()
            .is_some_and(|i| safe_id(i) && ids.insert(i))
            || !t["name"].is_string()
            || !t["stdin"].as_str().is_some_and(|s| s.len() <= MAX_DOCUMENT)
            || !t["has_expected"].is_boolean()
            || !(if t["has_expected"] == true {
                t["expected"]
                    .as_str()
                    .is_some_and(|s| s.len() <= MAX_DOCUMENT)
            } else {
                t["expected"].is_null()
            })
            || !t["checker"].as_str().is_some_and(runner::valid_checker)
            || t.get("category").is_some_and(|c| !matches!(c.as_str(), Some("sample" | "custom" | "boundary" | "regression" | "large")))
            || t.get("alternatives").is_some_and(|answers| !answers.as_array().is_some_and(|items| {
                t["has_expected"] == true && items.len() <= 16 &&
                    items.iter().all(|answer| answer.as_str().is_some_and(|s| s.len() <= MAX_DOCUMENT))
            }))
            || t.get("providedOutput").is_some_and(|file| {
                !file["name"].as_str().is_some_and(|s| s.encode_utf16().count() <= 255) ||
                    !file["text"].as_str().is_some_and(|s| s.len() <= MAX_OUTPUT)
            })
            || t.get("experiment").is_some_and(|exp| {
                !exp["id"].as_str().is_some_and(|id| id.starts_with("lab-") && safe_id(id)) ||
                    exp.get("seed").is_some_and(|seed| !seed.as_str().is_some_and(|s| s.parse::<u64>().is_ok())) ||
                    exp.get("originalInput").is_some_and(|input| !input.as_str().is_some_and(|s| s.len() <= MAX_OUTPUT))
            })
        {
            return false;
        }
        if extended
            && (!t["enabled"].is_boolean()
                || !t["notes"]
                    .as_str()
                    .is_some_and(|n| n.encode_utf16().count() <= 4096)
                || t["name"].as_str().unwrap().encode_utf16().count() > 120)
        {
            return false;
        }
    }
    owner["selectedTest"]
        .as_str()
        .is_some_and(|i| ids.contains(i))
}

pub fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

pub fn read_session(data: &Path, access: &FileAccess) -> (Option<Value>, Option<String>) {
    let path = data.join("session.json");
    if !path.exists() {
        return (None, None);
    }
    let read = || -> Result<Value, String> {
        if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_SESSION as u64 {
            return Err("Session too large".into());
        }
        let mut s: Value = serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        if !valid_session(&s) {
            return Err("Invalid session schema".into());
        }
        let mut source_refreshed = false;
        if let Some(paths) = s["settings"]["recent_files"].as_array() {
            for p in paths.iter().filter_map(Value::as_str) { let _ = access.grant(Path::new(p)); }
        }
        for d in s["docs"].as_array_mut().unwrap() {
            if let Some(p) = d["path"].as_str().map(str::to_owned) {
                if access.grant(Path::new(&p)).is_err() {
                    d["path"] = Value::Null;
                    d["hash"] = "".into();
                    d["savedText"] = "".into();
                } else if d["text"] == d["savedText"] {
                    if let Ok(current) = access.read(&p) {
                        if d["text"].as_str() != Some(current.text.as_str()) {
                            source_refreshed = true;
                        }
                        d["text"] = current.text.clone().into();
                        d["savedText"] = current.text.into();
                        d["hash"] = current.hash.into();
                        d["path"] = current.path.into();
                    } else {
                        d["path"] = Value::Null;
                        d["hash"] = "".into();
                        d["savedText"] = "".into();
                    }
                }
            }
        }
        if s["version"] == 3 || s["version"] == 4 {
            if source_refreshed {
                s["workspace"]["dirty"] = true.into();
            }
            if let Some(path) = s["workspace"]["path"].as_str().map(str::to_owned) {
                if access.grant(Path::new(&path)).is_err() {
                    s["workspace"] = serde_json::json!({"path":null,"hash":"","dirty":true});
                }
            }
        }
        if s["version"] == 4 {
            if let Some(folder) = s["folder"].as_str().map(str::to_owned) {
                match access.grant_folder(Path::new(&folder)) {
                    Ok(p) => s["folder"] = p.to_string_lossy().into_owned().into(),
                    Err(_) => s["folder"] = Value::Null,
                }
            }
        }
        Ok(s)
    };
    match read() {
        Ok(s) => (Some(s), None),
        Err(_) => {
            let tick = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let backed_up =
                fs::copy(&path, data.join(format!("session-invalid-{tick}.json"))).is_ok();
            (None, Some(if backed_up { "Предыдущая сессия повреждена. Её резервная копия сохранена; исходные файлы не изменены." } else { "Не удалось прочитать предыдущую сессию. Исходные файлы не изменены." }.into()))
        }
    }
}

pub fn write_session(data: &Path, session: &Value) -> Result<(), String> {
    if !valid_session(session) {
        return Err("Сессия не сохранена: неверный формат".into());
    }
    let bytes = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SESSION {
        return Err("Сессия превышает 64 МиБ; сохраните большие документы отдельно".into());
    }
    let old = data.join("session.json");
    let before_upgrade = data.join("session-before-0.39.json");
    if old.is_file() && !before_upgrade.exists() {
        let before = crate::bounded_io::read(&old, MAX_SESSION, None).map_err(|e| e.to_string())?;
        storage::save_checked(&before_upgrade, &before, None)?;
    }
    if let Some(previous) = fs::read(&old)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    {
        let old_version = previous["version"].as_u64().unwrap_or(0);
        if [2, 3].contains(&old_version) && session["version"].as_u64().unwrap_or(0) > old_version {
            let backup = data.join(format!("session-v{old_version}-before-upgrade.json"));
            if !backup.exists() {
                fs::copy(&old, &backup)
                    .map_err(|e| format!("Не удалось сохранить копию прежнего сеанса: {e}"))?;
            }
        }
    }
    storage::atomic_write(&old, &bytes)
}

#[derive(Clone, Deserialize)]
pub struct Test {
    pub id: String,
    pub name: String,
    pub stdin: String,
    pub has_expected: bool,
    pub expected: Option<String>,
    pub checker: String,
    #[serde(default)]
    pub alternatives: Vec<String>,
    #[serde(default)]
    pub provided_output: Option<String>,
}
fn valid_alternatives(has_expected: bool, alternatives: &[String]) -> bool {
    (has_expected || alternatives.is_empty()) && alternatives.len() <= 16 &&
        alternatives.iter().all(|s| s.len() <= MAX_DOCUMENT)
}
#[derive(Clone, Deserialize)]
pub struct Batch {
    pub id: String,
    pub language: String,
    pub source: String,
    pub tool: Tool,
    pub tests: Vec<Test>,
    pub custom_checker: Option<crate::workbench::Program>,
    #[serde(default)]
    pub output_only: bool,
    pub scoring: Option<Scoring>,
    pub absolute_epsilon: f64,
    pub relative_epsilon: f64,
    pub run_ms: u64,
    pub compile_ms: u64,
    pub output_bytes: usize,
}
#[derive(Clone, Deserialize)]
pub struct Scoring {
    program: crate::workbench::Program,
    maximum: f64,
}

pub fn execute_batch(
    batch: Batch,
    data: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(usize, String),
    complete: &dyn Fn(usize, &Response),
) -> Result<Vec<Response>, String> {
    if !safe_id(&batch.id)
        || !matches!(batch.language.as_str(), "cpp" | "python")
        || batch.source.len() > MAX_DOCUMENT
        || batch.tests.is_empty()
        || batch.tests.len() > 64
        || batch.output_bytes == 0
        || batch.output_bytes > MAX_OUTPUT
        || !(1..=600_000).contains(&batch.run_ms)
        || !(1..=600_000).contains(&batch.compile_ms)
        || !batch.absolute_epsilon.is_finite()
        || batch.absolute_epsilon < 0.0
        || !batch.relative_epsilon.is_finite()
        || batch.relative_epsilon < 0.0
        || batch.scoring.as_ref().is_some_and(|s| !(0.001..=1_000_000.0).contains(&s.maximum))
        || batch.scoring.is_some() && batch.custom_checker.is_some()
    {
        return Err("Недопустимые параметры запуска".into());
    }
    if !batch.output_only && batch.tool.executable.trim().is_empty() {
        return Err("Выберите компилятор или интерпретатор в настройках".into());
    }
    let mut ids = HashSet::new();
    if batch.tests.iter().any(|t| {
        !safe_id(&t.id)
            || !ids.insert(&t.id)
            || t.name.len() > 1024
            || t.stdin.len() > MAX_DOCUMENT
            || t.expected.as_ref().is_some_and(|s| s.len() > MAX_DOCUMENT)
            || t.has_expected != t.expected.is_some()
            || !runner::valid_checker(&t.checker)
            || !valid_alternatives(t.has_expected, &t.alternatives)
            || t.provided_output.as_ref().is_some_and(|text| text.len() > MAX_OUTPUT)
    }) {
        return Err("Недопустимый тест".into());
    }
    let dir = data.join("runs").join(&batch.id);
    fs::create_dir_all(dir.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::create_dir(&dir).map_err(|_| "Этот запуск уже существует; повторите запуск")?;
    storage::atomic_write(
        &dir.join(".sportide-owned-run"),
        b"sport-ide/private-run/v1",
    )?;
    let source = dir.join(if batch.language == "cpp" {
        "solution.cpp"
    } else {
        "solution.py"
    });
    storage::atomic_write(&source, batch.source.as_bytes())?;
    let limits = Limits {
        run_ms: batch.run_ms,
        compile_ms: batch.compile_ms,
        output_bytes: batch.output_bytes,
    };
    let custom = match batch.custom_checker.as_ref() {
        Some(program) => {
            if program.language != "cpp" || !program.name.eq_ignore_ascii_case("check.cpp") {
                return Err("Пользовательский чекер должен быть файлом check.cpp".into());
            }
            progress(0, "Compiling check.cpp".into());
            match crate::workbench::Judge::batch(program, dir.join("checker"), &limits, cancel) {
                Ok(judge) => Some(judge),
                Err(error) if error == "cancelled" => return Ok(vec![]),
                Err(error) => return Err(error),
            }
        }
        None => None,
    };
    let scoring = if let Some(scoring) = &batch.scoring {
        progress(0, "Compiling scorer".into());
        match crate::workbench::Judge::batch(&scoring.program, dir.join("scorer"), &limits, cancel) {
            Ok(judge) => Some((judge, scoring.maximum)),
            Err(error) if error == "cancelled" => return Ok(vec![]),
            Err(error) => return Err(format!("Оценщик: {error}")),
        }
    } else { None };
    let mut rows = vec![];
    let mut compiled = false;
    let version = (!batch.output_only).then(|| tool_version(&batch.tool, data, cancel).ok())
        .flatten().and_then(|version| version.lines().next().map(str::to_owned));
    for (i, test) in batch.tests.into_iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        let req = Request {
            contract_version: "sport-ide-lab/1".into(),
            request_id: format!("{}-{i}", batch.id),
            language: batch.language.clone(),
            source_path: source.to_string_lossy().into_owned(),
            working_dir: dir.join("w").to_string_lossy().into_owned(),
            tool: batch.tool.clone(),
            stdin: test.stdin,
            has_expected: test.has_expected && scoring.is_none(),
            expected: scoring.is_none().then(|| test.expected.clone()).flatten(),
            alternatives: if scoring.is_none() { test.alternatives } else { Vec::new() },
            checker: Checker {
                mode: test.checker,
                absolute_epsilon: batch.absolute_epsilon,
                relative_epsilon: batch.relative_epsilon,
            },
            limits: limits.clone(),
        };
        let check = |actual: &[u8]| custom.as_ref().unwrap().check(
            req.stdin.as_bytes(), actual, req.expected.as_deref().map(str::as_bytes), &limits, cancel,
        );
        let custom_check = custom.as_ref().map(|_| &check as &dyn Fn(&[u8]) -> runner::PostCheck);
        let mut row = if batch.output_only {
            runner::check_provided_output(&req, test.provided_output, custom_check)?
        } else {
            runner::execute_cached_checked(&req, data, cancel, &|phase| progress(i, phase), compiled, true, custom_check)?
        };
        row.tool_version = version.clone();
        if let Some((judge, maximum)) = &scoring {
            row.score_max = Some(*maximum);
            if row.verdict == "executed" {
                let result = if row.stdout_utf8_valid {
                    judge.score(req.stdin.as_bytes(), row.stdout.as_bytes(), test.expected.as_deref().map(str::as_bytes),
                        *maximum, &limits, cancel)
                } else { Err("Оценщик принимает вывод в UTF-8".into()) };
                match result {
                    Ok((score, message)) => {
                        row.score = Some(score);
                        row.verdict = "scored".into();
                        row.first_difference = (!message.is_empty()).then_some(message);
                    }
                    Err(error) => {
                        row.verdict = if error == "cancelled" { "cancelled" } else { "check_error" }.into();
                        row.first_difference = Some(format!("Оценщик · {error}"));
                    }
                }
            }
        }
        if test.has_expected || custom.is_some() {
            row.checker_mode = Some(if custom.is_some() { "check.cpp".into() } else { req.checker.mode.clone() });
        }
        if batch.language == "cpp" && row.run_ms.is_some() {
            compiled = true;
        }
        let stop = (!batch.output_only && row.run_ms.is_none()) ||
            matches!(row.verdict.as_str(), "cancelled" | "cleanup_error" | "check_error");
        complete(i, &row);
        rows.push(row);
        if stop {
            break;
        }
    }
    // Preserve a small diagnostic receipt; keep runtime binaries private, never beside user sources.
    storage::atomic_write(
        &dir.join("result.json"),
        &serde_json::to_vec(&rows.iter().map(desktop_result).collect::<Vec<_>>()).map_err(|e| e.to_string())?,
    )?;
    prune_runs(data, &batch.id);
    Ok(rows)
}

/// Only marked, direct private children are eligible; never traverse a symlink/junction.
pub fn prune_runs(data: &Path, current: &str) {
    let root = data.join("runs");
    let Ok(canonical_root) = root.canonicalize() else {
        return;
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    let mut owned = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).ok()?;
            if !safe_id(&name)
                || !metadata.is_dir()
                || metadata.file_type().is_symlink()
                || fs::read(path.join(".sportide-owned-run")).ok()?.as_slice()
                    != b"sport-ide/private-run/v1"
            {
                return None;
            }
            Some((metadata.modified().ok()?, name, path))
        })
        .collect::<Vec<_>>();
    owned.sort_by_key(|row| std::cmp::Reverse(row.0));
    for (_, name, path) in owned.into_iter().skip(20) {
        if name == current {
            continue;
        }
        // Verify the resolved absolute target immediately before removing this owned tree.
        if let Ok(resolved) = path.canonicalize() {
            if resolved.parent() == Some(canonical_root.as_path()) {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
}

#[derive(Serialize)]
pub struct ToolReport {
    pub language: String,
    pub tool: Tool,
    pub version: Option<String>,
    pub error: Option<String>,
}

pub fn probe(tool: &Tool, data: &Path) -> Result<String, String> {
    tool_version(tool, data, &AtomicBool::new(false))
}

pub fn verify_tool(language: &str, tool: &Tool, data: &Path) -> Result<String, String> {
    if !matches!(language, "cpp" | "python") || !Path::new(&tool.executable).is_absolute() ||
        !Path::new(&tool.executable).is_file() {
        return Err("Поиск: выберите установленный инструмент.".into());
    }
    let version = probe(tool, data).map_err(|e| format!("Поиск и версия: {e}"))?;
    let id = format!("tool-probe-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_nanos());
    let batch = Batch {
        id, language: language.into(), tool: tool.clone(), custom_checker: None, output_only: false, scoring: None,
        source: if language == "cpp" { "#include <iostream>\nint main(){std::cout << 42;}\n" }
            else { "print(42)\n" }.into(),
        tests: vec![Test { id:"probe".into(), name:"Проверка".into(), stdin:String::new(),
            has_expected:true, expected:Some("42".into()), checker:"tokens".into(), alternatives:Vec::new(), provided_output:None }],
        absolute_epsilon:0.0, relative_epsilon:0.0, run_ms:5_000, compile_ms:20_000, output_bytes:16_384,
    };
    let rows = execute_batch(batch, data, &AtomicBool::new(false), &|_, _| {}, &|_, _| {})?;
    let row = rows.first().ok_or("Запуск: нет результата проверочной программы.")?;
    if row.verdict != "passed" {
        let stage = if language == "cpp" && row.run_ms.is_none() { "Компиляция" } else { "Запуск" };
        let detail = row.stderr.chars().take(1200).collect::<String>();
        return Err(format!("{stage}: {}\n{detail}", row.verdict));
    }
    Ok(format!("{version}\nПроверочная программа выполнилась."))
}

fn tool_version(tool: &Tool, data: &Path, cancel: &AtomicBool) -> Result<String, String> {
    let dir = data.join("probe");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let args = ["--version".to_owned()];
    let result = runner::process(
        &tool.executable,
        &args,
        &dir,
        &[],
        3500,
        8192,
        cancel,
        &|_| {},
    )?;
    if result.exit != Some(0) || result.reason.is_some() {
        return Err(format!(
            "Инструмент не ответил корректно: {}{}",
            String::from_utf8_lossy(&result.out),
            String::from_utf8_lossy(&result.err)
        ));
    }
    Ok(format!(
        "{}{}",
        String::from_utf8_lossy(&result.out),
        String::from_utf8_lossy(&result.err)
    )
    .trim()
    .to_owned())
}

pub fn discover(data: &Path, local_app_data: Option<&Path>) -> Vec<ToolReport> {
    let mut cpp = vec![];
    let mut python = vec![];
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            if dir.to_string_lossy().to_lowercase().contains("windowsapps") {
                continue;
            }
            for name in ["g++.exe", "clang++.exe"] {
                cpp.push(dir.join(name));
            }
            python.push(dir.join("python.exe"));
            python.push(dir.join("python3.exe"));
            python.push(dir.join("pypy3.exe"));
            python.push(dir.join("pypy.exe"));
        }
    }
    cpp.extend(
        [
            r"C:\msys64\ucrt64\bin\g++.exe",
            r"C:\msys64\mingw64\bin\g++.exe",
            r"C:\Program Files\LLVM\bin\clang++.exe",
            r"C:\mingw64\bin\g++.exe",
        ]
        .map(PathBuf::from),
    );
    if let Some(local) = local_app_data {
        for base in [local.join("Programs/Python"), local.join("Python")] {
            if let Ok(dirs) = fs::read_dir(base) {
                let mut dirs: Vec<_> = dirs.flatten().collect();
                dirs.sort_by_key(|d| std::cmp::Reverse(d.file_name()));
                python.extend(
                    dirs.into_iter()
                        .filter(|d| d.file_name() != "bin")
                        .map(|d| d.path().join("python.exe")),
                );
            }
        }
    }
    [
        (
            "cpp",
            cpp,
            vec![
                "-std=c++20".into(),
                "-O2".into(),
                "-Wall".into(),
                "-Wextra".into(),
            ],
        ),
        ("python", python, vec![]),
    ]
    .into_iter()
    .map(|(language, candidates, arguments)| {
        let mut seen = HashSet::new();
        for path in candidates.into_iter().filter(|p| p.is_file()) {
            if !seen.insert(path.clone()) {
                continue;
            }
            let tool = Tool {
                executable: path.to_string_lossy().into_owned(),
                arguments: arguments.clone(),
            };
            if let Ok(version) = probe(&tool, data) {
                return ToolReport {
                    language: language.into(),
                    tool,
                    version: Some(version),
                    error: None,
                };
            }
        }
        ToolReport {
            language: language.into(),
            tool: Tool {
                executable: "".into(),
                arguments,
            },
            version: None,
            error: Some("Не найден. Можно указать путь вручную.".into()),
        }
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rechecking_uses_native_checkers_and_preserves_execution_failures() {
        let mut row = serde_json::json!({"stdout":"1.01\n","stdout_utf8_valid":true,"verdict":"executed","exit_code":0,"truncated":false});
        let mut checker = Checker {
            mode: "tokens".into(),
            absolute_epsilon: 0.02,
            relative_epsilon: 0.0,
        };
        assert_eq!(
            check_output(&row, Some("1.01"), &checker).unwrap()["verdict"],
            "passed"
        );
        checker.mode = "exact".into();
        assert_eq!(
            check_output(&row, Some("1.01"), &checker).unwrap()["verdict"],
            "mismatch"
        );
        checker.mode = "float".into();
        assert_eq!(
            check_output(&row, Some("1"), &checker).unwrap()["verdict"],
            "passed"
        );
        checker.absolute_epsilon = 0.001;
        assert_eq!(
            check_output(&row, Some("1"), &checker).unwrap()["verdict"],
            "mismatch"
        );
        assert_eq!(
            check_output(&row, None, &checker).unwrap()["verdict"],
            "executed"
        );
        for verdict in [
            "timeout",
            "compile_error",
            "runtime_error",
            "tool_error",
            "cancelled",
            "output_limit",
        ] {
            row["verdict"] = verdict.into();
            assert_eq!(
                check_output(&row, Some("1.01"), &checker).unwrap()["verdict"],
                verdict
            );
        }
    }
    #[test]
    fn rechecking_never_passes_lossy_utf8_truncation_or_nonzero_exit() {
        let mut row = serde_json::json!({"stdout":"�","stdout_utf8_valid":false,"verdict":"executed","exit_code":0,"truncated":false});
        let mut checker = Checker {
            mode: "exact".into(),
            absolute_epsilon: 0.0,
            relative_epsilon: 0.0,
        };
        assert_eq!(
            check_output(&row, Some("�"), &checker).unwrap()["verdict"],
            "mismatch"
        );
        row["stdout_utf8_valid"] = true.into();
        row["truncated"] = true.into();
        assert_eq!(
            check_output(&row, Some("�"), &checker).unwrap()["verdict"],
            "output_limit"
        );
        row["truncated"] = false.into();
        row["exit_code"] = 1.into();
        assert_eq!(
            check_output(&row, Some("�"), &checker).unwrap()["verdict"],
            "runtime_error"
        );
        checker.absolute_epsilon = f64::NAN;
        assert!(check_output(&row, None, &checker).is_err());
    }
    #[test]
    fn focused_checkpoint_rejects_workspaces_and_legacy_archive_is_immutable() {
        let fixture = session_fixture();
        let original = &fixture["session"];
        let dir = temp("focused-recovery");
        assert!(checkpoint_draft(&dir, original).is_err());
        let mut focused = original.clone();
        let doc = focused["docs"][0].clone();
        let task = focused["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == doc["taskId"])
            .unwrap()
            .clone();
        focused["activeId"] = doc["id"].clone();
        focused["docs"] = serde_json::json!([doc]);
        focused["tasks"] = serde_json::json!([task]);
        focused["folder"] = Value::Null;
        focused["recent"] = serde_json::json!([]);
        focused["workspace"] = serde_json::json!({"path":null,"hash":"","dirty":false});
        assert!(valid_session(&focused));
        checkpoint_draft(&dir, &focused).unwrap();
        let restored = previous_draft(&dir, &FileAccess::default())
            .unwrap()
            .unwrap();
        assert_eq!(restored["docs"][0]["text"], focused["docs"][0]["text"]);
        let mut tabbed = focused.clone();
        let mut second = tabbed["docs"][0].clone();
        second["id"] = "second-file".into();
        tabbed["docs"].as_array_mut().unwrap().push(second);
        tabbed["editorLayout"] = serde_json::json!({
            "focused": "right",
            "root": {
                "id": "split", "axis": "columns", "ratio": 42,
                "first": {"id":"left", "tabs":[doc["id"]], "active":doc["id"]},
                "second": {"id":"right", "tabs":["second-file"], "active":"second-file"}
            }
        });
        checkpoint_draft(&dir, &tabbed).unwrap();
        let restored = previous_draft(&dir, &FileAccess::default()).unwrap().unwrap();
        assert_eq!(restored["docs"].as_array().unwrap().len(), 2);
        assert_eq!(restored["editorLayout"], tabbed["editorLayout"]);
        archive_recovery(&dir, original).unwrap();
        let first = fs::read(dir.join("recovery-before-0.7.json")).unwrap();
        archive_recovery(&dir, &focused).unwrap();
        assert_eq!(
            fs::read(dir.join("recovery-before-0.7.json")).unwrap(),
            first
        );
        assert!(private_write_target(&dir, &dir.join("draft-previous.json")));
        assert!(private_write_target(
            &dir,
            &dir.join("recovery-before-0.7.json")
        ));
    }
    #[test]
    fn templates_validate_utf16_positions_size_and_optional_legacy_preferences() {
        let fixture = session_fixture();
        let mut session = fixture["session"].clone();
        assert!(valid_session(&session));
        let templates = serde_json::json!({"cpp":{"text":"// 🐍\n","anchor":3,"head":5},"python":{"text":"","anchor":0,"head":0}});
        session["settings"]["templates"] = templates.clone();
        assert!(valid_session(&session));
        for bad in [
            serde_json::json!({}),
            serde_json::json!({"text":"x","anchor":-1,"head":0}),
            serde_json::json!({"text":"x","anchor":0,"head":2}),
            serde_json::json!({"text":"x".repeat(MAX_OUTPUT+1),"anchor":0,"head":0}),
        ] {
            session["settings"]["templates"]["cpp"] = bad;
            assert!(!valid_session(&session));
        }
        session["settings"]["templates"] = templates;
        assert!(valid_session(&session));
    }
    #[test]
    fn ux_preferences_validate_and_recent_grants_restore_without_launching_any_ui() {
        let fixture = session_fixture();
        let mut session = fixture["session"].clone();
        let dir = temp("ux-preferences");
        let file = dir.join("recent.cpp"); fs::write(&file, "int main(){}").unwrap();
        session["settings"]["ui_scale"] = 125.into();
        session["settings"]["panel_width"] = 480.into();
        session["settings"]["recent_files"] = serde_json::json!([file]);
        session["tasks"][0]["localLimitMs"] = 1250.into();
        assert!(valid_session(&session));
        for (field, bad) in [("ui_scale", serde_json::json!(99)), ("panel_width", serde_json::json!(1)), ("recent_files", serde_json::json!(["relative.cpp"]))] {
            let mut broken = session.clone(); broken["settings"][field] = bad; assert!(!valid_session(&broken));
        }
        let mut broken = session.clone(); broken["tasks"][0]["localLimitMs"] = (-1).into(); assert!(!valid_session(&broken));
        write_session(&dir, &session).unwrap();
        let access = FileAccess::default();
        let _ = read_session(&dir, &access);
        assert!(access.allowed_path(file.to_str().unwrap()).is_ok());
    }
    #[test]
    fn location_resolver_requires_explicit_grants_or_plain_web_urls() {
        let access = FileAccess::default();
        for bad in ["file:///C:/secret", "javascript:alert(1)", "https://user:pass@example.com/", "https://example.com/\n"] {
            assert!(open_location_target("url", bad, &access).is_err());
        }
        assert_eq!(open_location_target("url", "https://example.com/task?id=1", &access).unwrap(), "https://example.com/task?id=1");
        let dir = temp("ux-location"); let file = dir.join("solution.cpp"); fs::write(&file, "code").unwrap();
        assert!(open_location_target("file", file.to_str().unwrap(), &access).is_err());
        access.grant(&file).unwrap();
        assert_eq!(PathBuf::from(open_location_target("file", file.to_str().unwrap(), &access).unwrap()), display_path(&fs::canonicalize(&dir).unwrap()));
        assert!(open_location_target("folder", dir.to_str().unwrap(), &access).is_err());
        access.grant_folder(&dir).unwrap();
        assert!(open_location_target("folder", dir.to_str().unwrap(), &access).is_ok());
    }
    #[test]
    fn template_preferences_roundtrip_without_changing_existing_sources() {
        let fixture = session_fixture();
        let mut session = fixture["session"].clone();
        let docs = session["docs"].clone();
        session["settings"]["templates"] = serde_json::json!({"cpp":{"text":"int main(){}\n","anchor":11,"head":11},"python":{"text":"print(1)\n","anchor":6,"head":7}});
        let dir = temp("template-preferences");
        write_session(&dir, &session).unwrap();
        let (restored, warning) = read_session(&dir, &FileAccess::default());
        assert!(warning.is_none());
        let restored = restored.unwrap();
        assert_eq!(
            restored["settings"]["templates"],
            session["settings"]["templates"]
        );
        assert_eq!(restored["docs"], docs);
    }
    #[test]
    fn language_editor_themes_are_optional_validated_and_persist_without_source_changes() {
        let fixture = session_fixture();
        let mut session = fixture["session"].clone();
        assert!(valid_session(&session));
        let docs = session["docs"].clone();
        for bad in [
            serde_json::json!(null),
            serde_json::json!({"cpp":"dark"}),
            serde_json::json!({"cpp":"dark","python":"blue"}),
            serde_json::json!({"cpp":"dark","python":"light","rust":"inherit"}),
        ] {
            session["settings"]["editor_themes"] = bad;
            assert!(!valid_session(&session));
        }
        session["settings"]["editor_themes"] = serde_json::json!({"cpp":"dark","python":"light"});
        let dir = temp("language-themes");
        write_session(&dir, &session).unwrap();
        let (restored, warning) = read_session(&dir, &FileAccess::default());
        assert!(warning.is_none());
        let restored = restored.unwrap();
        assert_eq!(
            restored["settings"]["editor_themes"],
            session["settings"]["editor_themes"]
        );
        assert_eq!(restored["docs"], docs);
        session["settings"]["editor_themes"] =
            serde_json::json!({"cpp":"inherit","python":"inherit"});
        assert!(valid_session(&session));
    }
    #[test]
    fn custom_palette_roundtrips_and_rejects_non_color_values() {
        let fixture = session_fixture();
        let mut session = fixture["session"].clone();
        for bad in [
            serde_json::json!(null),
            serde_json::json!({"preset":"unknown"}),
            serde_json::json!({"preset":"blue","dark":{"accent":"url(https://example.test)"}}),
            serde_json::json!({"preset":"blue","dark":{"unknown":"#112233"}}),
        ] {
            session["settings"]["palette"] = bad;
            assert!(!valid_session(&session));
        }
        session["settings"]["palette"] =
            serde_json::json!({"preset":"graphite","light":{"selection":"#d0dfef","type":"#00685c"},
                "dark":{"function":"#8bb4ff","property":"#eda6d3","literal":"#d6dbe7"}});
        let dir = temp("palette");
        write_session(&dir, &session).unwrap();
        let (restored, warning) = read_session(&dir, &FileAccess::default());
        assert!(warning.is_none());
        let restored = restored.unwrap();
        assert_eq!(restored["settings"]["palette"], session["settings"]["palette"]);
        assert_eq!(restored["docs"], session["docs"]);
    }
    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sportide-test-{}-{name}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    #[test]
    fn file_grant_is_required_and_external_unicode_file_can_be_saved() {
        let dir = temp("files").join("Папка с пробелами");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("main.py");
        fs::write(&file, "print('Привет')\r\n").unwrap();
        let access = FileAccess::default();
        assert!(access.read(file.to_str().unwrap()).is_err());
        let path = access.grant(&file).unwrap();
        let loaded = access.read(path.to_str().unwrap()).unwrap();
        assert_eq!(loaded.text, "print('Привет')\r\n");
        fs::write(&file, "external").unwrap();
        assert!(access
            .save(&loaded.path, "changed", Some(&loaded.hash))
            .unwrap_err()
            .contains("CONFLICT"));
        assert_eq!(fs::read(&file).unwrap(), b"external");
    }
    #[test]
    fn malformed_session_is_preserved_and_not_applied() {
        let dir = temp("corrupt");
        fs::write(dir.join("session.json"), b"{broken").unwrap();
        let (s, warning) = read_session(&dir, &FileAccess::default());
        assert!(s.is_none());
        assert!(warning.is_some());
        assert_eq!(fs::read(dir.join("session.json")).unwrap(), b"{broken");
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|p| p
            .file_name()
            .to_string_lossy()
            .starts_with("session-invalid-")));
    }
    #[test]
    fn batch_rejects_traversal_before_writing() {
        let batch = Batch {
            id: "../outside".into(),
            language: "python".into(),
            source: "".into(),
            tool: Tool {
                executable: "python".into(),
                arguments: vec![],
            },
            tests: vec![],
            custom_checker: None,
            output_only: false,
            scoring: None,
            absolute_epsilon: 0.0,
            relative_epsilon: 0.0,
            run_ms: 1500,
            compile_ms: 30000,
            output_bytes: 65536,
        };
        assert!(execute_batch(
            batch,
            &temp("batch"),
            &AtomicBool::new(false),
            &|_, _| {},
            &|_, _| {}
        )
        .is_err());
    }
    #[test]
    fn actual_cpp_gui_batch_compiles_once_and_compile_error_cannot_reuse_good_binary() {
        let data = temp("cpp-gui-batch");
        let request = |name: &str, source: &str| Batch {
            id: format!(
                "{name}-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ),
            language: "cpp".into(),
            source: source.into(),
            custom_checker: None,
            output_only: false,
            scoring: None,
            tool: Tool {
                executable: std::env::var("BELEMDE_TEST_CXX").unwrap_or_else(|_| {
                    if cfg!(windows) { r"C:\msys64\ucrt64\bin\g++.exe" } else { "/usr/bin/g++" }.into()
                }),
                arguments: vec!["-std=c++20".into(), "-O0".into()],
            },
            tests: vec![
                Test {
                    id: "one".into(),
                    name: "one".into(),
                    stdin: "3\n".into(),
                    has_expected: true,
                    expected: Some("6".into()),
                    checker: "tokens".into(),
                    alternatives: Vec::new(),
                    provided_output: None,
                },
                Test {
                    id: "two".into(),
                    name: "two".into(),
                    stdin: "5\n".into(),
                    has_expected: true,
                    expected: Some("10".into()),
                    checker: "tokens".into(),
                    alternatives: Vec::new(),
                    provided_output: None,
                },
            ],
            absolute_epsilon: 1e-6,
            relative_epsilon: 1e-6,
            run_ms: 1500,
            compile_ms: 30000,
            output_bytes: 65536,
        };
        let cancel = AtomicBool::new(false);
        let good = execute_batch(
            request(
                "good",
                "#include <iostream>\nint main(){int n;std::cin>>n;std::cout<<n*2;}",
            ),
            &data,
            &cancel,
            &|_, _| {},
            &|_, _| {},
        )
        .unwrap();
        assert_eq!(good.len(), 2);
        assert!(good
            .iter()
            .all(|r| r.verdict == "passed" && r.process_cleanup_verified));
        assert!(good[0].compile_ms.is_some());
        assert!(good[1].compile_ms.is_none());
        let bad = execute_batch(
            request("bad", "int main( { broken"),
            &data,
            &cancel,
            &|_, _| {},
            &|_, _| {},
        )
        .unwrap();
        assert_eq!(bad.len(), 1);
        assert_eq!(bad[0].verdict, "compile_error");
        assert!(bad[0].run_ms.is_none());
    }
    #[test]
    fn save_rejects_deleted_file_and_new_file_race_without_overwriting() {
        let dir = temp("save-races");
        let path = dir.join("file.py");
        fs::write(&path, b"first").unwrap();
        let access = FileAccess::default();
        let approved = access.grant(&path).unwrap();
        let loaded = access.read(approved.to_str().unwrap()).unwrap();
        fs::remove_file(&path).unwrap();
        assert!(access
            .save(&loaded.path, "new", Some(&loaded.hash))
            .unwrap_err()
            .contains("CONFLICT"));
        fs::write(&path, b"external").unwrap();
        assert!(access
            .save(&loaded.path, "new", None)
            .unwrap_err()
            .contains("CONFLICT"));
        assert_eq!(fs::read(&path).unwrap(), b"external");
    }
    #[test]
    fn private_run_retention_preserves_unmarked_directories() {
        let data = temp("retention");
        let root = data.join("runs");
        fs::create_dir_all(&root).unwrap();
        for n in 0..25 {
            let p = root.join(format!("r-{n}"));
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join(".sportide-owned-run"), b"sport-ide/private-run/v1").unwrap();
        }
        let unmarked = root.join("user-files");
        fs::create_dir_all(&unmarked).unwrap();
        fs::write(unmarked.join("keep.txt"), b"keep").unwrap();
        prune_runs(&data, "r-24");
        assert_eq!(fs::read(unmarked.join("keep.txt")).unwrap(), b"keep");
        assert!(root.join("r-24").is_dir());
        assert!(fs::read_dir(root).unwrap().count() <= 22);
    }
    #[test]
    fn folder_grant_bounds_navigation_reads_and_writes() {
        let base = temp("folder-access");
        let root = base.join("Выбранная папка");
        let nested = root.join("nested");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("source.py"), b"print(1)").unwrap();
        fs::write(base.join("outside.py"), b"keep").unwrap();
        let access = FileAccess::default();
        assert!(access.read_folder(root.to_str().unwrap()).is_err());
        access.grant_folder(&root).unwrap();
        let listing = access.read_folder(root.to_str().unwrap()).unwrap();
        assert_eq!(listing["entries"][0]["name"], "nested");
        assert_eq!(
            access
                .read(nested.join("source.py").to_str().unwrap())
                .unwrap()
                .text,
            "print(1)"
        );
        assert!(access.read_folder(base.to_str().unwrap()).is_err());
        assert!(access
            .read(root.join("..\\outside.py").to_str().unwrap())
            .is_err());
        assert!(access
            .save(base.join("outside.py").to_str().unwrap(), "bad", None)
            .is_err());
        let fresh = nested.join("new.cpp");
        access
            .save(fresh.to_str().unwrap(), "int main(){}", None)
            .unwrap();
        assert_eq!(fs::read_to_string(fresh).unwrap(), "int main(){}");
        assert_eq!(fs::read(base.join("outside.py")).unwrap(), b"keep");
    }
    #[test]
    fn v4_retains_closed_file_examples_and_backs_up_v3_before_upgrade() {
        let fixture = session_fixture();
        let session = &fixture["session"];
        assert!(valid_session(session));
        assert!(super::super::bundles::valid_workspace(
            &fixture["workspace"].to_string()
        ));
        assert_eq!(session["recent"].as_array().unwrap().len(), 1);
        let mut invalid = session.clone();
        invalid["recent"] = serde_json::json!([]);
        assert!(!valid_session(&invalid));
        let mut invalid = session.clone();
        invalid["recent"][0]["taskId"] = "missing".into();
        assert!(!valid_session(&invalid));
        let mut invalid = session.clone();
        invalid["recent"][0]["path"] = "relative.py".into();
        assert!(!valid_session(&invalid));
        let old: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/product-0.3.json")).unwrap();
        let dir = temp("v4-upgrade");
        fs::write(dir.join("session.json"), old["session"].to_string()).unwrap();
        write_session(&dir, session).unwrap();
        let backup: Value =
            serde_json::from_slice(&fs::read(dir.join("session-v3-before-upgrade.json")).unwrap())
                .unwrap();
        assert_eq!(backup, old["session"]);
        let (loaded, warning) = read_session(&dir, &FileAccess::default());
        assert!(warning.is_none());
        assert_eq!(loaded.unwrap(), *session);
        assert_eq!(private_write_target(
            &dir,
            &dir.join("SESSION-V3-BEFORE-UPGRADE.JSON")
        ), cfg!(windows));
    }
    #[test]
    fn optional_last_view_roundtrips_and_invalid_views_do_not_replace_the_profile() {
        let fixture = session_fixture();
        let mut session = fixture["session"].clone();
        let dir = temp("last-view");
        for view in ["editor", "tasks", "contests"] {
            session["lastView"] = view.into();
            write_session(&dir, &session).unwrap();
            let (loaded, warning) = read_session(&dir, &FileAccess::default());
            assert!(warning.is_none());
            assert_eq!(loaded.unwrap()["lastView"], view);
        }
        let before = fs::read(dir.join("session.json")).unwrap();
        for invalid in [
            serde_json::json!("unknown"),
            serde_json::json!(null),
            serde_json::json!(42),
        ] {
            session["lastView"] = invalid;
            assert!(!valid_session(&session));
            assert!(write_session(&dir, &session).is_err());
            assert_eq!(fs::read(dir.join("session.json")).unwrap(), before);
        }
    }
}
