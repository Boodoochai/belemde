use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Tool {
    pub executable: String,
    pub arguments: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Checker {
    pub mode: String,
    pub absolute_epsilon: f64,
    pub relative_epsilon: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Limits {
    pub run_ms: u64,
    pub compile_ms: u64,
    pub output_bytes: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Request {
    pub contract_version: String,
    pub request_id: String,
    pub language: String,
    pub source_path: String,
    pub working_dir: String,
    pub tool: Tool,
    pub stdin: String,
    pub has_expected: bool,
    pub expected: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternatives: Vec<String>,
    pub checker: Checker,
    pub limits: Limits,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Response {
    pub contract_version: String,
    pub request_id: String,
    pub verdict: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    #[serde(skip)]
    pub stdout_utf8_valid: bool,
    pub stderr: String,
    pub captured_bytes: usize,
    pub observed_output_bytes: usize,
    pub truncated: bool,
    pub source_sha256: String,
    pub stdin_sha256: String,
    pub compile_ms: Option<f64>,
    pub run_ms: Option<f64>,
    #[serde(skip)]
    pub peak_memory_bytes: Option<u64>,
    #[serde(skip)]
    pub tool_version: Option<String>,
    #[serde(skip)]
    pub checker_mode: Option<String>,
    #[serde(skip)]
    pub score: Option<f64>,
    #[serde(skip)]
    pub score_max: Option<f64>,
    pub first_difference: Option<String>,
    pub process_cleanup_verified: bool,
    pub notes: Vec<String>,
}
pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn own_root() -> PathBuf {
    // Runtime scope follows the installed package, never the build machine's source path.
    let exe = std::env::current_exe().expect("Executable location");
    exe.ancestors()
        .find(|p| {
            p.file_name()
                .map(|n| n == "c03_tauri_rust")
                .unwrap_or(false)
        })
        .map(Path::to_owned)
        .unwrap_or_else(|| exe.parent().unwrap().to_owned())
}
pub fn safe_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let path = Path::new(name);
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Parent path component denied".into());
    }
    let p = if path.is_absolute() {
        path.to_owned()
    } else {
        root.join(path)
    };
    let mut ancestor = p.as_path();
    while !ancestor.exists() {
        ancestor = ancestor.parent().ok_or("Invalid path")?;
    }
    let canonical = ancestor.canonicalize().map_err(|e| e.to_string())?;
    let root_canonical = root.canonicalize().map_err(|e| e.to_string())?;
    if !canonical.starts_with(&root_canonical) {
        return Err("Path is outside candidate root".into());
    }
    Ok(p)
}
pub fn valid_checker(mode: &str) -> bool {
    matches!(mode, "exact" | "tokens" | "float" | "unordered-lines")
}

pub fn compare_answers(actual: &[u8], expected: Option<&str>, alternatives: &[String], c: &Checker) -> Result<Option<String>, String> {
    let first = compare(actual, expected, c)?;
    if first.is_some() {
        for answer in alternatives {
            if compare(actual, Some(answer), c)?.is_none() {
                return Ok(None);
            }
        }
    }
    Ok(first)
}

pub fn compare(
    actual: &[u8],
    expected: Option<&str>,
    c: &Checker,
) -> Result<Option<String>, String> {
    let Some(expected) = expected else {
        return Ok(None);
    };
    if !valid_checker(&c.mode) {return Err("Unknown checker".into());}
    if !c.absolute_epsilon.is_finite()
        || !c.relative_epsilon.is_finite()
        || c.absolute_epsilon < 0.0
        || c.relative_epsilon < 0.0
    {
        return Err("Epsilon must be finite and nonnegative".into());
    }
    if c.mode == "exact" {
        let b = expected.as_bytes();
        let i = actual
            .iter()
            .zip(b)
            .position(|(x, y)| x != y)
            .unwrap_or(actual.len().min(b.len()));
        return Ok(if actual == b {
            None
        } else {
            Some(format!(
                "Byte {}: actual {:?}; expected {:?}. Escapes show CR/LF/whitespace.",
                i + 1,
                String::from_utf8_lossy(&actual[i.saturating_sub(20)..actual.len().min(i + 30)]),
                String::from_utf8_lossy(&b[i.saturating_sub(20)..b.len().min(i + 30)])
            ))
        });
    }
    if c.mode == "unordered-lines" {
        fn lines(bytes: &[u8]) -> Vec<&[u8]> {
            if bytes.is_empty() { return Vec::new(); }
            let body = bytes.strip_suffix(b"\n").unwrap_or(bytes);
            let mut rows: Vec<_> = body.split(|&b| b == b'\n')
                .map(|row| row.strip_suffix(b"\r").unwrap_or(row)).collect();
            rows.sort_unstable();
            rows
        }
        let (actual, expected) = (lines(actual), lines(expected.as_bytes()));
        return Ok((actual != expected).then(|| {
            let i = actual.iter().zip(&expected).position(|(a, b)| a != b)
                .unwrap_or(actual.len().min(expected.len()));
            let render = |row: Option<&&[u8]>| row.map(|bytes| {
                format!("{:?}", String::from_utf8_lossy(&bytes[..bytes.len().min(120)]))
            }).unwrap_or_else(|| "∅".into());
            format!("Строка {} после сортировки: получено {}, ожидалось {}",
                i + 1, render(actual.get(i)), render(expected.get(i)))
        }));
    }
    fn split(s: &[u8]) -> impl Iterator<Item = &[u8]> + Clone {
        s.split(|b| matches!(*b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c))
            .filter(|x| !x.is_empty())
    }
    let a = split(actual);
    let b = split(expected.as_bytes());
    let (a_count,b_count)=(a.clone().count(),b.clone().count());
    if a_count != b_count {
        return Ok(Some(format!(
            "Token count: actual {}, expected {}",
            a_count,
            b_count
        )));
    }
    static DECIMAL: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(||
        regex::Regex::new(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$").unwrap());
    for (i, (a, b)) in a.zip(b).enumerate() {
        let same = match c.mode.as_str() {
            "tokens" => a == b,
            "float" => {
                let parse = |x: &[u8]| -> Option<f64> {
                    let s = std::str::from_utf8(x).ok()?;
                    if !DECIMAL.is_match(s) {
                        return None;
                    }
                    let n = s.parse::<f64>().ok()?;
                    n.is_finite().then_some(n)
                };
                match (parse(a), parse(b)) {
                    (Some(x), Some(y)) => {
                        let difference=(x-y).abs();
                        let scale=x.abs().max(y.abs());
                        let relative=if difference.is_finite(){difference/scale}else{(x/scale-y/scale).abs()};
                        x==y || difference<=c.absolute_epsilon || relative<=c.relative_epsilon
                    }
                    _ => false,
                }
            }
            _ => return Err("Unknown checker".into()),
        };
        if !same {
            return Ok(Some(format!("Token {}: actual {:?}; expected {:?} (context capped at 120 bytes; finite decimal required for float)",i+1,String::from_utf8_lossy(&a[..a.len().min(120)]),String::from_utf8_lossy(&b[..b.len().min(120)]))));
        }
    }
    Ok(None)
}

#[cfg(windows)]
#[path = "windows_process.rs"]
pub(crate) mod containment;

#[cfg(windows)]
pub(crate) const SOLUTION_BINARY: &str = "solution.exe";
#[cfg(not(windows))]
pub(crate) const SOLUTION_BINARY: &str = "solution";
#[cfg(target_os = "linux")]
#[path = "linux_process.rs"]
pub(crate) mod containment;
#[derive(Default)]
struct Output {
    out: Vec<u8>,
    err: Vec<u8>,
    observed: usize,
    exceeded: bool,
}
pub struct ProcessResult {
    pub out: Vec<u8>,
    pub err: Vec<u8>,
    pub observed: usize,
    pub exit: Option<i32>,
    pub reason: Option<String>,
    pub ms: f64,
    pub cleaned: bool,
    pub peak_memory_bytes: Option<u64>,
}
pub(crate) fn completion_reason(reason: Option<String>, exceeded: bool, cleaned: bool) -> Option<String> {
    if !cleaned { Some("cleanup_error".into()) }
    else { reason.or_else(|| exceeded.then(|| "output_limit".into())) }
}
pub fn process(
    exe: &str,
    args: &[String],
    cwd: &Path,
    input: &[u8],
    ms: u64,
    cap: usize,
    cancel: &AtomicBool,
    progress: &dyn Fn(String),
) -> Result<ProcessResult, String> {
    process_with_runtime(
        exe,
        args,
        cwd,
        input,
        ms,
        cap,
        cancel,
        progress,
        Path::new(exe).parent(),
    )
}
pub(crate) fn process_with_runtime(
    exe: &str,
    args: &[String],
    cwd: &Path,
    input: &[u8],
    ms: u64,
    cap: usize,
    cancel: &AtomicBool,
    progress: &dyn Fn(String),
    runtime_dir: Option<&Path>,
) -> Result<ProcessResult, String> {
    let start = Instant::now();
    let job = containment::Job::new()?;
    let mut child = job.spawn(exe, args, cwd, runtime_dir)?;
    let mut pipe = child.stdin.take().unwrap();
    let data = input.to_vec();
    let writer = thread::spawn(move || {
        let _ = pipe.write_all(&data);
        drop(pipe);
    });
    let output = Arc::new(Mutex::new(Output::default()));
    let reader = |mut pipe: Box<dyn Read + Send>, err: bool, state: Arc<Mutex<Output>>| {
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut o = state.lock().unwrap();
                        o.observed += n;
                        let remain = cap.saturating_sub(o.out.len() + o.err.len());
                        let take = remain.min(n);
                        if err {
                            o.err.extend_from_slice(&buf[..take])
                        } else {
                            o.out.extend_from_slice(&buf[..take])
                        }
                        if n > remain {
                            o.exceeded = true
                        }
                    }
                }
            }
        })
    };
    let out = reader(
        Box::new(child.stdout.take().unwrap()),
        false,
        output.clone(),
    );
    let err = reader(Box::new(child.stderr.take().unwrap()), true, output.clone());
    let mut reason = None;
    let mut last = Instant::now();
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            reason = Some("cancelled".into());
            job.kill();
            break child.wait().map_err(|e| e.to_string())?;
        }
        if output.lock().unwrap().exceeded {
            reason = Some("output_limit".into());
            job.kill();
            break child.wait().map_err(|e| e.to_string())?;
        }
        if start.elapsed().as_millis() >= ms as u128 {
            reason = Some("timeout".into());
            job.kill();
            break child.wait().map_err(|e| e.to_string())?;
        }
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        if last.elapsed() >= Duration::from_millis(100) {
            progress(format!(
                "{} bytes observed",
                output.lock().unwrap().observed
            ));
            last = Instant::now()
        }
        thread::sleep(Duration::from_millis(5));
    };
    job.kill();
    let _ = writer.join();
    let _ = out.join();
    let _ = err.join();
    for _ in 0..100 {
        if job.empty() {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    let mut o = output.lock().unwrap();
    let cleaned=job.empty();
    reason=completion_reason(reason,o.exceeded,cleaned);
    Ok(ProcessResult {
        out: std::mem::take(&mut o.out),
        err: std::mem::take(&mut o.err),
        observed: o.observed,
        exit: Some(status),
        reason,
        ms: start.elapsed().as_secs_f64() * 1000.0,
        cleaned,
        peak_memory_bytes: job.peak_memory_bytes(),
    })
}

pub fn execute(
    req: &Request,
    root: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(String),
) -> Result<Response, String> {
    execute_reuse(req, root, cancel, progress, false)
}

pub(crate) fn check_provided_output(req: &Request, output: Option<String>, custom: Option<&dyn Fn(&[u8]) -> PostCheck>) -> Result<Response, String> {
    let missing = output.is_none();
    let stdout = output.unwrap_or_default();
    let (verdict, first_difference) = if missing {
        ("missing_output", Some("Назначьте готовый выходной файл для этого теста.".into()))
    } else if let Some(check) = custom {
        let result = check(stdout.as_bytes());
        (result.verdict, result.message)
    } else if req.has_expected {
        let difference = compare_answers(stdout.as_bytes(), req.expected.as_deref(), &req.alternatives, &req.checker)?;
        (if difference.is_none() { "passed" } else { "mismatch" }, difference)
    } else {
        ("executed", None)
    };
    Ok(Response {
        contract_version: req.contract_version.clone(), request_id: req.request_id.clone(),
        verdict: verdict.into(), exit_code: None, captured_bytes: stdout.len(),
        observed_output_bytes: stdout.len(), stdout, stdout_utf8_valid: true, stderr: String::new(), truncated: false,
        source_sha256: hash(b""), stdin_sha256: hash(req.stdin.as_bytes()), compile_ms: None, run_ms: None,
        peak_memory_bytes: None, tool_version: None, checker_mode: None, score: None, score_max: None, first_difference,
        process_cleanup_verified: true,
        notes: if custom.is_some() { vec!["custom_checker=check.cpp".into()] } else { Vec::new() },
    })
}
pub fn execute_reuse(
    req: &Request,
    root: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(String),
    compiled: bool,
) -> Result<Response, String> {
    execute_cached(req,root,cancel,progress,compiled,false)
}
pub fn execute_cached(req:&Request,root:&Path,cancel:&AtomicBool,progress:&dyn Fn(String),compiled:bool,cache:bool)->Result<Response,String>{
    execute_cached_checked(req, root, cancel, progress, compiled, cache, None)
}
pub(crate) struct PostCheck {
    pub verdict: &'static str,
    pub message: Option<String>,
}
pub(crate) fn execute_cached_checked(
    req: &Request,
    root: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(String),
    compiled: bool,
    cache: bool,
    custom: Option<&dyn Fn(&[u8]) -> PostCheck>,
) -> Result<Response, String> {
    if req.contract_version != "sport-ide-lab/1" {
        return Err("Invalid contract".into());
    }
    if req.limits.output_bytes == 0
        || req.limits.output_bytes > 16 * 1024 * 1024
        || req.limits.run_ms == 0
        || req.limits.compile_ms == 0
    {
        return Err("Invalid limits".into());
    }
    let source = safe_path(root, &req.source_path)?;
    let work = safe_path(root, &req.working_dir)?;
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let bytes = fs::read(&source).map_err(|e| e.to_string())?;
    let ext = match req.language.as_str() {
        "cpp" => "cpp",
        "python" => "py",
        "javascript" => "js",
        _ => return Err("Unsupported language".into()),
    };
    let snapshot = work.join(format!("source-{ext}.{ext}"));
    fs::write(&snapshot, &bytes).map_err(|e| e.to_string())?;
    let containment_note = if cfg!(windows) {
        "Windows Job Object: suspended before assignment, kill-on-close."
    } else {
        "Linux cgroup v2: assigned before exec, killed together on cleanup."
    };
    let mut response=Response {contract_version:req.contract_version.clone(),request_id:req.request_id.clone(),verdict:"internal_error".into(),exit_code:None,stdout:String::new(),stdout_utf8_valid:false,stderr:String::new(),captured_bytes:0,observed_output_bytes:0,truncated:false,source_sha256:hash(&bytes),stdin_sha256:hash(req.stdin.as_bytes()),compile_ms:None,run_ms:None,peak_memory_bytes:None,tool_version:None,checker_mode:None,score:None,score_max:None,first_difference:None,process_cleanup_verified:false,notes:vec![format!("{containment_note} Output events limited to 10 Hz. Captured bytes limited jointly.")]};
    let mut args = req.tool.arguments.clone();
    let exe;
    if req.language == "cpp" {
        exe = work.join(SOLUTION_BINARY).to_string_lossy().to_string();
        if !compiled {
            if Path::new(&exe).exists() {
                fs::remove_file(&exe).map_err(|e| e.to_string())?
            }
            let (candidate,hit,log)=if cache && cfg!(windows){crate::compile_cache::lookup(req,root,&work,&snapshot,cancel)}else{(None,false,String::new())};
            if hit{response.notes.push("compile_cache=hit".into());if !log.is_empty(){response.notes.push(log);}}
            if !hit {
            if candidate.is_some(){args.push("-Wl,-t".into());}
            args.extend([
                snapshot.file_name().unwrap().to_string_lossy().to_string(),
                "-o".into(),
                SOLUTION_BINARY.into(),
            ]);
            progress("Compiling snapshot".into());
            match process(
                &req.tool.executable,
                &args,
                &work,
                &[],
                req.limits.compile_ms,
                req.limits.output_bytes,
                cancel,
                progress,
            ) {
                Err(e) => {
                    response.verdict = "tool_error".into();
                    response.stderr = e;
                    return Ok(response);
                }
                Ok(p) => {
                    response.compile_ms = Some(p.ms);
                    if p.reason.is_some() || p.exit != Some(0) {
                        response.verdict = p.reason.unwrap_or("compile_error".into());
                        fill(&mut response, p.out, p.err, p.observed, p.exit, p.cleaned);
                        return Ok(response);
                    }
                    if let Some(candidate)=candidate {crate::compile_cache::store(candidate,&work,format!("{}{}",String::from_utf8_lossy(&p.out),String::from_utf8_lossy(&p.err)),cancel);}
                }
            }
            }
        }
        args = vec![];
    } else {
        exe = req.tool.executable.clone();
        args.push(snapshot.to_string_lossy().to_string());
    }
    progress("Running snapshot".into());
    match process_with_runtime(
        &exe,
        &args,
        &work,
        req.stdin.as_bytes(),
        req.limits.run_ms,
        req.limits.output_bytes,
        cancel,
        progress,
        Path::new(&req.tool.executable).parent(),
    ) {
        Err(e) => {
            response.verdict = "tool_error".into();
            response.stderr = e;
        }
        Ok(p) => {
            response.run_ms = Some(p.ms);
            response.peak_memory_bytes = p.peak_memory_bytes;
            response.verdict = if let Some(reason) = p.reason {
                reason
            } else if p.exit != Some(0) {
                if req.language == "python"
                    && String::from_utf8_lossy(&p.err).contains("SyntaxError")
                {
                    "syntax_error".into()
                } else {
                    "runtime_error".into()
                }
            } else if let Some(check) = custom {
                let result = check(&p.out);
                response.first_difference = result.message;
                response.notes.push("custom_checker=check.cpp".into());
                result.verdict.into()
            } else if !req.has_expected {
                "executed".into()
            } else {
                response.first_difference = compare_answers(
                    &p.out,
                    Some(req.expected.as_deref().unwrap_or("")),
                    &req.alternatives,
                    &req.checker,
                )?;
                if response.first_difference.is_none() {
                    "passed".into()
                } else {
                    "mismatch".into()
                }
            };
            let cleaned = p.cleaned && response.verdict != "cleanup_error";
            fill(&mut response, p.out, p.err, p.observed, p.exit, cleaned);
        }
    }
    Ok(response)
}
fn fill(
    r: &mut Response,
    out: Vec<u8>,
    err: Vec<u8>,
    observed: usize,
    exit: Option<i32>,
    cleaned: bool,
) {
    r.captured_bytes = out.len() + err.len();
    r.observed_output_bytes = observed;
    r.truncated = observed > r.captured_bytes;
    r.stdout_utf8_valid = std::str::from_utf8(&out).is_ok();
    r.stdout = String::from_utf8_lossy(&out).to_string();
    r.stderr = String::from_utf8_lossy(&err).to_string();
    r.exit_code = exit;
    r.process_cleanup_verified = cleaned;
}
#[cfg(test)]
mod review_tests {
    use super::*;
    #[test]
    fn unordered_lines_preserve_repeats_and_accept_any_expected_variant() {
        let c = Checker { mode:"unordered-lines".into(), absolute_epsilon:0.0, relative_epsilon:0.0 };
        assert!(compare(b"b\r\na\r\na\r\n", Some("a\na\nb\n"), &c).unwrap().is_none());
        assert!(compare(b"b\na\nb", Some("a\na\nb\n"), &c).unwrap().is_some());
        assert!(compare_answers(b"b\na\nb", Some("a\na\nb\n"), &["a\nb\nb".into()], &c).unwrap().is_none());
    }
    #[test]
    fn float_opposite_extremes_cannot_match_through_infinity_overflow() {
        let c=Checker{mode:"float".into(),absolute_epsilon:0.0,relative_epsilon:1.1};
        assert!(compare(b"1.7e308",Some("-1.7e308"),&c).unwrap().is_some());
        let c=Checker{relative_epsilon:2.0,..c};
        assert!(compare(b"1.7e308",Some("-1.7e308"),&c).unwrap().is_none());
    }
    #[test]
    fn invalid_checker_is_rejected_even_for_an_empty_answer() {
        let c=Checker{mode:"unknown".into(),absolute_epsilon:0.0,relative_epsilon:0.0};
        assert!(compare(b"",Some(""),&c).is_err());
    }
    #[test]
    fn final_pipe_drain_and_cleanup_are_part_of_the_verdict() {
        assert_eq!(completion_reason(None,true,true).as_deref(),Some("output_limit"));
        assert_eq!(completion_reason(None,false,false).as_deref(),Some("cleanup_error"));
        assert_eq!(completion_reason(Some("cancelled".into()),true,true).as_deref(),Some("cancelled"));
    }
    #[test]
    fn many_small_tokens_preserve_ascii_whitespace_and_count_semantics() {
        let c=Checker{mode:"tokens".into(),absolute_epsilon:0.0,relative_epsilon:0.0};
        let actual="7 ".repeat(100000);let expected="7\t\r\n".repeat(100000);
        assert!(compare(actual.as_bytes(),Some(&expected),&c).unwrap().is_none());
        assert!(compare(actual.as_bytes(),Some(&(expected+"8")),&c).unwrap().unwrap().contains("Token count"));
    }
}
pub fn cli() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    let value = |name: &str| {
        args.iter()
            .position(|x| x == name)
            .and_then(|i| args.get(i + 1))
            .map(|s| s.to_string())
            .ok_or(format!("Missing {name}"))
    };
    if args.iter().any(|x| x == "--checker-cases") {
        let manifest: serde_json::Value = serde_json::from_slice(
            &fs::read(value("--checker-cases")?).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let mut rows = vec![];
        for case in manifest["checker_cases"].as_array().ok_or("No cases")? {
            let c = Checker {
                mode: case["mode"].as_str().unwrap().into(),
                absolute_epsilon: case["absolute_epsilon"].as_f64().unwrap(),
                relative_epsilon: case["relative_epsilon"].as_f64().unwrap(),
            };
            let diff = compare(
                case["actual"].as_str().unwrap().as_bytes(),
                if case["has_expected"] == true {
                    case["expected"].as_str()
                } else {
                    None
                },
                &c,
            )?;
            let pass = if case["has_expected"] == true {
                serde_json::json!(diff.is_none())
            } else {
                serde_json::Value::Null
            };
            rows.push(serde_json::json!({"id":case["id"],"pass":pass,"expected":case["expected_pass"],"ok":pass==case["expected_pass"],"difference":diff}));
        }
        println!("{}", serde_json::to_string_pretty(&rows).unwrap());
        return if rows.iter().all(|r| r["ok"] == true) {
            Ok(())
        } else {
            Err("Checker failures".into())
        };
    }
    let root = std::env::current_dir().map_err(|e| e.to_string())?;
    let request: Request =
        serde_json::from_slice(&fs::read(value("--runner-request")?).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_path = args
        .iter()
        .position(|x| x == "--cancel-file")
        .and_then(|i| args.get(i + 1))
        .cloned();
    if let Some(name) = cancel_path {
        let file = safe_path(&root, &name)?;
        let c = cancel.clone();
        thread::spawn(move || {
            while !c.load(Ordering::SeqCst) {
                if file.exists() {
                    c.store(true, Ordering::SeqCst);
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
        });
    }
    let response = execute(&request, &root, &cancel, &|_| {})?;
    cancel.store(true, Ordering::SeqCst);
    let path = safe_path(&root, &value("--runner-response")?)?;
    crate::storage::atomic_write(&path, &serde_json::to_vec_pretty(&response).unwrap())?;
    Ok(())
}
