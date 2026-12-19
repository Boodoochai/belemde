//! Local language servers. All children enter a kill-on-close Job before resuming.
use crate::{
    product::{display_path, safe_id, FileAccess, FileData},
    runner::{self, Tool},
    storage,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use crate::runner::containment as process;
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
type Sink = Arc<dyn Fn(Value) + Send + Sync>;

pub fn file_uri(path: &Path) -> Result<String, String> {
    url::Url::from_file_path(path)
        .map(|u| u.to_string())
        .map_err(|_| "Неверный путь документа".into())
}
fn uri_path(uri: &str) -> Result<PathBuf, String> {
    url::Url::parse(uri)
        .map_err(|e| e.to_string())?
        .to_file_path()
        .map_err(|_| "Ожидается локальный file URI".into())
}

/// Content-Length counts UTF-8 bytes. Headers and payloads are independently bounded.
pub fn read_message(reader: &mut impl BufRead) -> Result<Option<String>, String> {
    let mut length = None;
    let mut total = 0;
    loop {
        let mut bytes = Vec::new();
        let n = (&mut *reader)
            .take(8193)
            .read_until(b'\n', &mut bytes)
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return if total == 0 {
                Ok(None)
            } else {
                Err("Truncated LSP header".into())
            };
        }
        total += n;
        if total > 8192 {
            return Err("LSP header limit".into());
        }
        if bytes == b"\r\n" || bytes == b"\n" {
            break;
        }
        let text = std::str::from_utf8(&bytes).map_err(|e| e.to_string())?;
        if let Some((name, value)) = text.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                if length.is_some() {
                    return Err("Duplicate Content-Length".into());
                }
                length = Some(
                    value
                        .trim()
                        .parse::<usize>()
                        .map_err(|_| "Invalid Content-Length")?,
                );
            }
        }
    }
    let length = length
        .filter(|n| *n > 0 && *n <= MAX_MESSAGE)
        .ok_or("LSP message limit or missing length")?;
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if !value.is_object() || value["jsonrpc"] != "2.0" {
        return Err("Invalid JSON-RPC message".into());
    }
    Ok(Some(text))
}

struct Server {
    id: String,
    language: String,
    tool: Tool,
    signature: String,
    root: PathBuf,
    job: Mutex<process::Job>,
    sender: SyncSender<String>,
    alive: AtomicBool,
    initialized: AtomicBool,
    activity: Mutex<Instant>,
    documents: Mutex<HashSet<String>>,
    open: Mutex<HashSet<String>>,
    definitions: Mutex<HashSet<PathBuf>>,
    requests: Mutex<HashMap<String, String>>,
    commands: Mutex<serde_json::Map<String, Value>>,
    stderr: Mutex<Vec<u8>>,
    sink: Sink,
    pid: u32,
}
impl Server {
    fn emit(&self, event: &str, extra: Value) {
        (self.sink)(json!({"event":event,"server":self.id,"language":self.language,"data":extra}));
    }
    fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Ok(job) = self.job.lock() {
            job.kill();
        }
    }
    fn send(&self, value: Value) -> Result<(), String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("Языковой сервер остановлен".into());
        }
        let text = value.to_string();
        if text.len() > MAX_MESSAGE {
            return Err("Сообщение анализа превышает 16 МиБ".into());
        }
        *self.activity.lock().map_err(|_| "Activity lock")? = Instant::now();
        self.sender.try_send(text).map_err(|_| {
            self.stop();
            "Очередь языкового сервера недоступна".into()
        })
    }
    fn configuration(&self, section: &str) -> Value {
        let analysis = json!({"diagnosticMode":"openFilesOnly","typeCheckingMode":"basic","autoImportCompletions":true,"useLibraryCodeForTypes":true,"logLevel":"Error","reportMissingTypeStubs":"none","reportUnusedImport":"none","reportUnusedVariable":"none"});
        match section {
            "python" => json!({"pythonPath":self.tool.executable}),
            "pyright" => json!({"analysis":analysis}),
            "pyright.analysis" | "python.analysis" => analysis,
            _ => Value::Null,
        }
    }
    fn receive(&self, text: String) -> Result<(), String> {
        let value: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if !value["id"].is_null() && value["method"].is_string() {
            let method = value["method"].as_str().unwrap();
            let result = match method {
                "workspace/configuration" => Value::Array(
                    value["params"]["items"]
                        .as_array()
                        .ok_or("Invalid configuration request")?
                        .iter()
                        .map(|v| self.configuration(v["section"].as_str().unwrap_or("")))
                        .collect(),
                ),
                "workspace/workspaceFolders" => json!([]),
                "workspace/applyEdit" => {
                    json!({"applied":false,"failureReason":"Изменения сервера без команды пользователя запрещены"})
                }
                "window/workDoneProgress/create"
                | "client/registerCapability"
                | "client/unregisterCapability"
                | "window/showMessageRequest" => Value::Null,
                _ => {
                    self.send(json!({"jsonrpc":"2.0","id":value["id"],"error":{"code":-32601,"message":"Unsupported server request"}}))?;
                    return Ok(());
                }
            };
            self.send(json!({"jsonrpc":"2.0","id":value["id"],"result":result}))?;
            return Ok(());
        }
        if !value["id"].is_null() {
            let method = self
                .requests
                .lock()
                .map_err(|_| "Request lock")?
                .remove(&value["id"].to_string());
            if method.as_deref().is_some_and(|m| {
                matches!(
                    m,
                    "textDocument/definition"
                        | "textDocument/declaration"
                        | "textDocument/typeDefinition"
                        | "textDocument/implementation"
                )
            }) {
                fn collect(value: &Value, paths: &mut HashSet<PathBuf>) {
                    match value {
                        Value::Object(o) => {
                            for (k, v) in o {
                                if matches!(k.as_str(), "uri" | "targetUri") {
                                    if let Some(s) = v.as_str() {
                                        if let Ok(p) = uri_path(s) {
                                            if let Ok(p) = p.canonicalize() {
                                                paths.insert(display_path(&p));
                                            }
                                        }
                                    }
                                } else {
                                    collect(v, paths);
                                }
                            }
                        }
                        Value::Array(a) => {
                            for v in a {
                                collect(v, paths)
                            }
                        }
                        _ => {}
                    }
                }
                collect(
                    &value["result"],
                    &mut *self.definitions.lock().map_err(|_| "Definition lock")?,
                );
            }
        }
        self.emit("message", Value::String(text));
        Ok(())
    }
}

pub struct Manager {
    tools: PathBuf,
    data: PathBuf,
    servers: Mutex<HashMap<String, Arc<Server>>>,
}
impl Manager {
    pub fn new(tools: PathBuf, data: PathBuf) -> Self {
        Self {
            tools,
            data,
            servers: Mutex::new(HashMap::new()),
        }
    }
    pub fn available(&self) -> bool {
        self.tools.join("clangd_23.1.0/bin/clangd.exe").is_file()
            && self.tools.join("node/node.exe").is_file()
            && self.tools.join("pyright/langserver.index.js").is_file()
    }
    fn get(&self, id: &str) -> Result<Arc<Server>, String> {
        self.servers
            .lock()
            .map_err(|_| "Server lock")?
            .values()
            .find(|s| s.id == id)
            .cloned()
            .ok_or("Языковой сервер уже закрыт".into())
    }
    pub fn start(&self, language: &str, tool: Tool, sink: Sink) -> Result<Value, String> {
        if !matches!(language, "cpp" | "python") {
            return Err("Язык не поддерживается".into());
        }
        let executable = Path::new(&tool.executable);
        if !executable.is_absolute()
            || !executable.is_file()
            || tool.arguments.len() > 128
            || tool
                .arguments
                .iter()
                .any(|s| s.contains('\0') || s.len() > 8192)
        {
            return Err("Укажите полный путь к компилятору или Python в настройках".into());
        }
        if !self.available() {
            return Err("Пакет языковых инструментов не найден рядом с IDE".into());
        }
        let signature = runner::hash(&serde_json::to_vec(&tool).map_err(|e| e.to_string())?);
        let mut servers = self.servers.lock().map_err(|_| "Server lock")?;
        if let Some(s) = servers.get(language) {
            if s.signature == signature && s.alive.load(Ordering::SeqCst) {
                return Ok(
                    json!({"server":s.id,"language":language,"rootUri":file_uri(&s.root)?,"pid":s.pid}),
                );
            }
            s.stop();
        }
        let id = format!(
            "ls-{language}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let root = self.data.join("lsp").join(&id);
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        storage::atomic_write(&root.join(".sportide-lsp"), b"sportide/private-lsp/v1")?;
        let (exe, args) = if language == "cpp" {
            (
                self.tools.join("clangd_23.1.0/bin/clangd.exe"),
                vec![
                    "--background-index=false".into(),
                    "--completion-parse=always".into(),
                    "--header-insertion-decorators=false".into(),
                    "--clang-tidy=false".into(),
                    "--enable-config=false".into(),
                    "--pch-storage=disk".into(),
                    "--limit-results=80".into(),
                    "--fallback-style=WebKit".into(),
                    "-j=2".into(),
                    "--log=error".into(),
                    format!("--compile-commands-dir={}", root.to_string_lossy()),
                    format!("--query-driver={}", tool.executable),
                ],
            )
        } else {
            (
                self.tools.join("node/node.exe"),
                vec![
                    display_path(&self.tools.join("pyright/langserver.index.js"))
                        .to_string_lossy()
                        .into_owned(),
                    "--stdio".into(),
                ],
            )
        };
        let runtime = if language == "cpp" {
            Path::new(&tool.executable).parent()
        } else {
            exe.parent()
        };
        let job = process::Job::new()?;
        let mut child = job.spawn(
            exe.to_str().ok_or("Tool path UTF-8")?,
            &args,
            &root,
            runtime,
        )?;
        let pid = child.id();
        let mut stdin = child.stdin.take().ok_or("LSP stdin")?;
        let stdout = child.stdout.take().ok_or("LSP stdout")?;
        let mut stderr = child.stderr.take().ok_or("LSP stderr")?;
        let (sender, receiver) = mpsc::sync_channel::<String>(128);
        let server = Arc::new(Server {
            id: id.clone(),
            language: language.into(),
            tool,
            signature,
            root: root.clone(),
            job: Mutex::new(job),
            sender,
            alive: AtomicBool::new(true),
            initialized: AtomicBool::new(false),
            activity: Mutex::new(Instant::now()),
            documents: Mutex::new(HashSet::new()),
            open: Mutex::new(HashSet::new()),
            definitions: Mutex::new(HashSet::new()),
            requests: Mutex::new(HashMap::new()),
            commands: Mutex::new(serde_json::Map::new()),
            stderr: Mutex::new(Vec::new()),
            sink,
            pid,
        });
        let s = server.clone();
        thread::spawn(move || {
            while s.alive.load(Ordering::SeqCst) {
                match receiver.recv_timeout(Duration::from_millis(100)) {
                    Ok(text) => {
                        if write!(stdin, "Content-Length: {}\r\n\r\n{}", text.len(), text)
                            .and_then(|_| stdin.flush())
                            .is_err()
                        {
                            s.stop();
                            break;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(_) => break,
                }
            }
        });
        let s = server.clone();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                match read_message(&mut reader) {
                    Ok(Some(text)) => {
                        if s.receive(text).is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        s.emit("error", json!(e));
                        break;
                    }
                }
            }
            s.stop();
        });
        let s = server.clone();
        thread::spawn(move || {
            let mut bytes = [0; 4096];
            while let Ok(n) = stderr.read(&mut bytes) {
                if n == 0 {
                    break;
                }
                if let Ok(mut log) = s.stderr.lock() {
                    log.extend_from_slice(&bytes[..n]);
                    let excess = log.len().saturating_sub(65536);
                    if excess > 0 {
                        log.drain(..excess);
                    }
                }
            }
        });
        let s = server.clone();
        thread::spawn(move || {
            while s.alive.load(Ordering::SeqCst) {
                if child.try_wait().ok().flatten().is_some() {
                    break;
                }
                let idle = s
                    .activity
                    .lock()
                    .map(|t| t.elapsed() > Duration::from_secs(180))
                    .unwrap_or(false);
                let empty = s.open.lock().map(|d| d.is_empty()).unwrap_or(false);
                if idle && empty {
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
            s.stop();
            let _ = child.wait();
            let deadline = Instant::now() + Duration::from_secs(2);
            let empty = loop {
                let empty = s.job.lock().map(|job| job.empty()).unwrap_or(false);
                if empty || Instant::now() >= deadline {
                    break empty;
                }
                thread::sleep(Duration::from_millis(10));
            };
            s.emit("closed",json!({"pid":s.pid,"cleanup_verified":empty,"stderr":String::from_utf8_lossy(&s.stderr.lock().unwrap_or_else(|e|e.into_inner()))}));
            // Remove only our marked, canonical direct child of this private LSP root.
            if empty {
                if let (Ok(target), Some(parent)) = (s.root.canonicalize(), s.root.parent()) {
                    if let Ok(parent) = parent.canonicalize() {
                        if target.parent() == Some(parent.as_path())
                            && fs::read(target.join(".sportide-lsp")).ok().as_deref()
                                == Some(b"sportide/private-lsp/v1")
                        {
                            let _ = fs::remove_dir_all(target);
                        }
                    }
                }
            }
        });
        servers.insert(language.into(), server);
        Ok(json!({"server":id,"language":language,"rootUri":file_uri(&root)?,"pid":pid}))
    }
    pub fn document(
        &self,
        id: &str,
        document_id: &str,
        path: Option<&Path>,
        folder: Option<&Path>,
    ) -> Result<String, String> {
        if !safe_id(document_id) {
            return Err("Неверный идентификатор документа".into());
        }
        let s = self.get(id)?;
        let path = path.map(Path::to_owned).unwrap_or_else(|| {
            s.root.join(format!(
                "{document_id}.{}",
                if s.language == "cpp" { "cpp" } else { "py" }
            ))
        });
        let uri = file_uri(&path)?;
        s.documents
            .lock()
            .map_err(|_| "Document lock")?
            .insert(uri.clone());
        if s.language == "cpp" {
            let directory = path
                .parent()
                .filter(|p| p.is_dir())
                .or(folder)
                .unwrap_or(&s.root);
            let mut args = vec![s.tool.executable.clone()];
            args.extend(s.tool.arguments.iter().cloned());
            if let Some(folder) = folder {
                args.extend(["-iquote".into(), folder.to_string_lossy().into_owned()]);
            }
            args.extend([
                "-x".into(),
                "c++".into(),
                path.to_string_lossy().into_owned(),
            ]);
            let command = json!({"workingDirectory":directory,"compilationCommand":args});
            let mut commands = s.commands.lock().map_err(|_| "Compile command lock")?;
            if commands.get(&path.to_string_lossy().into_owned()) == Some(&command) {
                return Ok(uri);
            }
            commands.insert(path.to_string_lossy().into_owned(), command.clone());
            let database:Vec<Value>=commands.iter().map(|(file,c)|json!({"directory":c["workingDirectory"],"file":file,"arguments":c["compilationCommand"]})).collect();
            storage::atomic_write(
                &s.root.join("compile_commands.json"),
                &serde_json::to_vec(&database).map_err(|e| e.to_string())?,
            )?;
            if s.initialized.load(Ordering::SeqCst) {
                s.send(json!({"jsonrpc":"2.0","method":"workspace/didChangeConfiguration","params":{"settings":{"compilationDatabaseChanges":{path.to_string_lossy().into_owned():command}}}}))?;
            }
        }
        Ok(uri)
    }
    pub fn send(&self, id: &str, text: &str) -> Result<(), String> {
        if text.len() > MAX_MESSAGE {
            return Err("LSP message limit".into());
        }
        let s = self.get(id)?;
        let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        if !value.is_object() || value["jsonrpc"] != "2.0" {
            return Err("Invalid JSON-RPC".into());
        }
        if let Some(method) = value["method"].as_str() {
            if method == "initialized" {
                s.initialized.store(true, Ordering::SeqCst);
            }
            if method == "$/cancelRequest" {
                s.requests
                    .lock()
                    .map_err(|_| "Request lock")?
                    .remove(&value["params"]["id"].to_string());
            }
            if !matches!(
                method,
                "initialize"
                    | "initialized"
                    | "shutdown"
                    | "exit"
                    | "$/cancelRequest"
                    | "textDocument/didOpen"
                    | "textDocument/didChange"
                    | "textDocument/didClose"
                    | "textDocument/didSave"
                    | "textDocument/completion"
                    | "completionItem/resolve"
                    | "textDocument/hover"
                    | "textDocument/signatureHelp"
                    | "textDocument/documentSymbol"
                    | "textDocument/references"
                    | "textDocument/rename"
                    | "textDocument/definition"
                    | "textDocument/declaration"
                    | "textDocument/typeDefinition"
                    | "textDocument/implementation"
                    | "textDocument/formatting"
                    | "textDocument/rangeFormatting"
            ) {
                return Err("Unsupported LSP method".into());
            }
            if method.starts_with("textDocument/") {
                let uri = value["params"]["textDocument"]["uri"]
                    .as_str()
                    .ok_or("Missing URI")?;
                if !s
                    .documents
                    .lock()
                    .map_err(|_| "Document lock")?
                    .contains(uri)
                {
                    return Err("Документ не зарегистрирован в IDE".into());
                }
                if method == "textDocument/didOpen" {
                    s.open.lock().map_err(|_| "Open lock")?.insert(uri.into());
                }
                if method == "textDocument/didClose" {
                    s.open.lock().map_err(|_| "Open lock")?.remove(uri);
                }
            }
            if !value["id"].is_null() {
                let mut requests = s.requests.lock().map_err(|_| "Request lock")?;
                if requests.len() >= 256 {
                    return Err("Слишком много запросов анализа".into());
                }
                requests.insert(value["id"].to_string(), method.into());
            }
        }
        s.send(value)
    }
    pub fn stop(&self, id: &str) -> Result<(), String> {
        let mut servers = self.servers.lock().map_err(|_| "Server lock")?;
        if let Some(key) = servers
            .iter()
            .find(|(_, s)| s.id == id)
            .map(|(k, _)| k.clone())
        {
            if let Some(s) = servers.remove(&key) {
                s.stop();
            }
        }
        Ok(())
    }
    pub fn shutdown(&self) {
        if let Ok(mut servers) = self.servers.lock() {
            for (_, s) in servers.drain() {
                s.stop();
            }
        }
    }
    pub fn format_python(&self, python: &str, source: &str) -> Result<Value, String> {
        if source.len() > 1048576
            || !Path::new(python).is_absolute()
            || !Path::new(python).is_file()
        {
            return Err("Выберите Python; исходник должен быть не больше 1 МиБ".into());
        }
        let helper = self.tools.join("python-format/format.py");
        if !helper.is_file() {
            return Err("Форматтер Python не найден в поставке".into());
        }
        let result = runner::process(
            python,
            &[
                "-I".into(),
                "-B".into(),
                helper.to_string_lossy().into_owned(),
            ],
            &self.data,
            source.as_bytes(),
            5000,
            8 * 1024 * 1024,
            &AtomicBool::new(false),
            &|_| {},
        )?;
        if !result.cleaned || result.reason.is_some() || result.exit != Some(0) {
            let detail = String::from_utf8_lossy(&result.err)
                .chars()
                .take(2048)
                .collect::<String>();
            return Err(if detail.is_empty() {
                "Форматирование не завершилось; исходник сохранён без изменений".into()
            } else {
                detail
            });
        }
        serde_json::from_slice(&result.out).map_err(|e| e.to_string())
    }
    pub fn definition(&self, id: &str, uri: &str, access: &FileAccess) -> Result<FileData, String> {
        let s = self.get(id)?;
        let path = display_path(&uri_path(uri)?.canonicalize().map_err(|e| e.to_string())?);
        if !s
            .definitions
            .lock()
            .map_err(|_| "Definition lock")?
            .contains(&path)
        {
            return Err("Нет перехода к этому файлу от языкового сервера".into());
        }
        // Only source files in the explicitly opened scope are editable/openable here.
        access.read(path.to_str().ok_or("Invalid source path")?)
    }
}
impl Drop for Manager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Headless adapter for independent tests of exactly the same service as Tauri IPC.
pub fn cli() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    let value = |key: &str| {
        args.iter()
            .position(|v| v == key)
            .and_then(|i| args.get(i + 1))
            .map(PathBuf::from)
            .ok_or(format!("Missing {key}"))
    };
    let tools = value("--lsp-tools")?;
    let data = value("--data-dir")?;
    if !tools.is_absolute() || !data.is_absolute() {
        return Err("Absolute service paths required".into());
    }
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let output = Arc::new(Mutex::new(std::io::stdout()));
    let out = output.clone();
    let sink: Sink = Arc::new(move |v| {
        if let Ok(mut out) = out.lock() {
            let _ = writeln!(out, "{v}");
            let _ = out.flush();
        }
    });
    let contests = crate::contest::Manager::new(data.clone());
    let imports = crate::companion::Manager::new(data.clone(), sink.clone());
    let run_gate = Arc::new(Mutex::new(None));
    let experiments = crate::workbench::Manager::new(data.clone(), run_gate.clone(), sink.clone());
    let debugging = Arc::new(crate::debugger::Manager::new(data.clone(),tools.clone(),run_gate.clone(),sink.clone()));
    let mut debug_calls=Vec::new();
    let history=crate::history::History::new(&data);
    let manager = Manager::new(tools, data);
    let access = FileAccess::default();
    for line in std::io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.len() > MAX_MESSAGE {
            return Err("Host message limit".into());
        }
        let request: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        if request["method"]=="debugger" {
            let debug=debugging.clone();let out=output.clone();
            debug_calls.push(std::thread::spawn(move||{
                let result=(||->Result<Value,String>{debug.command(request["action"].as_str().unwrap_or("status"),request.get("spec").map(|v|serde_json::from_value(v.clone()).map_err(|e|e.to_string())).transpose()?,request["runId"].as_str(),request.get("args").cloned().unwrap_or(json!({})))})();
                let response=match result{Ok(v)=>json!({"id":request["id"],"result":v}),Err(e)=>json!({"id":request["id"],"error":e})};
                if let Ok(mut out)=out.lock(){let _=writeln!(out,"{response}");let _=out.flush();}
            }));
            continue;
        }
        let result = (|| -> Result<Value, String> {
            let server = request["server"].as_str().unwrap_or("");
            match request["method"].as_str().unwrap_or("") {
                "history" => history.command(request["action"].as_str().unwrap_or("list"),request["key"].as_str().unwrap_or(""),request["text"].as_str(),request["reason"].as_str(),request["revision"].as_str()),
                "debugger" => debugging.command(request["action"].as_str().unwrap_or("status"),request.get("spec").map(|v|serde_json::from_value(v.clone()).map_err(|e|e.to_string())).transpose()?,request["runId"].as_str(),request.get("args").cloned().unwrap_or(json!({}))),
                "workbench" => experiments.command(
                    request["action"].as_str().unwrap_or("status"),
                    request
                        .get("spec")
                        .map(|s| serde_json::from_value(s.clone()).map_err(|e| e.to_string()))
                        .transpose()?,
                    request["runId"].as_str(),
                    request["text"].as_str().map(str::to_string),
                ),
                "start" => manager.start(
                    request["language"].as_str().unwrap_or(""),
                    serde_json::from_value(request["tool"].clone()).map_err(|e| e.to_string())?,
                    sink.clone(),
                ),
                "document" => {
                    let path = request["path"].as_str().map(PathBuf::from);
                    if let Some(p) = &path {
                        access.grant(p)?;
                    }
                    let folder = request["folder"].as_str().map(PathBuf::from);
                    if let Some(p) = &folder {
                        access.grant_folder(p)?;
                    }
                    Ok(json!(manager.document(
                        server,
                        request["documentId"].as_str().unwrap_or(""),
                        path.as_deref(),
                        folder.as_deref()
                    )?))
                }
                "send" => {
                    manager.send(
                        server,
                        request["message"].as_str().ok_or("Missing message")?,
                    )?;
                    Ok(Value::Null)
                }
                "stop" => {
                    manager.stop(server)?;
                    Ok(Value::Null)
                }
                "shutdown" => {
                    debugging.shutdown();
                    manager.shutdown();
                    Ok(Value::Null)
                }
                "available" => Ok(json!(manager.available())),
                "contest" => {
                    let root = request["root"].as_str().unwrap_or("");
                    match request["action"].as_str().unwrap_or("") {
                        "catalog" => {
                            serde_json::to_value(contests.catalog()?).map_err(|e| e.to_string())
                        }
                        "create" => {
                            let parent = request["parent"].as_str().ok_or("Missing parent")?;
                            if Path::new(parent).exists() {
                                access.grant_folder(Path::new(parent))?;
                            }
                            serde_json::to_value(
                                contests.create(
                                    parent,
                                    serde_json::from_value(request["contest"].clone())
                                        .map_err(|e| e.to_string())?,
                                    &access,
                                )?,
                            )
                            .map_err(|e| e.to_string())
                        }
                        "open" => {
                            access.grant_folder(Path::new(root))?;
                            serde_json::to_value(contests.open(root, &access)?)
                                .map_err(|e| e.to_string())
                        }
                        "save" => serde_json::to_value(
                            contests.save(
                                root,
                                serde_json::from_value(request["contest"].clone())
                                    .map_err(|e| e.to_string())?,
                                &access,
                            )?,
                        )
                        .map_err(|e| e.to_string()),
                        action @ ("file-conflicts" | "resolve-files") => {
                            let draft = serde_json::from_value(request["contest"].clone()).map_err(|e| e.to_string())?;
                            if action == "file-conflicts" {
                                serde_json::to_value(contests.file_conflicts(root, draft, &access)?)
                            } else {
                                let resolutions = serde_json::from_value(request["resolutions"].clone())
                                    .map_err(|e| e.to_string())?;
                                serde_json::to_value(contests.resolve_files(root, draft, resolutions, &access)?)
                            }.map_err(|e| e.to_string())
                        }
                        "backup" => {
                            contests.backup(
                                root,
                                &serde_json::from_value(request["contest"].clone())
                                    .map_err(|e| e.to_string())?,
                            )?;
                            Ok(Value::Null)
                        }
                        "recovery" => serde_json::to_value(contests.recovery(root)?)
                            .map_err(|e| e.to_string()),
                        "release" => {
                            contests.release(root)?;
                            Ok(Value::Null)
                        }
                        "draft" => {
                            contests.draft()?;
                            Ok(Value::Null)
                        }
                        _ => Err("Unknown contest action".into()),
                    }
                }
                "profile_write" => {
                    crate::product::write_session(&manager.data, &request["session"])?;
                    Ok(Value::Null)
                }
                "profile_read" => {
                    let (session, warning) = crate::product::read_session(&manager.data, &access);
                    Ok(json!({"session":session,"warning":warning}))
                }
                "checkpoint_draft" => {
                    crate::product::checkpoint_draft(&manager.data, &request["session"])?;
                    Ok(Value::Null)
                }
                "previous_draft" => {
                    Ok(crate::product::previous_draft(&manager.data, &access)?
                        .unwrap_or(Value::Null))
                }
                "codeforces_statement" => {
                    let url = request["url"].as_str().ok_or("Missing URL")?;
                    serde_json::to_value(crate::codeforces::statement(&manager.data, url)?).map_err(|e| e.to_string())
                }
                "codeforces_submissions" => {
                    let contest = request["contest"].as_str().ok_or("Missing contest")?;
                    let handle = request["handle"].as_str().ok_or("Missing handle")?;
                    let page = u32::try_from(request["page"].as_u64().unwrap_or(1)).map_err(|_| "Некорректная страница")?;
                    serde_json::to_value(crate::codeforces::submissions(contest, handle, page)?).map_err(|e| e.to_string())
                }
                "codeforces_monitor" => crate::codeforces::contest_monitor(
                    serde_json::from_value(request["request"].clone()).map_err(|_| "Некорректный запрос монитора")?,
                ),
                "codeforces_link" => imports.codeforces(
                    request["action"].as_str().unwrap_or("status"), request["request"].clone(),
                ),
                "companion" => imports.command(
                    request["action"].as_str().unwrap_or("status"),
                    request["port"]
                        .as_u64()
                        .map(|p| u16::try_from(p).map_err(|_| "Invalid port"))
                        .transpose()?,
                    serde_json::from_value(request["ids"].clone()).unwrap_or_default(),
                ),
                "check" => crate::product::check_output(
                    &request["row"],
                    request["expected"].as_str(),
                    &serde_json::from_value(request["checker"].clone())
                        .map_err(|e| e.to_string())?,
                ),
                "batch" => {
                    let cancel = Arc::new(AtomicBool::new(false));
                    {
                        let mut gate = run_gate.lock().map_err(|_| "Run gate")?;
                        if gate.is_some() {
                            return Err("Уже выполняется другая программа".into());
                        }
                        *gate = Some(cancel.clone());
                    }
                    let result = (|| -> Result<Value, String> {
                        let batch = serde_json::from_value(request["batch"].clone())
                            .map_err(|e| e.to_string())?;
                        let rows = crate::product::execute_batch(
                            batch,
                            &manager.data,
                            &cancel,
                            &|_, _| {},
                            &|_, _| {},
                        )?;
                        Ok(Value::Array(
                            rows.iter().map(crate::product::desktop_result).collect(),
                        ))
                    })();
                    *run_gate.lock().map_err(|_| "Run gate")? = None;
                    result
                }
                "format" => manager.format_python(
                    request["python"].as_str().unwrap_or(""),
                    request["source"].as_str().unwrap_or(""),
                ),
                "definition" => Ok(serde_json::to_value(manager.definition(
                    server,
                    request["uri"].as_str().unwrap_or(""),
                    &access,
                )?)
                .map_err(|e| e.to_string())?),
                _ => Err("Unknown host command".into()),
            }
        })();
        let response = match result {
            Ok(v) => json!({"id":request["id"],"result":v}),
            Err(e) => json!({"id":request["id"],"error":e}),
        };
        let mut out = output.lock().map_err(|_| "Output lock")?;
        writeln!(out, "{response}").map_err(|e| e.to_string())?;
        out.flush().map_err(|e| e.to_string())?;
    }
    debugging.shutdown();
    for call in debug_calls {let _=call.join();}
    manager.shutdown();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn formatting_rejects_missing_or_relative_tools_and_oversized_source_before_spawn() {
        let manager = Manager::new(
            PathBuf::from("unused-resources"),
            PathBuf::from("unused-data"),
        );
        assert!(manager.format_python("python.exe", "x=1").is_err());
        assert!(manager.format_python("", "x=1").is_err());
        let executable = std::env::current_exe().unwrap();
        assert!(manager
            .format_python(executable.to_str().unwrap(), &"x".repeat(1048577))
            .is_err());
    }
    #[test]
    fn framing_handles_utf8_and_multiple_messages() {
        let text = json!({"jsonrpc":"2.0","method":"пример","params":"😀\r\n"}).to_string();
        let frames = format!(
            "Content-Length: {}\r\n\r\n{}Content-Length: {}\r\n\r\n{}",
            text.len(),
            text,
            text.len(),
            text
        );
        let mut reader = std::io::Cursor::new(frames);
        assert_eq!(read_message(&mut reader).unwrap(), Some(text.clone()));
        assert_eq!(read_message(&mut reader).unwrap(), Some(text));
        assert!(read_message(&mut reader).unwrap().is_none());
    }
    #[test]
    fn framing_rejects_oversized_duplicate_truncated_and_invalid_payloads() {
        for bytes in [
            "Content-Length: 999999999\r\n\r\n",
            "Content-Length: 1\r\nContent-Length: 1\r\n\r\nx",
            "Content-Length: 30\r\n\r\n{}",
            "Content-Length: 2\r\n\r\n[]",
        ] {
            assert!(read_message(&mut std::io::Cursor::new(bytes)).is_err());
        }
    }
    #[test]
    fn file_uris_roundtrip_unicode_spaces_percent_and_hash() {
        let path = Path::new(if cfg!(windows) {
            "C:\\Папка с пробелами\\файл #%😀.cpp"
        } else {
            "/Папка с пробелами/файл #%😀.cpp"
        });
        assert_eq!(uri_path(&file_uri(path).unwrap()).unwrap(), path);
        assert!(uri_path("https://example.org/a").is_err());
    }
}
