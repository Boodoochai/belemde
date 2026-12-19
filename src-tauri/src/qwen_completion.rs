//! Optional CPU-only fill-in-the-middle completion. The child lives in a Windows job.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU32, Ordering}, Mutex, TryLockError},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::Networking::WinHttp::*;

use crate::runner::containment::{Child, Job};
mod pack;
mod infill;
pub use pack::Progress;
use pack::Asset;

const MAX_PREFIX: usize = 1200;
const MAX_SUFFIX: usize = 400;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: &'static str,
    label: &'static str,
    description: &'static str,
    bytes: u64,
    left: usize,
    right: usize,
    long_left: Option<usize>,
    recommended: bool,
    pub installed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionRequest {
    model: String,
    request_id: u32,
    prefix: String,
    suffix: String,
    parallel: bool,
    alternate: bool,
}

pub struct Manager {
    models_dir: PathBuf,
    sidecar: PathBuf,
    server: Mutex<Option<Server>>,
    installation: Mutex<()>,
    cancelled_through: AtomicU32,
}

impl Manager {
    pub fn new(data: &Path, executable_dir: &Path) -> Self {
        Self {
            models_dir: data.join("qwen"),
            sidecar: executable_dir.join("ai-completion"),
            server: Mutex::new(None),
            installation: Mutex::new(()),
            cancelled_through: AtomicU32::new(0),
        }
    }

    pub fn models(&self) -> Vec<ModelInfo> {
        pack::assets().iter().map(|asset| ModelInfo {
            id: asset.id,
            label: asset.label,
            description: asset.description,
            bytes: asset.bytes,
            left: asset.left,
            right: asset.right,
            long_left: asset.long_left,
            recommended: asset.recommended,
            installed: self.pack_path(asset).is_some(),
        }).collect()
    }

    fn asset(model: &str) -> Result<&'static Asset<'static>, String> {
        pack::assets().iter().find(|asset| asset.id == model)
            .ok_or_else(|| "Неизвестная модель автодополнения".into())
    }

    fn pack_path(&self, asset: &Asset) -> Option<PathBuf> {
        [self.models_dir.join(asset.directory), self.sidecar.clone()]
            .into_iter()
            .find(|dir| pack::ready(dir, asset))
    }

    pub fn install(&self, model: &str, archive: Option<&Path>, report: impl Fn(Progress)) -> Result<(), String> {
        let asset = Self::asset(model)?;
        let _lock = self
            .installation
            .try_lock()
            .map_err(|_| "Модель уже устанавливается")?;
        if self.pack_path(asset).is_some() {
            return Ok(());
        }
        pack::install(&self.models_dir.join(asset.directory), archive, asset, &report)
    }

    pub fn warm(&self, model: &str, parallel: bool) -> Result<(), String> {
        let asset = Self::asset(model)?;
        let mut slot = match self.server.try_lock() {
            Ok(slot) => slot,
            Err(TryLockError::WouldBlock) => return Ok(()),
            Err(err) => return Err(err.to_string()),
        };
        self.ensure_server(&mut slot, asset, parallel).map(|_| ())
    }

    pub fn stop(&self) -> Result<(), String> {
        self.server.lock().map_err(|err| err.to_string())?.take();
        Ok(())
    }

    fn ensure_server<'a>(
        &self, slot: &'a mut Option<Server>, asset: &'static Asset<'static>, parallel: bool,
    ) -> Result<&'a mut Server, String> {
        if let Some(server) = slot {
            if server.model != asset.id || server.parallel != parallel || server.child.try_wait()?.is_some() {
                *slot = None;
            }
        }
        if slot.is_none() {
            let path = self
                .pack_path(asset)
                .ok_or("Пакет локальных подсказок не найден")?;
            *slot = Some(Server::start(&path, asset, parallel)?);
        }
        slot.as_mut()
            .ok_or_else(|| "Не удалось запустить модель".into())
    }

    pub fn cancel(&self, request_id: u32) {
        self.cancelled_through.fetch_max(request_id, Ordering::Relaxed);
    }

    pub fn suggest(&self, request: SuggestionRequest, stream: bool, progress: impl FnMut(&str)) -> Result<Option<String>, String> {
        let asset = Self::asset(&request.model)?;
        let cancelled = || self.cancelled_through.load(Ordering::Relaxed) >= request.request_id;
        if request.prefix.len() > MAX_PREFIX || request.suffix.len() > MAX_SUFFIX
            || (request.alternate && !request.parallel) || cancelled()
        {
            return Ok(None);
        }
        let (port, key) = {
            let mut slot = self.server.lock().map_err(|err| err.to_string())?;
            if cancelled() {
                return Ok(None);
            }
            let server = self.ensure_server(&mut slot, asset, request.parallel)?;
            (server.port, server.key.clone())
        };
        let body = infill_body(&request.prefix, &request.suffix, request.alternate, stream);
        let result = infill::request(port, &key, &body.to_string(), cancelled, progress)?;
        Ok(result.as_ref().and_then(continuation))
    }
}

fn infill_body(prefix: &str, suffix: &str, alternate: bool, stream: bool) -> Value {
    json!({
        "input_prefix": prefix, "input_suffix": suffix, "n_predict": 32,
        "stream": stream, "cache_prompt": true, "temperature": 0,
        "stop": ["\n", "\r"], "id_slot": u8::from(alternate),
    })
}

fn continuation(result: &Value) -> Option<String> {
    if result["stopped_limit"] == true
        || result["stop_type"] == "limit"
        || result["truncated"] == true
    {
        return None;
    }
    let text = result["content"].as_str()?.trim_end_matches([' ', '\t']);
    if text.trim().is_empty()
        || text.chars().any(|ch| {
            (ch.is_control() && ch != '\t')
                || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        || text.contains("```")
    {
        return None;
    }
    Some(text.to_owned())
}

struct Server {
    _job: Job,
    child: Child,
    port: u16,
    key: String,
    model: &'static str,
    parallel: bool,
}

impl Server {
    fn start(pack: &Path, asset: &'static Asset<'static>, parallel: bool) -> Result<Self, String> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let mut secret = [0_u8; 24];
        getrandom::fill(&mut secret).map_err(|e| e.to_string())?;
        let key: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
        let threads = thread::available_parallelism().map_or(2, |n| n.get().min(4));
        let args = [
            "--model",
            asset.model,
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--api-key",
            &key,
            "--ctx-size",
            if parallel { "2048" } else { "1024" },
            "--parallel",
            if parallel { "2" } else { "1" },
            "--cache-ram",
            "0",
            "--n-gpu-layers",
            "0",
            "--threads",
            &threads.to_string(),
            "--threads-batch",
            &threads.to_string(),
            "--no-webui",
            "--log-disable",
        ]
        .map(str::to_owned);
        let job = Job::new()?;
        drop(listener);
        let exe = pack.join("llama-server.exe");
        let mut child = job.spawn(
            exe.to_str().ok_or("Недопустимый путь к модели")?,
            &args,
            pack,
            None,
        )?;
        child.stdin.take();
        for pipe in [child.stdout.take(), child.stderr.take()]
            .into_iter()
            .flatten()
        {
            thread::spawn(move || {
                let _ = io::copy(&mut io::BufReader::new(pipe), &mut io::sink());
            });
        }
        let mut server = Self {
            _job: job,
            child,
            port,
            key,
            model: asset.id,
            parallel,
        };
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(10) {
            if let Some(code) = server.child.try_wait()? {
                return Err(format!(
                    "Движок локальных подсказок завершился с кодом {code}"
                ));
            }
            if server.health().is_ok_and(|status| status == 200) {
                return Ok(server);
            }
            thread::sleep(Duration::from_millis(40));
        }
        Err("Модель не успела загрузиться".into())
    }

    fn health(&self) -> Result<u32, String> {
        let headers = wide(&format!("Authorization: Bearer {}\r\n", self.key));
        let timeout_ms = 250;
        let null = std::ptr::null();
        let null_mut = std::ptr::null_mut();
        // Use an IP literal and disable redirects and proxies before handing over source text.
        unsafe {
            let session = Handle::new(WinHttpOpen(
                wide("belemde").as_ptr(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                null,
                null,
                0,
            ))?;
            check(WinHttpSetTimeouts(
                session.0, timeout_ms, timeout_ms, timeout_ms, timeout_ms,
            ))?;
            let connection = Handle::new(WinHttpConnect(
                session.0,
                wide("127.0.0.1").as_ptr(),
                self.port,
                0,
            ))?;
            let request = Handle::new(WinHttpOpenRequest(
                connection.0,
                wide("GET").as_ptr(),
                wide("/health").as_ptr(),
                null,
                null,
                std::ptr::null(),
                0,
            ))?;
            let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
            check(WinHttpSetOption(
                request.0,
                WINHTTP_OPTION_REDIRECT_POLICY,
                (&policy as *const u32).cast(),
                4,
            ))?;
            check(WinHttpSendRequest(
                request.0,
                headers.as_ptr(),
                (headers.len() - 1) as u32,
                std::ptr::null(),
                0,
                0,
                0,
            ))?;
            check(WinHttpReceiveResponse(request.0, null_mut))?;
            let mut status = 0_u32;
            let mut len = 4;
            check(WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null,
                (&mut status as *mut u32).cast(),
                &mut len,
                std::ptr::null_mut(),
            ))?;
            Ok(status)
        }
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn check(ok: i32) -> Result<(), String> {
    if ok == 0 {
        Err(io::Error::last_os_error().to_string())
    } else {
        Ok(())
    }
}

struct Handle(*mut std::ffi::c_void);

impl Handle {
    fn new(handle: *mut std::ffi::c_void) -> Result<Self, String> {
        check(i32::from(!handle.is_null()))?;
        Ok(Self(handle))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_a_complete_single_line() {
        assert_eq!(
            continuation(&json!({"content":" pref[i] + a[i]; "})).as_deref(),
            Some(" pref[i] + a[i];")
        );
        for result in [
            json!({"content":"\nextra()"}),
            json!({"content":"pref[i] +", "stopped_limit":true}),
            json!({"content":"pref[i] +", "stop_type":"limit"}),
            json!({"content":"   "}),
        ] {
            assert_eq!(continuation(&result), None);
        }
    }

    #[test]
    #[ignore = "requires optional Qwen pack on Windows"]
    fn measure_qwen_cpu() {
        let pack = PathBuf::from(std::env::var_os("BELEMDE_QWEN_PACK").expect("BELEMDE_QWEN_PACK"));
        let start = Instant::now();
        let server = Server::start(&pack, Manager::asset("q4").unwrap(), false)
            .expect("launch the real llama.cpp CPU server");
        println!(
            "{}",
            json!({"startup_ms": start.elapsed().as_millis(), "pid": server.child.id()})
        );
        let cpp = [
            ("#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    int n; cin >> n;\n    vector<long long> a(n);\n    for (auto& x : a) cin >> x;\n    vector<long long> pref(n + 1);\n    for (int i = 0; i < n; ++i) {\n        pref[i + 1] = ", "\n    }\n    cout << pref[n] << '\\n';\n}\n"),
            ("#include <vector>\n#include <queue>\nusing namespace std;\nvector<int> bfs(const vector<vector<int>>& g, int start) {\n    vector<int> dist(g.size(), -1);\n    queue<int> q;\n    q.push(start);\n    dist[start] = 0;\n    while (!q.empty()) {\n        int v = q.front();\n        q.pop();\n        for (int u : g[v]) {\n            if (dist[u] == -1) {\n                dist[u] = ", "\n                q.push(u);\n            }\n        }\n    }\n    return dist;\n}\n"),
            ("#include <vector>\n#include <algorithm>\nusing namespace std;\nint lower(const vector<int>& a, int x) {\n    return ", "\n}\n"),
            ("#include <iostream>\n#include <vector>\nusing namespace std;\nint main() {\n    int n;\n    cin >> n;\n    vector<int> values(n);\n    for (int &x : values) ", "\n    return 0;\n}\n"),
            ("#include <iostream>\n#include <vector>\nusing namespace std;\nlong long sum(const vector<int>& a) {\n    long long answer = 0;\n    for (int x : a) {\n        ", "\n    }\n    return answer;\n}\n"),
        ];
        let python = [
            ("def prefix_sums(values):\n    pref = [0] * (len(values) + 1)\n    for i, value in enumerate(values):\n        pref[i + 1] = ", "\n    return pref\n"),
            ("from collections import deque\n\ndef bfs(graph, start):\n    dist = [-1] * len(graph)\n    dist[start] = 0\n    queue = deque([start])\n    while queue:\n        v = queue.popleft()\n        for u in graph[v]:\n            if dist[u] == -1:\n                dist[u] = ", "\n                queue.append(u)\n    return dist\n"),
            ("from bisect import bisect_left\n\ndef lower(values, x):\n    return ", "\n\ndef upper(values, x):\n    return bisect_left(values, x + 1)\n"),
            ("import sys\n\ndef main():\n    n = int(sys.stdin.readline())\n    values = ", "\n    print(sum(values[:n]))\n\nif __name__ == '__main__':\n    main()\n"),
            ("def total(values):\n    answer = 0\n    for x in values:\n        ", "\n    return answer\n"),
        ];
        for (language, cases) in [("C++", cpp), ("Python", python)] {
            for repetition in 1..=3 {
                for (index, (prefix, suffix)) in cases.iter().enumerate() {
                    for (scenario, prefix) in [
                        ("switch", prefix.to_string()),
                        ("typing", format!("{prefix} ")),
                    ] {
                        let start = Instant::now();
                        let body = infill_body(&prefix, suffix, false, false);
                        let response = infill::request(server.port, &server.key, &body.to_string(), || false, |_| {})
                            .expect("real FIM request").expect("uncancelled FIM response");
                        println!(
                            "{}",
                            json!({"language":language,"case":index + 1,"round":repetition,
                            "scenario":scenario,"backend_ms":start.elapsed().as_millis(),
                            "shown":continuation(&response),"timings":response["timings"],
                            "stop":response["stop_type"]})
                        );
                    }
                }
            }
        }
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &format!(
                "$p = Get-Process -Id {}; [pscustomobject]@{{working_set_bytes=$p.WorkingSet64; peak_working_set_bytes=$p.PeakWorkingSet64; private_bytes=$p.PrivateMemorySize64}} | ConvertTo-Json -Compress",
                server.child.id())])
            .output().expect("query Windows process memory");
        assert!(output.status.success());
        println!("{}", String::from_utf8(output.stdout).unwrap().trim());
        println!(
            "{}",
            json!({"peak_job_commit_bytes":server._job.peak_memory_bytes()})
        );
    }
}
