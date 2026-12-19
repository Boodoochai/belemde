//! Plain contest folders with lazy source files, exclusive ownership and recoverable autosave.
use crate::{
    product::{self, FileAccess},
    runner, storage,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    fs::OpenOptions,
    path::{Path, PathBuf},
    sync::Mutex,
};
const MANIFEST: &str = ".sportide.json";
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub name: String,
    pub language: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stress_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_name: Option<String>,
    pub text: String,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub anchor: usize,
    #[serde(default)]
    pub head: usize,
    #[serde(default)]
    pub scroll: f64,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub label: String,
    pub solved: bool,
    pub files: Vec<Source>,
    pub active_file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editor_layout: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stress_files: Option<HashMap<String, Option<String>>>,
    pub examples: Value,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Contest {
    pub version: u32,
    pub name: String,
    pub language: String,
    pub tasks: Vec<Task>,
    pub active_task: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub training: Option<Training>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Training {
    version: u32,
    started_at: u64,
    deadline: u64,
    attempts: Vec<TrainingAttempt>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrainingAttempt {
    task_id: String,
    at: u64,
    kind: String,
    verdict: String,
    run_id: String,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Opened {
    pub root: String,
    pub contest: Contest,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub parent: String,
    pub last_root: Option<String>,
    pub entries: Vec<Entry>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub root: String,
    pub name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileConflict {
    id: String,
    label: String,
    name: String,
    buffer: String,
    buffer_hash: String,
    disk: Option<String>,
    disk_hash: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileResolution {
    id: String,
    buffer_hash: String,
    disk_hash: Option<String>,
    use_disk: bool,
}

struct Handle {
    root: PathBuf,
    contest: Contest,
    manifest_hash: String,
    _lock: fs::File,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileEdit {
    kind: String,
    task: String,
    file: String,
    name: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileEditJournal {
    manifest: String,
    task: String,
    file: String,
    from: String,
    to: Option<String>,
    hash: String,
}
pub struct Manager {
    data: PathBuf,
    handles: Mutex<HashMap<PathBuf, Handle>>,
    catalog_write: Mutex<()>,
}
fn io(e: std::io::Error) -> String {
    e.to_string()
}
fn label(mut n: usize) -> String {
    n += 1;
    let mut out = String::new();
    while n > 0 {
        n -= 1;
        out.insert(0, (b'A' + (n % 26) as u8) as char);
        n /= 26;
    }
    out
}
fn language(name: &str) -> &str {
    if name.to_lowercase().ends_with(".py") || name.to_lowercase().ends_with(".pyw") {
        "python"
    } else {
        "cpp"
    }
}
const TASK_HELPERS: [&str; 5] = [
    "check.cpp", "gen_test.cpp", "gen_test.py", "compare.cpp", "compare.py",
];
fn task_helper(name: &str) -> bool {
    TASK_HELPERS.iter().any(|helper| helper.eq_ignore_ascii_case(name))
}
fn reserved_tool(name: &str) -> bool {
    task_helper(name) || ["brute.cpp", "brute.py"].iter().any(|helper| helper.eq_ignore_ascii_case(name))
}
fn stress_role(role: &str) -> bool {
    matches!(role, "generator" | "reference" | "comparator")
}
fn reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.encode_utf16().count() <= 96
        && !reserved(name)
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| c < ' ' || "<>:\"/\\|?*".contains(c))
        && [".cpp", ".cc", ".cxx", ".py", ".pyw"]
            .iter()
            .any(|ext| name.to_lowercase().ends_with(ext))
}
pub fn validate(c: &Contest) -> Result<(), String> {
    if c.version != 1
        || c.name.trim().is_empty()
        || c.name.encode_utf16().count() > 120
        || !matches!(c.language.as_str(), "cpp" | "python")
        || c.tasks.is_empty()
        || c.tasks.len() > 128
    {
        return Err("Неверный формат контеста".into());
    }
    if let Some(t) = &c.training {
        if t.version != 1 || !(60_000..=86_400_000).contains(&t.deadline.saturating_sub(t.started_at)) ||
            t.attempts.len() > 1000 || t.attempts.iter().any(|a| !(t.started_at..=t.deadline).contains(&a.at) ||
                !matches!(a.kind.as_str(), "local" | "judge") || !product::safe_id(&a.run_id) ||
                a.verdict.len() > 64 || !c.tasks.iter().any(|task| task.id == a.task_id)) {
            return Err("Неверный формат тренировки".into());
        }
    }
    let mut ids = HashSet::new();
    let mut total = 0;
    for (index, t) in c.tasks.iter().enumerate() {
        if !product::safe_id(&t.id)
            || !ids.insert(t.id.clone())
            || t.label != label(index)
            || t.files.len() > 23
            || t.files.iter().filter(|file| !reserved_tool(&file.name)).count() > 16
            || t.examples["id"] != t.id
            || !product::valid_test_collection(&t.examples, true)
        {
            return Err("Неверный формат задачи".into());
        }
        let mut names = HashSet::new();
        for f in &t.files {
            if !product::safe_id(&f.id)
                || !ids.insert(f.id.clone())
                || !valid_name(&f.name)
                || !names.insert(f.name.to_lowercase())
                || f.language != language(&f.name)
                || f.stress_role.as_deref().is_some_and(|role| !stress_role(role))
                || f.history_name.as_deref().is_some_and(|name| !valid_name(name))
                || f.text.len() > product::MAX_DOCUMENT
                || f.anchor > f.text.encode_utf16().count()
                || f.head > f.text.encode_utf16().count()
                || !f.scroll.is_finite()
                || f.scroll < 0.0
                || f.scroll > 1e9
                || !f.hash.is_empty()
                    && !(f.hash.len() == 64 && f.hash.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err("Неверный формат файла решения".into());
            }
            total += f.text.len();
        }
        if t.stress_files.as_ref().is_some_and(|roles| roles.iter().any(|(role, id)| {
            !stress_role(role) || match id {
                Some(id) => !t.files.iter().any(|file| &file.id == id && file.stress_role.as_ref() == Some(role)),
                None => role != "comparator",
            }
        })) {
            return Err("Неверный выбор файлов стресс-теста".into());
        }
        if t.examples["solutionId"].as_str().is_some_and(|id|
            !t.files.iter().any(|file| file.id == id && !task_helper(&file.name) && file.stress_role.is_none())) {
            return Err("Не найдено основное решение задачи".into());
        }
        let valid_active = match &t.active_file {
            Some(id) => t.files.iter().any(|f| &f.id == id),
            None => t.files.iter().all(|f| task_helper(&f.name)),
        };
        if !valid_active {
            return Err("Не найден активный файл задачи".into());
        }
    }
    if c.active_task
        .as_ref()
        .is_some_and(|id| !c.tasks.iter().any(|t| &t.id == id && t.active_file.is_some()))
    {
        return Err("Не найдена активная задача".into());
    }
    if total > product::MAX_SESSION
        || serde_json::to_vec(c).map_err(|e| e.to_string())?.len() > product::MAX_SESSION
    {
        return Err("Контест превышает 64 МиБ".into());
    }
    Ok(())
}
fn ordinary(path: &Path) -> Result<(), String> {
    let m = fs::symlink_metadata(path).map_err(io)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err("Ссылки и junction внутри контеста не поддерживаются".into());
        }
    }
    if m.file_type().is_symlink() {
        return Err("Ссылки внутри контеста не поддерживаются".into());
    }
    Ok(())
}
fn read(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    ordinary(path)?;
    if !path.is_file() || fs::metadata(path).map_err(io)?.len() > limit as u64 {
        return Err("Файл контеста слишком большой или недоступен".into());
    }
    fs::read(path).map_err(io)
}
fn source_path(root: &Path, t: &Task, f: &Source, create: bool) -> Result<PathBuf, String> {
    ordinary(root)?;
    let folder = root.join(&t.label);
    if !folder.exists() && create {
        fs::create_dir(&folder).map_err(io)?;
    }
    if folder.exists() {
        ordinary(&folder)?;
        if !folder.is_dir() {
            return Err("Вместо папки задачи находится файл".into());
        }
    }
    let p = folder.join(&f.name);
    if p.exists() {
        ordinary(&p)?;
        if !p.is_file() {
            return Err("Вместо исходника находится папка".into());
        }
    }
    Ok(p)
}
fn adopt_helpers(root: &Path, task: &mut Task) -> Result<(), String> {
    for name in TASK_HELPERS {
        if task.files.iter().any(|f| f.name.eq_ignore_ascii_case(name)) {
            continue;
        }
        let key = runner::hash(format!("{}/{name}", task.id).as_bytes());
        let mut file = Source {
            id: format!("helper-{}", &key[..32]),
            name: name.into(), language: language(name).into(), stress_role: None, history_name: None, text: String::new(),
            hash: String::new(), anchor: 0, head: 0, scroll: 0.0,
        };
        let path = source_path(root, task, &file, false)?;
        match fs::symlink_metadata(&path) {
            Ok(_) => {
                let bytes = read(&path, product::MAX_DOCUMENT)?;
                file.hash = runner::hash(&bytes);
                file.text = String::from_utf8(bytes)
                    .map_err(|_| format!("{}/{} должен быть в UTF-8", task.label, name))?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        }
        task.files.push(file);
    }
    Ok(())
}
fn locked(root: &Path) -> Result<fs::File, String> {
    let p = root.join(".sportide.lock");
    if p.exists() {
        ordinary(&p)?;
    }
    let mut o = OpenOptions::new();
    o.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.share_mode(0);
    }
    let error = "Контест уже открыт в другой копии IDE или папка недоступна";
    let file = o.open(&p).map_err(|_| error)?;
    #[cfg(not(windows))]
    file.try_lock().map_err(|_| error)?;
    Ok(file)
}

fn reconcile_file_edit(journal_path: &Path, root: &Path, contest: &Contest, manifest_hash: &str) -> Result<(), String> {
    if !journal_path.exists() { return Ok(()); }
    let journal: FileEditJournal = serde_json::from_slice(&read(&journal_path, 8192)?)
        .map_err(|_| "Журнал операции с файлом повреждён")?;
    if !valid_name(&journal.from) || journal.to.as_deref().is_some_and(|to| !valid_name(to)) ||
        journal.hash.len() != 64 || !journal.hash.bytes().all(|b| b.is_ascii_hexdigit()) ||
        !product::safe_id(&journal.file) {
        return Err("Неверный журнал операции с файлом".into());
    }
    let task = contest.tasks.iter().find(|t| t.id == journal.task).ok_or("Задача из журнала недоступна")?;
    let manifest_file = task.files.iter().find(|f| f.id == journal.file);
    let committed = match &journal.to {
        Some(to) => manifest_file.is_some_and(|f| f.name == *to && f.hash == journal.hash),
        None => manifest_file.is_none() && task.examples["deletedFile"]["id"] == journal.file,
    };
    if !committed && (manifest_hash != journal.manifest || !manifest_file.is_some_and(|f| f.name == journal.from)) {
        return Err("CONFLICT: контест изменился во время операции с файлом".into());
    }
    let obsolete = if committed { Some(journal.from.as_str()) } else { journal.to.as_deref() };
    if let Some(name) = obsolete {
        if !task.files.iter().any(|f| f.name.eq_ignore_ascii_case(name)) {
            let path = root.join(&task.label).join(name);
            let dir = root.join(&task.label);
            ordinary(&dir)?;
            if path.exists() {
                if runner::hash(&read(&path, product::MAX_DOCUMENT)?) != journal.hash {
                    return Err("CONFLICT: внешний файл изменился во время операции и сохранён на диске".into());
                }
                fs::remove_file(path).map_err(io)?;
            }
        }
    }
    fs::remove_file(journal_path).map_err(io)
}
impl Manager {
    pub fn new(data: PathBuf) -> Self {
        Self {
            data,
            handles: Mutex::new(HashMap::new()),
            catalog_write: Mutex::new(()),
        }
    }
    fn file_edit_path(&self, root: &Path) -> PathBuf {
        let hash = runner::hash(root.to_string_lossy().as_bytes());
        self.data.join("file-edits").join(format!("{hash}.json"))
    }
    pub fn catalog(&self) -> Result<Catalog, String> {
        let p = self.data.join("contests.json");
        if !p.exists() {
            return Ok(Catalog {
                parent: self.data.join("contests").to_string_lossy().into_owned(),
                ..Default::default()
            });
        }
        let c: Catalog = serde_json::from_slice(&read(&p, 1048576)?).map_err(|e| e.to_string())?;
        if !Path::new(&c.parent).is_absolute()
            || c.entries.len() > 30
            || c.entries
                .iter()
                .any(|e| !Path::new(&e.root).is_absolute() || e.name.len() > 1024)
        {
            return Err("Повреждён список контестов".into());
        }
        Ok(c)
    }
    fn write_catalog(&self, c: &Catalog) -> Result<(), String> {
        storage::atomic_write(
            &self.data.join("contests.json"),
            &serde_json::to_vec(c).map_err(|e| e.to_string())?,
        )
    }
    fn remember(&self, opened: &Opened, parent: Option<&Path>) -> Result<(), String> {
        let _guard=self.catalog_write.lock().map_err(|_| "Catalog write lock")?;
        let mut c = self.catalog()?;
        c.entries
            .retain(|e| e.root.to_lowercase() != opened.root.to_lowercase());
        c.entries.insert(
            0,
            Entry {
                root: opened.root.clone(),
                name: opened.contest.name.clone(),
            },
        );
        c.entries.truncate(30);
        c.last_root = Some(opened.root.clone());
        if let Some(p) = parent {
            c.parent = p.to_string_lossy().into_owned();
        }
        self.write_catalog(&c)
    }
    pub fn draft(&self) -> Result<(), String> {
        let _guard=self.catalog_write.lock().map_err(|_| "Catalog write lock")?;
        let mut c = self.catalog()?;
        c.last_root = None;
        self.write_catalog(&c)
    }
    pub fn release(&self, root: &str) -> Result<(), String> {
        self.handles
            .lock()
            .map_err(|_| "Contest lock")?
            .remove(&PathBuf::from(root));
        Ok(())
    }
    fn recovery_path(&self, root: &str) -> PathBuf {
        self.data.join(format!(
            "contest-conflict-{}.json",
            &runner::hash(root.as_bytes())[..20]
        ))
    }
    pub fn backup(&self, root: &str, c: &Contest) -> Result<(), String> {
        validate(c)?;
        if !self
            .handles
            .lock()
            .map_err(|_| "Contest lock")?
            .contains_key(Path::new(root))
        {
            return Err("Сначала откройте контест".into());
        }
        self.recover_copy(root, c)
    }
    pub fn recovery(&self, root: &str) -> Result<Opened, String> {
        let v: Opened = serde_json::from_slice(&read(
            &self.recovery_path(root),
            product::MAX_SESSION + 32768,
        )?)
        .map_err(|e| e.to_string())?;
        validate(&v.contest)?;
        Ok(v)
    }
    fn recover_copy(&self, root: &str, c: &Contest) -> Result<(), String> {
        storage::atomic_write(
            &self.recovery_path(root),
            &serde_json::to_vec(&Opened {
                root: root.into(),
                contest: c.clone(),
            })
            .map_err(|e| e.to_string())?,
        )
    }
    fn save_conflict(&self, root: &str, draft: &Contest, manifest_hash: &str) -> Result<(), String> {
        let bytes = serde_json::to_vec(&serde_json::json!({
            "root":root, "contest":draft, "manifestHash":manifest_hash,
        })).map_err(|error| error.to_string())?;
        storage::atomic_write(&self.recovery_path(root), &bytes)
    }
    pub fn create(
        &self,
        parent: &str,
        mut c: Contest,
        access: &FileAccess,
    ) -> Result<Opened, String> {
        validate(&c)?;
        for task in &mut c.tasks {
            for file in &mut task.files {
                file.hash.clear();
            }
        }
        let catalog = self.catalog()?;
        let p = PathBuf::from(parent);
        let default = self.data.join("contests");
        if p == default && !p.exists() {
            fs::create_dir_all(&p).map_err(io)?;
        }
        if p == default || p.to_string_lossy().to_lowercase() == catalog.parent.to_lowercase() {
            access.grant_folder(&p)?;
        }
        let parent = access.allowed_folder(parent)?;
        let mut name: String = c
            .name
            .chars()
            .map(|ch| {
                if ch < ' ' || "<>:\"/\\|?*".contains(ch) {
                    '-'
                } else {
                    ch
                }
            })
            .collect();
        name = name.trim_matches(['.', ' ']).to_owned();
        if name.is_empty() {
            name = "Контест".into();
        }
        if reserved(&name) {
            name.insert(name.find('.').unwrap_or(name.len()),'-');
        }
        let mut made = None;
        for i in 0..100 {
            let p = parent.join(if i == 0 {
                name.clone()
            } else {
                format!("{name} ({})", i + 1)
            });
            match fs::create_dir(&p) {
                Ok(()) => {
                    made = Some(p);
                    break;
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        let root = made.ok_or("Не удалось выбрать имя папки контеста")?;
        let lock = locked(&root)?;
        let mut handle = Handle {
            root: root.clone(),
            contest: c.clone(),
            manifest_hash: String::new(),
            _lock: lock,
        };
        self.flush(&mut handle, c)?;
        let opened = Opened {
            root: root.to_string_lossy().into_owned(),
            contest: handle.contest.clone(),
        };
        self.grant_sources(&opened, access)?;
        self.remember(&opened, Some(&parent))?;
        self.handles
            .lock()
            .map_err(|_| "Contest lock")?
            .insert(root, handle);
        Ok(opened)
    }
    fn grant_sources(&self, opened: &Opened, access: &FileAccess) -> Result<(), String> {
        access.grant_folder(Path::new(&opened.root))?;
        for t in &opened.contest.tasks {
            for f in &t.files {
                access.grant(&source_path(Path::new(&opened.root), t, f, false)?)?;
            }
        }
        Ok(())
    }
    fn allowed_root(&self, root: &str, access: &FileAccess) -> Result<PathBuf, String> {
        let catalog = self.catalog()?;
        if catalog
            .entries
            .iter()
            .any(|e| e.root.to_lowercase() == root.to_lowercase())
        {
            access.grant_folder(Path::new(root))?;
        }
        let root = access.allowed_folder(root)?;
        ordinary(&root)?;
        Ok(root)
    }
    fn conflict_handle(&self, root: &Path) -> Result<Handle, String> {
        let lock = locked(root)?;
        let bytes = read(&root.join(MANIFEST), product::MAX_SESSION)?;
        let contest = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        validate(&contest)?;
        let manifest_hash = runner::hash(&bytes);
        reconcile_file_edit(&self.file_edit_path(root), root, &contest, &manifest_hash)?;
        Ok(Handle { root: root.into(), contest, manifest_hash, _lock: lock })
    }
    fn pending_conflict(&self, h: &Handle) -> Option<Contest> {
        let root = h.root.to_str()?;
        let value: Value = serde_json::from_slice(&read(
            &self.recovery_path(root), product::MAX_SESSION + 32768
        ).ok()?).ok()?;
        if value["root"].as_str()? != root || value["manifestHash"].as_str()? != h.manifest_hash {
            return None;
        }
        let contest = serde_json::from_value(value["contest"].clone()).ok()?;
        validate(&contest).ok()?;
        Some(contest)
    }
    pub fn open(&self, root: &str, access: &FileAccess) -> Result<Opened, String> {
        let root = self.allowed_root(root, access)?;
        let mut handles = self.handles.lock().map_err(|_| "Contest lock")?;
        if let Some(h) = handles.get(&root) {
            return Ok(Opened {
                root: root.to_string_lossy().into_owned(),
                contest: h.contest.clone(),
            });
        }
        let mut handle = self.conflict_handle(&root)?;
        if self.pending_conflict(&handle).is_some() {
            return Err("CONFLICT: сохранена незавершённая правка. Сравните версии файлов.".into());
        }
        let mut c = handle.contest.clone();
        let bytes = read(&root.join(MANIFEST), product::MAX_SESSION)?;
        if runner::hash(&bytes) != handle.manifest_hash {
            return Err("CONFLICT: служебный файл контеста изменён снаружи".into());
        }
        let before_upgrade = root.join(".sportide-before-0.39.json");
        if !before_upgrade.exists() {
            storage::save_checked(&before_upgrade, &bytes, None)?;
        }
        let recovery = c.clone();
        for t in &mut c.tasks {
            let task = t.clone();
            for f in &mut t.files {
                let p = source_path(&root, &task, f, false)?;
                let desired = runner::hash(f.text.as_bytes());
                if p.exists() {
                    let bytes = read(&p, product::MAX_DOCUMENT)?;
                    let actual = runner::hash(&bytes);
                    if desired == f.hash {
                        f.text = String::from_utf8(bytes).map_err(|_| "Исходник не в UTF-8")?;
                        f.hash = actual;
                    } else if actual == desired {
                        f.hash = actual;
                    } else if actual != f.hash {
                        self.recover_copy(root.to_str().ok_or("Invalid root")?, &recovery)?;
                        return Err("CONFLICT: незавершённое сохранение и внешние правки. Копия кода сохранена в .sportide.json".into());
                    }
                } else if !f.hash.is_empty() {
                    self.recover_copy(root.to_str().ok_or("Invalid root")?, &recovery)?;
                    return Err(format!(
                        "CONFLICT: файл {}/{} удалён снаружи",
                        t.label, f.name
                    ));
                }
                f.anchor = f.anchor.min(f.text.encode_utf16().count());
                f.head = f.head.min(f.text.encode_utf16().count());
            }
            adopt_helpers(&root, t)?;
        }
        handle.contest = c.clone();
        self.flush(&mut handle, c)?;
        let opened = Opened {
            root: root.to_string_lossy().into_owned(),
            contest: handle.contest.clone(),
        };
        self.grant_sources(&opened, access)?;
        self.remember(&opened, None)?;
        handles.insert(root, handle);
        drop(handles);
        Ok(opened)
    }
    pub fn save(&self, root: &str, c: Contest, access: &FileAccess) -> Result<Opened, String> {
        validate(&c)?;
        let mut handles = self.handles.lock().map_err(|_| "Contest lock")?;
        let h = handles
            .get_mut(Path::new(root))
            .ok_or("Сначала откройте контест")?;
        if let Err(error) = self.flush(h, c.clone()) {
            let backup = if error.starts_with("CONFLICT:") {
                self.save_conflict(root, &c, &h.manifest_hash)
            } else {
                self.recover_copy(root, &c)
            };
            if let Err(backup) = backup {
                return Err(format!(
                    "Не удалось записать резервную копию: {backup}. {error}"
                ));
            }
            return Err(error);
        }
        let opened = Opened {
            root: root.into(),
            contest: h.contest.clone(),
        };
        self.grant_sources(&opened, access)?;
        Ok(opened)
    }
    pub fn file_conflicts(&self, root: &str, draft: Option<Contest>, access: &FileAccess) -> Result<Vec<FileConflict>, String> {
        let root = self.allowed_root(root, access)?;
        let handles = self.handles.lock().map_err(|_| "Contest lock")?;
        if let Some(handle) = handles.get(&root) {
            let draft = draft.unwrap_or_else(|| handle.contest.clone());
            return self.conflicts(handle, &draft);
        }
        let handle = self.conflict_handle(&root)?;
        let draft = self.pending_conflict(&handle).unwrap_or_else(|| handle.contest.clone());
        self.conflicts(&handle, &draft)
    }

    fn conflicts(&self, handle: &Handle, draft: &Contest) -> Result<Vec<FileConflict>, String> {
        self.check_manifest(handle)?;
        validate(draft)?;
        check_source_identity(&handle.contest, draft, &HashMap::new())?;
        let mut result = Vec::new();
        let old_files = source_index(&handle.contest);
        let mut size = 0;
        for task in &draft.tasks {
            for file in &task.files {
                let old = old_files.get(&file.id).copied();
                let path = source_path(&handle.root, task, file, false)?;
                let bytes = source_bytes(&path)?;
                let disk_hash = bytes.as_ref().map(|bytes| runner::hash(bytes));
                if same_source(old, disk_hash.as_deref()) { continue; }
                let disk = bytes.map(String::from_utf8).transpose().map_err(|_|
                    format!("Исходник {}/{} на диске не в UTF-8", task.label, file.name))?;
                size += file.text.len() + disk.as_ref().map_or(0, String::len);
                if size > product::MAX_SESSION {
                    return Err("Версии конфликтующих файлов превышают лимит просмотра.".into());
                }
                result.push(FileConflict { id: file.id.clone(), label: task.label.clone(), name: file.name.clone(),
                    buffer_hash: runner::hash(file.text.as_bytes()), buffer: file.text.clone(), disk, disk_hash });
            }
        }
        Ok(result)
    }

    pub fn resolve_files(&self, root: &str, draft: Option<Contest>, choices: Vec<FileResolution>,
        access: &FileAccess) -> Result<Opened, String> {
        let root = self.allowed_root(root, access)?;
        let mut handles = self.handles.lock().map_err(|_| "Contest lock")?;
        let mut detached = if handles.contains_key(&root) { None } else { Some(self.conflict_handle(&root)?) };
        let handle = handles.get_mut(&root).or(detached.as_mut()).unwrap();
        let mut next = draft.unwrap_or_else(|| self.pending_conflict(handle).unwrap_or_else(|| handle.contest.clone()));
        let conflicts = self.conflicts(handle, &next)?;
        let count = choices.len();
        let choices: HashMap<_, _> = choices.into_iter().map(|choice| (choice.id.clone(), choice)).collect();
        let stale = "Версии файлов изменились. Откройте сравнение заново.";
        if conflicts.len() != count || choices.len() != count { return Err(stale.into()); }
        let backup = next.clone();
        for conflict in conflicts {
            let choice = choices.get(&conflict.id).ok_or(stale)?;
            if choice.buffer_hash != conflict.buffer_hash || choice.disk_hash != conflict.disk_hash {
                return Err(stale.into());
            }
            if !choice.use_disk { continue; }
            let task = next.tasks.iter_mut().find(|task| task.files.iter().any(|f| f.id == conflict.id)).unwrap();
            let index = task.files.iter().position(|file| file.id == conflict.id).unwrap();
            if let Some(disk) = conflict.disk {
                let file = &mut task.files[index];
                file.text = disk;
                let len = file.text.encode_utf16().count();
                file.anchor = file.anchor.min(len);
                file.head = file.head.min(len);
            } else {
                remove_task_file(task, index)?;
                if task.active_file.is_none() && next.active_task.as_ref() == Some(&task.id) {
                    next.active_task = None;
                }
            }
        }
        let root_name = root.to_str().ok_or("Некорректный путь контеста")?;
        let before_upgrade = root.join(".sportide-before-0.39.json");
        if !before_upgrade.exists() {
            let bytes = read(&root.join(MANIFEST), product::MAX_SESSION)?;
            if runner::hash(&bytes) != handle.manifest_hash {
                return Err("CONFLICT: служебный файл контеста изменён снаружи".into());
            }
            storage::save_checked(&before_upgrade, &bytes, None)?;
        }
        self.save_conflict(root_name, &backup, &handle.manifest_hash)?;
        self.flush_resolved(handle, next, &choices)?;
        let opened = Opened { root: root.to_string_lossy().into_owned(), contest: handle.contest.clone() };
        self.grant_sources(&opened, access)?;
        if let Some(handle) = detached {
            self.remember(&opened, None)?;
            handles.insert(root, handle);
        }
        Ok(opened)
    }

    pub fn edit_file(&self, root: &str, edit: FileEdit, access: &FileAccess) -> Result<Opened, String> {
        let mut handles = self.handles.lock().map_err(|_| "Contest lock")?;
        let h = handles.get_mut(Path::new(root)).ok_or("Сначала откройте контест")?;
        let journal_path = self.file_edit_path(&h.root);
        reconcile_file_edit(&journal_path, &h.root, &h.contest, &h.manifest_hash)?;
        let manifest = h.root.join(MANIFEST);
        if runner::hash(&read(&manifest, product::MAX_SESSION)?) != h.manifest_hash {
            return Err("CONFLICT: служебный файл контеста изменён снаружи".into());
        }
        let mut next = h.contest.clone();
        let task = next.tasks.iter_mut().find(|t| t.id == edit.task).ok_or("Задача недоступна")?;
        if edit.kind == "restore" {
            let mut file: Source = serde_json::from_value(task.examples["deletedFile"].clone())
                .map_err(|_| "В этой задаче нет удалённого файла")?;
            if file.id != edit.file { return Err("Удалённый файл уже изменился".into()); }
            file.hash.clear();
            task.active_file = Some(file.id.clone());
            task.files.push(file);
            task.examples.as_object_mut().unwrap().remove("deletedFile");
            self.flush(h, next)?;
        } else {
            let index = task.files.iter().position(|file| file.id == edit.file).ok_or("Файл недоступен")?;
            let mut file = task.files[index].clone();
            let old_name = file.name.clone();
            let old_path = source_path(&h.root, task, &file, false)?;
            let bytes = read(&old_path, product::MAX_DOCUMENT)?;
            let hash = runner::hash(&bytes);
            if hash != file.hash { return Err("CONFLICT: файл изменён снаружи".into()); }
            let mut target = None;
            let mut journal = None;
            match edit.kind.as_str() {
                "rename" | "copy" => {
                    let name = edit.name.ok_or("Укажите имя файла")?;
                    if !valid_name(&name) || language(&name) != file.language ||
                        task.files.iter().any(|other| other.name.eq_ignore_ascii_case(&name)) {
                        return Err("Укажите свободное имя с тем же расширением языка".into());
                    }
                    file.name = name;
                    if edit.kind == "copy" {
                        file.id = format!("f-{}", &runner::hash(format!("{}:{}:{}", task.id, file.name,
                            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()).as_bytes())[..32]);
                        file.history_name = None;
                        file.stress_role = None;
                        file.hash.clear();
                        task.active_file = Some(file.id.clone());
                        task.files.push(file);
                    } else {
                        if old_name.eq_ignore_ascii_case("check.cpp") || file.name.eq_ignore_ascii_case("check.cpp") {
                            return Err("Файл чекера использует имя check.cpp".into());
                        }
                        if file.history_name.is_none() { file.history_name = Some(old_name.clone()); }
                        target = Some(source_path(&h.root, task, &file, false)?);
                        journal = Some(FileEditJournal { manifest: h.manifest_hash.clone(), task: task.id.clone(), file: file.id.clone(),
                            from: old_name, to: Some(file.name.clone()), hash });
                        task.files[index] = file;
                    }
                }
                "delete" => {
                    journal = Some(FileEditJournal { manifest: h.manifest_hash.clone(), task: task.id.clone(), file: file.id.clone(),
                        from: old_name, to: None, hash });
                    remove_task_file(task, index)?;
                    if task.active_file.is_none() && next.active_task.as_ref() == Some(&task.id) { next.active_task = None; }
                }
                _ => return Err("Неизвестная операция с файлом".into()),
            }
            if let Some(journal) = journal {
                validate(&next)?;
                let target_bytes = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
                if target.as_ref().is_some_and(|path| path.exists()) { return Err("Файл с таким именем уже есть на диске".into()); }
                storage::save_checked(&journal_path, &serde_json::to_vec(&journal).map_err(|e| e.to_string())?, None)?;
                if let Some(path) = target { storage::save_checked(&path, &bytes, None)?; }
                h.manifest_hash = storage::save_checked(&manifest, &target_bytes, Some(&h.manifest_hash))?;
                h.contest = next;
                reconcile_file_edit(&journal_path, &h.root, &h.contest, &h.manifest_hash)?;
            } else {
                self.flush(h, next)?;
            }
        }
        let result = Opened { root: root.into(), contest: h.contest.clone() };
        self.grant_sources(&result, access)?;
        Ok(result)
    }
    fn flush(&self, h: &mut Handle, next: Contest) -> Result<(), String> {
        self.flush_resolved(h, next, &HashMap::new())
    }

    fn check_manifest(&self, h: &Handle) -> Result<(), String> {
        reconcile_file_edit(&self.file_edit_path(&h.root), &h.root, &h.contest, &h.manifest_hash)?;
        let path = h.root.join(MANIFEST);
        if path.exists() {
            if runner::hash(&read(&path, product::MAX_SESSION)?) != h.manifest_hash {
                return Err("CONFLICT: служебный файл контеста изменён снаружи".into());
            }
        } else if !h.manifest_hash.is_empty() {
            return Err("CONFLICT: служебный файл контеста удалён".into());
        }
        Ok(())
    }

    fn flush_resolved(&self, h: &mut Handle, mut next: Contest, choices: &HashMap<String, FileResolution>) -> Result<(), String> {
        self.check_manifest(h)?;
        validate(&next)?;
        check_source_identity(&h.contest, &next, choices)?;
        for task in &h.contest.tasks {
            for file in &task.files {
                if choices.get(&file.id).is_some_and(|choice| choice.use_disk && choice.disk_hash.is_none()) &&
                    source_bytes(&source_path(&h.root, task, file, false)?)?.is_some() {
                    return Err(format!("CONFLICT: {}/{} снова появился на диске", task.label, file.name));
                }
            }
        }
        let path = h.root.join(MANIFEST);
        let mut writes = Vec::new();
        let old_files = source_index(&h.contest);
        for t in &mut next.tasks {
            let task = t.clone();
            for f in &mut t.files {
                let p = source_path(&h.root, &task, f, false)?;
                let old = old_files.get(&f.id).copied();
                let actual = source_bytes(&p)?.map(|bytes| runner::hash(&bytes));
                let desired = runner::hash(f.text.as_bytes());
                let matches = match choices.get(&f.id) {
                    Some(choice) => choice.disk_hash == actual,
                    None => same_source(old, actual.as_deref()),
                };
                if !matches {
                    return Err(format!(
                        "CONFLICT: {}/{} изменён или удалён снаружи. Автосохранение приостановлено",
                        t.label, f.name
                    ));
                }
                f.hash = actual.clone().unwrap_or_default();
                if actual.as_deref() != Some(&desired) {
                    writes.push((t.label.clone(), f.name.clone(), f.text.clone(), actual));
                }
            }
        }
        let bytes = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
        h.manifest_hash = storage::save_checked(
            &path,
            &bytes,
            if h.manifest_hash.is_empty() {
                None
            } else {
                Some(&h.manifest_hash)
            },
        )?;
        h.contest = next.clone();
        // The atomic manifest stores desired text plus the old disk hash until all writes finish.
        for (label, name, text, expected) in writes {
            let task = next.tasks.iter().find(|t| t.label == label).unwrap();
            let file = task.files.iter().find(|f| f.name == name).unwrap();
            let p = source_path(&h.root, task, file, true)?;
            storage::save_checked(&p, text.as_bytes(), expected.as_deref())?;
        }
        for t in &mut next.tasks {
            for f in &mut t.files {
                f.hash = runner::hash(f.text.as_bytes());
            }
        }
        let bytes = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
        h.manifest_hash = storage::save_checked(&path, &bytes, Some(&h.manifest_hash))?;
        h.contest = next;
        Ok(())
    }
}

fn remove_task_file(task: &mut Task, index: usize) -> Result<(), String> {
    let file = task.files.remove(index);
    if let Some(roles) = &mut task.stress_files {
        roles.retain(|_, id| id.as_deref() != Some(file.id.as_str()));
    }
    if task.examples["solutionId"] == file.id {
        task.examples.as_object_mut().unwrap().remove("solutionId");
    }
    if task.active_file.as_ref() == Some(&file.id) {
        task.active_file = task.files.iter().find(|f| !task_helper(&f.name) && f.stress_role.is_none())
            .or(task.files.first()).map(|f| f.id.clone());
    }
    task.examples["deletedFile"] = serde_json::to_value(&file).map_err(|e| e.to_string())?;
    Ok(())
}

fn check_source_identity(old: &Contest, next: &Contest, choices: &HashMap<String, FileResolution>) -> Result<(), String> {
    for task in &old.tasks {
        let updated = next.tasks.iter().find(|t| t.id == task.id).ok_or("Нельзя удалять задачу через автосохранение")?;
        if updated.label != task.label { return Err("Нельзя менять букву существующей задачи".into()); }
        for file in &task.files {
            if let Some(replacement) = updated.files.iter().find(|f| f.id == file.id) {
                if replacement.name == file.name { continue; }
            } else if choices.get(&file.id).is_some_and(|choice| choice.use_disk && choice.disk_hash.is_none()) {
                continue;
            }
            return Err("Нельзя удалять или переименовывать файл через автосохранение".into());
        }
    }
    Ok(())
}

fn source_index(contest: &Contest) -> HashMap<&String, &Source> {
    contest.tasks.iter().flat_map(|t| &t.files).map(|f| (&f.id, f)).collect()
}

fn source_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => read(path, product::MAX_DOCUMENT).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io(error)),
    }
}

fn same_source(old: Option<&Source>, actual: Option<&str>) -> bool {
    let expected = old.map(|f| f.hash.as_str()).filter(|hash| !hash.is_empty());
    actual == expected || actual.is_some_and(|hash| old.is_some_and(|f| runner::hash(f.text.as_bytes()) == hash))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn fixture() -> Contest {
        Contest{version:1,name:"Контест с пробелами 🐍".into(),language:"cpp".into(),active_task:None,training:None,tasks:(0..15).map(|i|{let id=format!("task-{i}");Task{id:id.clone(),label:label(i),solved:false,files:vec![],active_file:None,editor_layout:None,stress_files:None,examples:json!({"id":id,"name":"","contest":"","tests":[{"id":"case-one","name":"Ввод 1","stdin":"","has_expected":false,"expected":null,"checker":"tokens","enabled":true,"notes":""}],"selectedTest":"case-one"})}}).collect()}
    }
    #[test]
    fn failed_catalog_commit_does_not_leave_an_invisible_contest_lock() {
        let (root,manager,access)=env();
        fs::create_dir_all(&manager.data).unwrap();
        let p=manager.data.join("contests.json");
        fs::write(&p,serde_json::to_vec(&Catalog{parent:root.to_string_lossy().into(),..Default::default()}).unwrap()).unwrap();
        let mut perms=fs::metadata(&p).unwrap().permissions();perms.set_readonly(true);fs::set_permissions(&p,perms).unwrap();
        let result=manager.create(root.to_str().unwrap(),fixture(),&access);
        let mut perms=fs::metadata(&p).unwrap().permissions();perms.set_readonly(false);fs::set_permissions(&p,perms).unwrap();
        assert!(result.is_err());
        assert!(manager.handles.lock().unwrap().is_empty());
        let folder=fs::read_dir(&root).unwrap().flatten().find(|e|e.path().join(MANIFEST).is_file()).unwrap().path();
        let mut perms=fs::metadata(&p).unwrap().permissions();perms.set_readonly(true);fs::set_permissions(&p,perms).unwrap();
        let result=manager.open(folder.to_str().unwrap(),&access);
        let mut perms=fs::metadata(&p).unwrap().permissions();perms.set_readonly(false);fs::set_permissions(&p,perms).unwrap();
        assert!(result.is_err());assert!(manager.handles.lock().unwrap().is_empty());
    }
    #[test]
    fn windows_device_names_can_be_used_as_contest_titles() {
        let (root,manager,access)=env();
        for name in ["COM1","LPT9","NUL.txt","CON"] {
            let mut c=fixture();c.name=name.into();
            let opened=manager.create(root.to_str().unwrap(),c,&access).unwrap();
            assert_eq!(opened.contest.name,name);
            assert!(!reserved(Path::new(&opened.root).file_name().unwrap().to_str().unwrap()));
        }
    }
    fn env() -> (PathBuf, Manager, FileAccess) {
        let root = std::env::temp_dir().join(format!(
            "contest-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let access = FileAccess::default();
        access.grant_folder(&root).unwrap();
        let manager = Manager::new(root.join("profile"));
        (root, manager, access)
    }
    fn source(name: &str, id: &str, text: &str) -> Source {
        Source {
            id: id.into(),
            name: name.into(),
            language: language(name).into(),
            stress_role: None,
            history_name: None,
            text: text.into(),
            hash: String::new(),
            anchor: 0,
            head: 0,
            scroll: 0.0,
        }
    }
    fn start(c: &mut Contest) {
        let t = &mut c.tasks[0];
        t.files
            .push(source("main.cpp", "file-cpp", "int main(){}\r\n"));
        t.active_file = Some("file-cpp".into());
        c.active_task = Some(t.id.clone());
    }
    #[test]
    fn explicit_file_operations_keep_stable_identity_and_restore_deleted_content() {
        let (root, manager, access) = env();
        let mut fixture = fixture();
        start(&mut fixture);
        let book = manager.create(root.to_str().unwrap(), fixture, &access).unwrap();
        let task = book.contest.tasks[0].id.clone();
        let edit = |kind: &str, name: Option<&str>| manager.edit_file(&book.root, FileEdit {
            kind: kind.into(), task: task.clone(), file: "file-cpp".into(), name: name.map(str::to_owned),
        }, &access).unwrap();
        let renamed = edit("rename", Some("solution.cpp"));
        assert_eq!(renamed.contest.tasks[0].files[0].id, "file-cpp");
        assert_eq!(renamed.contest.tasks[0].files[0].history_name.as_deref(), Some("main.cpp"));
        assert!(!Path::new(&book.root).join("A/main.cpp").exists());
        let removed = edit("delete", None);
        assert!(removed.contest.tasks[0].files.is_empty());
        let restored = edit("restore", None);
        assert_eq!(restored.contest.tasks[0].files[0].text, "int main(){}\r\n");
        assert!(Path::new(&book.root).join("A/solution.cpp").is_file());
        assert!(!manager.file_edit_path(Path::new(&book.root)).exists());
    }
    #[test]
    fn legacy_contests_adopt_existing_helpers_and_keep_missing_files_lazy() {
        let (root, m, a) = env();
        let opened = m.create(root.to_str().unwrap(), fixture(), &a).unwrap();
        let folder = Path::new(&opened.root);
        assert_eq!(fs::read_dir(folder).unwrap().count(), 2);
        assert!(!folder.join("A").exists());
        let mut c = opened.contest;
        start(&mut c);
        c.tasks[0].editor_layout = Some(json!({
            "focused":"left", "root":{
                "id":"split", "axis":"columns", "ratio":58,
                "first":{"id":"left","tabs":["file-cpp"],"active":"file-cpp"},
                "second":{"id":"right","tabs":[],"active":null}
            }
        }));
        let saved = m.save(&opened.root, c, &a).unwrap();
        assert_eq!(
            fs::read_to_string(folder.join("A/main.cpp")).unwrap(),
            "int main(){}\r\n"
        );
        assert!(!folder.join("B").exists());
        let checker = "int main(){return 1;}\n";
        fs::write(folder.join("A/check.cpp"), checker).unwrap();
        m.release(&opened.root).unwrap();
        let loaded = m.open(&opened.root, &a).unwrap();
        assert_eq!(loaded.contest.tasks.len(), 15);
        assert_eq!(
            loaded.contest.tasks[0].files[0].hash,
            saved.contest.tasks[0].files[0].hash
        );
        assert_eq!(loaded.contest.active_task, Some("task-0".into()));
        assert_eq!(loaded.contest.tasks[0].editor_layout, saved.contest.tasks[0].editor_layout);
        assert_eq!(fs::read_to_string(folder.join("A/check.cpp")).unwrap(), checker);
        assert_eq!(loaded.contest.tasks[0].files[1].text, checker);
        assert!(!folder.join("A/gen_test.cpp").exists());
        assert!(!folder.join("A/compare.cpp").exists());
        assert!(!folder.join("B").exists());
        assert!(loaded.contest.tasks[1].files.is_empty());
        assert!(loaded.contest.tasks[1].active_file.is_none());
        assert!(!folder.join("B/main.cpp").exists());
    }
    #[test]
    fn cpp_python_and_brute_keep_independent_text_shared_samples_and_copy_into_new_folder() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        c.tasks[0]
            .files
            .push(source("main.py", "file-py", "print('Привет 🐍')\n"));
        c.tasks[0]
            .files
            .push(source("brute.cpp", "file-brute", "int main(){return 0;}"));
        c.tasks[0].examples["tests"][0]["stdin"] = "5\r\n".into();
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let mut next = opened.contest.clone();
        next.tasks[0].files[1].text = "print(42)\n".into();
        next.tasks[0].solved = true;
        let saved = m.save(&opened.root, next, &a).unwrap();
        assert_eq!(
            fs::read_to_string(Path::new(&opened.root).join("A/main.py")).unwrap(),
            "print(42)\n"
        );
        assert_eq!(saved.contest.tasks[0].files[0].text, "int main(){}\r\n");
        let copy = m.create(root.to_str().unwrap(), saved.contest, &a).unwrap();
        assert_ne!(copy.root, opened.root);
        assert_eq!(
            fs::read_to_string(Path::new(&copy.root).join("A/main.py")).unwrap(),
            "print(42)\n"
        );
        assert!(copy.contest.tasks[0].solved);
        assert_eq!(copy.contest.tasks[0].examples["tests"][0]["stdin"], "5\r\n");
    }
    #[test]
    fn external_source_edit_blocks_autosave_and_reopens_into_recovery() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let p = Path::new(&opened.root).join("A/main.cpp");
        fs::write(&p, "external").unwrap();
        let mut changed = opened.contest;
        changed.tasks[0].files[0].text = "unsaved local".into();
        assert!(m
            .save(&opened.root, changed, &a)
            .unwrap_err()
            .contains("CONFLICT"));
        assert_eq!(fs::read_to_string(&p).unwrap(), "external");
        assert_eq!(
            m.recovery(&opened.root).unwrap().contest.tasks[0].files[0].text,
            "unsaved local"
        );
        m.release(&opened.root).unwrap();
        assert!(m.open(&opened.root, &a).unwrap_err().contains("CONFLICT"));
        let rows = m.file_conflicts(&opened.root, None, &a).unwrap();
        assert_eq!(rows[0].buffer, "unsaved local");
        assert_eq!(rows[0].disk.as_deref(), Some("external"));
        let resolved = m.resolve_files(&opened.root, None, vec![choose(&rows[0], true)], &a).unwrap();
        assert_eq!(resolved.contest.tasks[0].files[0].text, "external");
        m.release(&opened.root).unwrap();
        assert_eq!(m.open(&opened.root, &a).unwrap().contest.tasks[0].files[0].text, "external");
        assert_eq!(
            m.recovery(&opened.root).unwrap().contest.tasks[0].files[0].text,
            "unsaved local"
        );
    }
    fn choose(row: &FileConflict, use_disk: bool) -> FileResolution {
        FileResolution { id: row.id.clone(), buffer_hash: row.buffer_hash.clone(),
            disk_hash: row.disk_hash.clone(), use_disk }
    }

    #[test]
    fn resolves_multiple_files_independently_and_rejects_stale_choices() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        c.tasks[1].files.push(source("main.py", "other", "saved"));
        c.tasks[1].active_file = Some("other".into());
        c.tasks[2].files.push(source("main.cpp", "unaffected", "saved"));
        c.tasks[2].active_file = Some("unaffected".into());
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let folder = Path::new(&opened.root);
        let first = folder.join("A/main.cpp");
        let second = folder.join("B/main.py");
        let mut draft = opened.contest;
        draft.tasks[0].files[0].text = "buffer A".into();
        draft.tasks[1].files[0].text = "buffer B".into();
        draft.tasks[2].files[0].text = "local C".into();
        fs::write(&first, "external A").unwrap();
        fs::write(&second, "external B").unwrap();
        let rows = m.file_conflicts(&opened.root, Some(draft.clone()), &a).unwrap();
        assert_eq!(rows.len(), 2);
        fs::write(&second, "external B2").unwrap();
        assert!(m.resolve_files(&opened.root, Some(draft.clone()),
            vec![choose(&rows[0], false), choose(&rows[1], true)], &a).is_err());
        assert_eq!(fs::read_to_string(&first).unwrap(), "external A");
        let rows = m.file_conflicts(&opened.root, Some(draft.clone()), &a).unwrap();
        let saved = m.resolve_files(&opened.root, Some(draft),
            vec![choose(&rows[0], false), choose(&rows[1], true)], &a).unwrap();
        assert_eq!(fs::read_to_string(&first).unwrap(), "buffer A");
        assert_eq!(saved.contest.tasks[1].files[0].text, "external B2");
        assert_eq!(fs::read_to_string(folder.join("C/main.cpp")).unwrap(), "local C");
        assert_eq!(m.recovery(&opened.root).unwrap().contest.tasks[1].files[0].text, "buffer B");
    }

    #[test]
    fn accepts_external_deletion_with_recoverable_content() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        c.tasks[0].examples["solutionId"] = json!("file-cpp");
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let path = Path::new(&opened.root).join("A/main.cpp");
        fs::remove_file(&path).unwrap();
        m.release(&opened.root).unwrap();
        assert!(m.open(&opened.root, &a).unwrap_err().contains("CONFLICT"));
        let rows = m.file_conflicts(&opened.root, None, &a).unwrap();
        assert!(rows[0].disk.is_none());
        let saved = m.resolve_files(&opened.root, None, vec![choose(&rows[0], true)], &a).unwrap();
        assert!(!path.exists());
        let task = &saved.contest.tasks[0];
        assert!(task.files.iter().all(|f| f.id != "file-cpp"));
        assert!(task.examples["solutionId"].is_null());
        assert_eq!(task.examples["deletedFile"]["id"], "file-cpp");
    }

    #[test]
    fn interrupted_manifest_commit_recovers_remaining_source_writes() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        c.tasks[0]
            .files
            .push(source("main.py", "file-py", "print(0)"));
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let mut pending = opened.contest;
        pending.tasks[0].files[0].text = "new cpp".into();
        pending.tasks[0].files[1].text = "print(1)".into();
        storage::atomic_write(
            &Path::new(&opened.root).join(MANIFEST),
            &serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();
        fs::write(Path::new(&opened.root).join("A/main.cpp"), "new cpp").unwrap();
        m.release(&opened.root).unwrap();
        let restored = m.open(&opened.root, &a).unwrap();
        for file in &restored.contest.tasks[0].files {
            assert_eq!(
                fs::read_to_string(Path::new(&opened.root).join("A").join(&file.name)).unwrap(),
                file.text
            );
            assert_eq!(file.hash, runner::hash(file.text.as_bytes()));
        }
    }
    #[test]
    fn pending_commit_cannot_overwrite_external_changes() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let mut pending = opened.contest;
        pending.tasks[0].files[0].text = "pending code".into();
        storage::atomic_write(
            &Path::new(&opened.root).join(MANIFEST),
            &serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();
        fs::write(Path::new(&opened.root).join("A/main.cpp"), "third version").unwrap();
        m.release(&opened.root).unwrap();
        assert!(m.open(&opened.root, &a).unwrap_err().contains("CONFLICT"));
        assert_eq!(
            fs::read_to_string(Path::new(&opened.root).join("A/main.cpp")).unwrap(),
            "third version"
        );
        let disk: Contest =
            serde_json::from_slice(&fs::read(Path::new(&opened.root).join(MANIFEST)).unwrap())
                .unwrap();
        assert_eq!(disk.tasks[0].files[0].text, "pending code");
    }
    #[test]
    fn missing_existing_or_untracked_new_sources_are_never_silently_replaced() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let p = Path::new(&opened.root).join("A/main.cpp");
        fs::remove_file(&p).unwrap();
        assert!(m.save(&opened.root, opened.contest.clone(), &a).is_err());
        assert!(!p.exists());
        fs::write(&p, &opened.contest.tasks[0].files[0].text).unwrap();
        let external = Path::new(&opened.root).join("A/main.py");
        fs::write(&external, "keep me").unwrap();
        let mut next = opened.contest;
        next.tasks[0]
            .files
            .push(source("main.py", "file-py", "overwrite"));
        assert!(m.save(&opened.root, next, &a).is_err());
        assert_eq!(fs::read_to_string(external).unwrap(), "keep me");
    }
    #[test]
    fn exclusive_contest_lock_and_explicit_parent_grants_are_required() {
        let (root, m, a) = env();
        let ungranted = FileAccess::default();
        assert!(m
            .create(root.to_str().unwrap(), fixture(), &ungranted)
            .is_err());
        let opened = m.create(root.to_str().unwrap(), fixture(), &a).unwrap();
        let second = Manager::new(root.join("other-profile"));
        assert!(second
            .open(&opened.root, &a)
            .unwrap_err()
            .contains("другой копии"));
        m.release(&opened.root).unwrap();
        assert!(second.open(&opened.root, &a).is_ok());
    }
    #[test]
    fn validation_rejects_traversal_reserved_names_duplicate_letters_ids_and_large_text() {
        for name in [
            "../main.py",
            "x\\main.cpp",
            "CON.cpp",
            "com1.py",
            "NUL.py",
            "a.py ",
            "a.py.",
            "a:1.cpp",
        ] {
            assert!(!valid_name(name), "{name}");
        }
        for name in ["main.py", "main.cpp", "brute 2.cpp", "решение.py"] {
            assert!(valid_name(name));
        }
        assert_eq!(label(25), "Z");
        assert_eq!(label(26), "AA");
        let mut c = fixture();
        start(&mut c);
        c.tasks[1].label = "A".into();
        assert!(validate(&c).is_err());
        c.tasks[1].label = "B".into();
        c.tasks[0].files.push(source("MAIN.cpp", "file-two", ""));
        assert!(validate(&c).is_err());
        c.tasks[0].files.pop();
        c.tasks[0].files[0].text = "x".repeat(product::MAX_DOCUMENT + 1);
        assert!(validate(&c).is_err());
    }
    #[test]
    fn metadata_conflicts_and_implicit_source_deletions_do_not_change_disk() {
        let (root, m, a) = env();
        let mut c = fixture();
        start(&mut c);
        let opened = m.create(root.to_str().unwrap(), c, &a).unwrap();
        let mut deleted = opened.contest.clone();
        deleted.tasks[0].files.clear();
        deleted.tasks[0].active_file = None;
        deleted.active_task = None;
        assert!(m.save(&opened.root, deleted, &a).is_err());
        let meta = Path::new(&opened.root).join(MANIFEST);
        let before = fs::read(&meta).unwrap();
        let mut altered = before.clone();
        altered.push(b' ');
        fs::write(&meta, &altered).unwrap();
        assert!(m.save(&opened.root, opened.contest, &a).is_err());
        assert_eq!(fs::read(meta).unwrap(), altered);
    }
}
