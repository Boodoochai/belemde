//! Portable task files and stored ZIP test exports. No new dependencies.
use serde_json::{json, Value};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

pub const MAX_TRANSFER: usize = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    format: String,
    sha256: String,
    payload: String,
}

fn seal<T: Serialize>(format: &str, payload: &T) -> Result<Vec<u8>, String> {
    let payload = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&Envelope {
        format: format.into(),
        sha256: super::runner::hash(payload.as_bytes()),
        payload,
    }).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_TRANSFER { return Err("Архив превышает 64 МиБ".into()); }
    Ok(bytes)
}

fn unseal<T: for<'de> Deserialize<'de>>(format: &str, bytes: &[u8]) -> Result<T, String> {
    if bytes.len() > MAX_TRANSFER { return Err("Архив превышает 64 МиБ".into()); }
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| "Неверный формат архива")?;
    if envelope.format != format { return Err("Этот файл относится к другому типу архива".into()); }
    if super::runner::hash(envelope.payload.as_bytes()) != envelope.sha256 {
        return Err("Контрольная сумма архива не совпала".into());
    }
    serde_json::from_str(&envelope.payload).map_err(|_| "Повреждены данные архива".into())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContestArchive {
    pub contest: super::contest::Contest,
    statements: BTreeMap<String, super::codeforces::Statement>,
}

impl ContestArchive {
    pub fn pack(profile: &Path, mut contest: super::contest::Contest) -> Result<Vec<u8>, String> {
        super::contest::validate(&contest)?;
        let mut statements = BTreeMap::new();
        for task in &mut contest.tasks {
            if let Some(examples) = task.examples.as_object_mut() {
                examples.remove("acceptedAccounts");
            }
            for file in &mut task.files { file.hash.clear(); }
            if let Some(url) = task.examples["source"]["url"].as_str().filter(|url| super::codeforces::valid_problem(url)) {
                if let Some(statement) = super::codeforces::cached_statement(profile, url) {
                    statements.insert(url.to_owned(), statement);
                }
            }
        }
        seal("belemde-contest/1", &Self { contest, statements })
    }

    pub fn unpack(bytes: &[u8]) -> Result<Self, String> {
        let mut result: Self = unseal("belemde-contest/1", bytes)?;
        super::contest::validate(&result.contest)?;
        for (url, statement) in &result.statements {
            if !super::codeforces::valid_problem(url) || !super::codeforces::valid_statement(statement) ||
                !result.contest.tasks.iter().any(|task| task.examples["source"]["url"].as_str() == Some(url)) {
                return Err("В архиве есть неподходящее условие задачи".into());
            }
        }
        for task in &mut result.contest.tasks {
            if let Some(examples) = task.examples.as_object_mut() { examples.remove("acceptedAccounts"); }
        }
        Ok(result)
    }

    pub fn summary(&self) -> Value {
        json!({"name":self.contest.name,"tasks":self.contest.tasks.len(),
            "files":self.contest.tasks.iter().map(|task| task.files.len()).sum::<usize>(),
            "tests":self.contest.tasks.iter().filter_map(|task| task.examples["tests"].as_array()).map(Vec::len).sum::<usize>(),
            "notes":self.contest.tasks.iter().filter(|task| task.examples["note"].as_str().is_some_and(|s| !s.is_empty())).count(),
            "statements":self.statements.len(),
            "images":self.statements.values().map(|s| s.images.len()).sum::<usize>()})
    }

    pub fn install_statements(&self, profile: &Path) -> Result<(), String> {
        for (url, statement) in &self.statements {
            let mut statement = statement.clone();
            if let Some(previous) = super::codeforces::cached_statement(profile, url) {
                super::codeforces::keep_known_images(&mut statement, previous);
            }
            super::codeforces::cache_statement(profile, url, &statement)?;
        }
        Ok(())
    }
}

const PORTABLE_SETTINGS: &[&str] = &["theme", "palette", "editor_themes", "font_size", "pairs", "ui_scale",
    "completion_enter", "inline_completion", "format_on_save", "format_on_edit", "templates", "stress_templates", "snippets", "keymap"];

fn portable_settings(value: Value) -> Result<Value, String> {
    let mut fields = value.as_object().cloned().ok_or("Неверный формат настроек")?;
    fields.retain(|key, _| PORTABLE_SETTINGS.contains(&key.as_str()));
    Ok(Value::Object(fields))
}

pub fn pack_settings(value: Value) -> Result<Vec<u8>, String> {
    seal("belemde-settings/1", &portable_settings(value)?)
}

pub fn unpack_settings(bytes: &[u8]) -> Result<Value, String> {
    portable_settings(unseal("belemde-settings/1", bytes)?)
}

pub fn valid_workspace(text: &str) -> bool {
    if text.len() > MAX_TRANSFER {
        return false;
    }
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    if value["format"] != "sportide-workspace/1" && value["format"] != "sportide-workspace/2" {
        return false;
    }
    let Some(docs) = value["docs"].as_array() else {
        return false;
    };
    let docs = docs.iter().map(|d| json!({"id":d["id"],"taskId":d["taskId"],"name":d["name"],"language":d["language"],"text":d["text"],"savedText":d["text"],"path":null,"hash":""})).collect::<Vec<_>>();
    let mut session = json!({"version":3,"docs":docs,"tasks":value["tasks"],"activeId":value["activeId"],"workspace":{"path":null,"hash":"","dirty":false},"settings":{
        "tools":{"cpp":{"executable":"","arguments":[]},"python":{"executable":"","arguments":[]}},"theme":"system","font_size":14,"pairs":true,"onboarding_complete":false,
        "run_ms":1500,"compile_ms":30000,"output_bytes":65536,"autosave_ms":2000,"absolute_epsilon":1e-6,"relative_epsilon":1e-6}});
    if value["format"] == "sportide-workspace/2" {
        session["version"] = 4.into();
        session["recent"] = json!([]);
        session["folder"] = Value::Null;
        session["lastLanguage"] = docs
            .iter()
            .find(|d| d["id"] == value["activeId"])
            .map(|d| d["language"].clone())
            .unwrap_or(Value::Null);
    }
    super::product::valid_session(&session)
}

pub fn tests_zip(tests: &Value) -> Result<Vec<u8>, String> {
    let owner = json!({"tests":tests,"selectedTest":tests[0]["id"]});
    if !super::product::valid_test_collection(&owner, true) {
        return Err("Неверный набор тестов".into());
    }
    let mut entries = Vec::new();
    let mut manifest = Vec::new();
    for (i, test) in tests.as_array().unwrap().iter().enumerate() {
        let stem = format!("{:03}", i + 1);
        entries.push((
            format!("{stem}.in"),
            test["stdin"].as_str().unwrap().as_bytes().to_vec(),
        ));
        if test["has_expected"] == true {
            entries.push((
                format!("{stem}.out"),
                test["expected"].as_str().unwrap().as_bytes().to_vec(),
            ));
        }
        let mut metadata = json!({"stem":stem,"name":test["name"],"notes":test["notes"],"enabled":test["enabled"],"checker":test["checker"],"has_expected":test["has_expected"]});
        if let Some(category) = test.get("category") { metadata["category"] = category.clone(); }
        if let Some(alternatives) = test.get("alternatives") { metadata["alternatives"] = alternatives.clone(); }
        manifest.push(metadata);
    }
    entries.push((
        "tests.json".into(),
        serde_json::to_vec_pretty(&json!({"format":"sportide-tests/1","tests":manifest}))
            .map_err(|e| e.to_string())?,
    ));
    if entries.iter().map(|(_, bytes)| bytes.len()).sum::<usize>() > MAX_TRANSFER - 65536 {
        return Err("Экспорт тестов превышает 64 МиБ".into());
    }
    Ok(stored_zip(entries))
}

fn u16le(out: &mut Vec<u8>, value: u16) {
    out.extend(value.to_le_bytes());
}
fn u32le(out: &mut Vec<u8>, value: u32) {
    out.extend(value.to_le_bytes());
}
fn stored_zip(entries: Vec<(String, Vec<u8>)>) -> Vec<u8> {
    let mut table = [0u32; 256];
    for (i, slot) in table.iter_mut().enumerate() {
        let mut crc = i as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 == 1 { 0xedb88320 } else { 0 };
        }
        *slot = crc;
    }
    let mut out = Vec::new();
    let mut central = Vec::new();
    let count = entries.len() as u16;
    for (name, bytes) in entries {
        let mut crc = !0u32;
        for byte in &bytes {
            crc = table[((crc ^ *byte as u32) & 255) as usize] ^ (crc >> 8);
        }
        crc = !crc;
        let offset = out.len() as u32;
        let size = bytes.len() as u32;
        u32le(&mut out, 0x04034b50);
        for value in [20, 0x800, 0, 0, 0x21] {
            u16le(&mut out, value);
        }
        for value in [crc, size, size] {
            u32le(&mut out, value);
        }
        u16le(&mut out, name.len() as u16);
        u16le(&mut out, 0);
        out.extend(name.as_bytes());
        out.extend(bytes);
        u32le(&mut central, 0x02014b50);
        for value in [20, 20, 0x800, 0, 0, 0x21] {
            u16le(&mut central, value);
        }
        for value in [crc, size, size] {
            u32le(&mut central, value);
        }
        for value in [name.len() as u16, 0, 0, 0, 0] {
            u16le(&mut central, value);
        }
        u32le(&mut central, 0);
        u32le(&mut central, offset);
        central.extend(name.as_bytes());
    }
    let start = out.len() as u32;
    let size = central.len() as u32;
    out.extend(central);
    u32le(&mut out, 0x06054b50);
    for value in [0, 0, count, count] {
        u16le(&mut out, value);
    }
    u32le(&mut out, size);
    u32le(&mut out, start);
    u16le(&mut out, 0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_bundle_rejects_tampering_and_excludes_private_paths_and_tokens() {
        let packed = pack_settings(json!({"theme":"dark","tools":{"cpp":{"executable":"C:/tools/g++.exe"}},"token":"secret"})).unwrap();
        assert_eq!(unpack_settings(&packed).unwrap(), json!({"theme":"dark"}));
        let mut altered: Value = serde_json::from_slice(&packed).unwrap();
        altered["payload"] = json!("{\"theme\":\"light\"}");
        assert!(unpack_settings(&serde_json::to_vec(&altered).unwrap()).is_err());
    }
    #[test]
    fn independent_python_reads_export_and_empty_expected_stays_present() {
        let tests = json!([
            {"id":"t-a","name":"Кириллица","notes":"edge","stdin":"Привет\r\n","has_expected":true,"expected":"","checker":"exact","enabled":false},
            {"id":"t-b","name":"No expected","notes":"","stdin":"42\n","has_expected":false,"expected":null,"checker":"tokens","enabled":true}]);
        let bytes = tests_zip(&tests).unwrap();
        let path =
            std::env::temp_dir().join(format!("sportide-tests-export-{}.zip", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let script = "import zipfile,json,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.read('001.in')=='Привет\\r\\n'.encode(); assert z.read('001.out')==b''; assert '002.out' not in z.namelist(); m=json.loads(z.read('tests.json')); assert m['tests'][0]['enabled'] is False; assert not any('/' in n or '..' in n for n in z.namelist())";
        let python = std::env::var("SPORTIDE_TEST_PYTHON")
            .unwrap_or_else(|_| if cfg!(windows) { "python" } else { "python3" }.into());
        assert!(std::process::Command::new(python)
            .args(["-B", "-c", script])
            .arg(path)
            .status()
            .unwrap()
            .success());
    }
    #[test]
    fn export_rejects_invalid_expected_and_duplicate_ids() {
        assert!(tests_zip(&json!([])).is_err());
        let mut one = json!({"id":"t-a","name":"x","notes":"","stdin":"","has_expected":false,"expected":"","checker":"tokens","enabled":true});
        assert!(tests_zip(&json!([one.clone()])).is_err());
        one["expected"] = Value::Null;
        assert!(tests_zip(&json!([one.clone(), one])).is_err());
    }
    #[test]
    fn frontend_workspace_schema_and_session_migration_backup_are_validated_natively() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/product-0.3.json")).unwrap();
        let text = serde_json::to_string(&fixture["workspace"]).unwrap();
        assert!(valid_workspace(&text));
        assert!(super::super::product::valid_session(&fixture["session"]));
        assert!(super::super::product::valid_session(&fixture["legacy"]));
        let mut bad = fixture["workspace"].clone();
        bad["docs"][0]["taskId"] = "missing".into();
        assert!(!valid_workspace(&bad.to_string()));
        let data = std::env::temp_dir().join(format!("sportide-upgrade-{}", std::process::id()));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("session.json"), fixture["legacy"].to_string()).unwrap();
        super::super::product::write_session(&data, &fixture["session"]).unwrap();
        let backup: Value = serde_json::from_slice(
            &std::fs::read(data.join("session-v2-before-upgrade.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(backup, fixture["legacy"]);
        super::super::product::checkpoint(&data, &fixture["session"]).unwrap();
        let access = super::super::product::FileAccess::default();
        assert_eq!(
            super::super::product::previous_workspace(&data, &access).unwrap(),
            Some(fixture["session"].clone())
        );
        assert_eq!(super::super::product::private_write_target(
            &data,
            &data.join("WORKSPACE-PREVIOUS.JSON")
        ), cfg!(windows));
        assert_eq!(super::super::product::private_write_target(
            &data,
            &data.join("SESSION-V2-BEFORE-UPGRADE.JSON")
        ), cfg!(windows));
    }
    #[test]
    fn workspace_files_require_explicit_grant_and_preserve_external_changes() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/product-0.3.json")).unwrap();
        let text = fixture["workspace"].to_string();
        let root =
            std::env::temp_dir().join(format!("sportide-workspace-files-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("Задачи с пробелами.sportide.json");
        std::fs::write(&path, &text).unwrap();
        let access = super::super::product::FileAccess::default();
        assert!(access.read_workspace(path.to_str().unwrap()).is_err());
        let path = access.grant(&path).unwrap();
        let loaded = access.read_workspace(path.to_str().unwrap()).unwrap();
        assert_eq!(loaded.text, text);
        std::fs::write(&path, "external").unwrap();
        assert!(access
            .save_transfer(&loaded.path, text.as_bytes(), Some(&loaded.hash))
            .unwrap_err()
            .contains("CONFLICT"));
        assert_eq!(std::fs::read(&path).unwrap(), b"external");
        let binary = root.join("tests.zip");
        std::fs::write(&binary, b"\xff\xfe").unwrap();
        access.grant(&binary).unwrap();
        assert_eq!(
            access.hash_granted(binary.to_str().unwrap()).unwrap(),
            super::super::runner::hash(b"\xff\xfe")
        );
    }
    #[test]
    fn simultaneous_writes_with_the_same_expected_hash_cannot_silently_overwrite_each_other() {
        let root =
            std::env::temp_dir().join(format!("sportide-concurrent-save-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("data.json");
        std::fs::write(&path, b"original").unwrap();
        let access = super::super::product::FileAccess::default();
        let granted = access.grant(&path).unwrap();
        let expected = access.hash_granted(granted.to_str().unwrap()).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
        let workers = ["first", "second"].map(|text| {
            let access = access.clone();
            let path = granted.clone();
            let expected = expected.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                access.save_transfer(path.to_str().unwrap(), text.as_bytes(), Some(&expected))
            })
        });
        barrier.wait();
        let results = workers.map(|w| w.join().unwrap());
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(results
            .iter()
            .find_map(|r| r.as_ref().err())
            .unwrap()
            .contains("CONFLICT"));
        let index = results.iter().position(|r| r.is_ok()).unwrap();
        assert_eq!(
            std::fs::read(&path).unwrap(),
            [b"first".as_slice(), b"second".as_slice()][index]
        );
    }
    #[test]
    fn refreshing_an_externally_changed_source_marks_the_portable_workspace_dirty() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/product-0.3.json")).unwrap();
        let root =
            std::env::temp_dir().join(format!("sportide-external-refresh-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let source = root.join("source.cpp");
        std::fs::write(&source, "external update").unwrap();
        let mut session = fixture["session"].clone();
        session["docs"][0]["path"] = source.to_string_lossy().into_owned().into();
        session["docs"][0]["text"] = "original".into();
        session["docs"][0]["savedText"] = "original".into();
        session["workspace"]["dirty"] = false.into();
        super::super::product::write_session(&root, &session).unwrap();
        let (loaded, warning) = super::super::product::read_session(
            &root,
            &super::super::product::FileAccess::default(),
        );
        let loaded = loaded.unwrap();
        assert!(warning.is_none());
        assert_eq!(loaded["docs"][0]["text"], "external update");
        assert_eq!(loaded["workspace"]["dirty"], true);
        assert_eq!(std::fs::read_to_string(source).unwrap(), "external update");
    }
}
