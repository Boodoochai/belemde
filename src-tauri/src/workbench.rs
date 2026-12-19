//! Optional local experiments. Programs always run from immutable private snapshots.
use crate::{
    product,
    runner::{self, Checker, Limits, ProcessResult, Tool},
    storage,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub type Gate = Arc<Mutex<Option<Arc<AtomicBool>>>>;
pub type Sink = Arc<dyn Fn(Value) + Send + Sync>;
pub fn valid_snippets(v: &Value) -> bool {
    let Some(map) = v.as_object() else {
        return false;
    };
    if map.len() != 2 {
        return false;
    }
    let mut bytes = 0;
    for lang in ["cpp", "python"] {
        let Some(list) = v[lang].as_array() else {
            return false;
        };
        if list.len() > 100 {
            return false;
        }
        let mut seen = std::collections::HashSet::new();
        for item in list {
            let (Some(prefix), Some(description), Some(body)) = (
                item["prefix"].as_str(),
                item["description"].as_str(),
                item["body"].as_str(),
            ) else {
                return false;
            };
            if prefix.is_empty()
                || prefix.len() > 32
                || !prefix.bytes().enumerate().all(|(i, c)| {
                    c.is_ascii_alphabetic() || c == b'_' || (i > 0 && c.is_ascii_digit())
                })
                || !seen.insert(prefix)
                || description.encode_utf16().count() > 120
                || body.len() > 65536
                || item.get("complexity").is_some_and(|v| !v.as_str().is_some_and(|s| s.encode_utf16().count() <= 120))
                || item.get("example").is_some_and(|v| !v.as_str().is_some_and(|s| s.encode_utf16().count() <= 4096))
                || item.get("tags").is_some_and(|v| !v.as_array().is_some_and(|a| a.len() <= 12 &&
                    a.iter().all(|v| v.as_str().is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 32))))
                || item.get("requires").is_some_and(|v| !v.as_array().is_some_and(|a| a.len() <= 12 &&
                    a.iter().all(|v| v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 32 &&
                        s.bytes().enumerate().all(|(i, c)| c.is_ascii_alphabetic() || c == b'_' || (i > 0 && c.is_ascii_digit()))))))
            {
                return false;
            }
            bytes += body.len();
        }
    }
    bytes <= 1048576
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_id: Option<String>,
    pub language: String,
    pub source: String,
    pub tool: Tool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Case {
    pub name: String,
    pub input: String,
    pub expected: Option<String>,
    pub checker: Checker,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Format {
    pub kind: String,
    pub min_n: usize,
    pub min_value: i64,
    pub max_value: i64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spec {
    pub id: String,
    pub kind: String,
    pub solution: Program,
    pub generator: Option<Program>,
    pub reference: Option<Program>,
    pub comparator: Option<Program>,
    pub validator: Option<Program>,
    pub seed: String,
    pub count: u32,
    pub wall_ms: u64,
    pub limits: Limits,
    pub checker: Checker,
    pub input: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub input_from_field: bool,
    pub format: Option<Format>,
    pub attempts: u32,
    pub cases: Vec<Case>,
    pub context: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sizes: Option<[u32; 2]>,
}
fn valid_program(p: &Program) -> bool {
    !p.name.is_empty()
        && p.name.len() <= 512
        && p.document_id.as_deref().is_none_or(product::safe_id)
        && matches!(p.language.as_str(), "cpp" | "python")
        && p.source.len() <= 1024 * 1024
        && Path::new(&p.tool.executable).is_absolute()
        && !p.tool.executable.contains('\0')
        && p.tool.arguments.len() <= 128
        && p.tool
            .arguments
            .iter()
            .all(|a| a.len() <= 8192 && !a.contains('\0'))
}
fn valid_checker(c: &Checker) -> bool {
    runner::valid_checker(&c.mode)
        && c.absolute_epsilon.is_finite()
        && c.relative_epsilon.is_finite()
        && c.absolute_epsilon >= 0.
        && c.relative_epsilon >= 0.
}
pub fn validate(s: &Spec) -> Result<(), String> {
    if serde_json::to_vec(s).map_err(|e| e.to_string())?.len() > 7 * 1024 * 1024 {
        return Err("Снимки эксперимента превышают 7 МиБ".into());
    }
    if s.seed
        .parse::<u64>()
        .ok()
        .and_then(|x| x.checked_add(s.count.saturating_sub(1) as u64))
        .is_none()
    {
        return Err("Диапазон seed выходит за u64".into());
    }
    if !product::safe_id(&s.id)
        || !matches!(s.kind.as_str(), "stress" | "hunt" | "benchmark" | "shrink" | "recheck" | "diagnostic" | "live" | "interactive")
        || !valid_program(&s.solution)
        || [&s.generator, &s.reference, &s.validator, &s.comparator]
            .iter()
            .any(|p| p.as_ref().is_some_and(|p| !valid_program(p)))
        || !(1..=600000).contains(&s.wall_ms)
        || !(1..=600000).contains(&s.limits.run_ms)
        || !(1..=600000).contains(&s.limits.compile_ms)
        || !(1024..=1048576).contains(&s.limits.output_bytes)
        || !valid_checker(&s.checker)
        || s.input.len() > 1048576
        || (s.input_from_field && s.kind != "live")
        || s.context.len() > 2048
        || !(1..=100000).contains(&s.count)
        || !(1..=1000).contains(&s.attempts)
        || s.seed.parse::<u64>().is_err()
        || s.cases.len() > 64
        || s.sizes.is_some_and(|[min, max]| min == 0 || min > max || max > 10_000_000)
        || s.cases.iter().any(|c| {
            c.name.len() > 512
                || c.input.len() > 1048576
                || c.expected.as_ref().is_some_and(|x| x.len() > 1048576)
                || !valid_checker(&c.checker)
        })
    {
        return Err("Неверные параметры эксперимента".into());
    }
    if s.kind == "stress" && (s.generator.is_none() || s.reference.is_none())
        || s.kind == "hunt" && (s.generator.is_none() || s.reference.is_some() || s.comparator.is_some())
        || s.kind == "benchmark" && (s.generator.is_none() || s.reference.is_none() || s.sizes.is_none() || s.count > 64)
        || matches!(s.kind.as_str(), "shrink" | "interactive") && s.reference.is_none()
        || s.kind == "recheck" && s.reference.is_none() && s.comparator.is_some()
        || s.kind == "diagnostic" && (s.solution.language != "cpp" || s.cases.is_empty())
    {
        return Err("Не выбраны необходимые программы или примеры".into());
    }
    if s.kind == "shrink" {
        let f = s.format.as_ref().ok_or("Выберите формат или валидатор")?;
        if f.kind == "validator" {
            if s.validator.is_none() {
                return Err("Выберите валидатор: код 0 принимает тест".into());
            }
        } else if f.kind != "array" || f.min_n > 100000 || f.min_value > f.max_value {
            return Err("Неверные ограничения массива".into());
        }
    }
    Ok(())
}
struct Budget<'a> {
    start: Instant,
    wall: u64,
    cancel: &'a AtomicBool,
}
impl Budget<'_> {
    fn ms(&self, requested: u64) -> Result<u64, String> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let left = self
            .wall
            .saturating_sub(self.start.elapsed().as_millis() as u64);
        if left == 0 {
            Err("budget".into())
        } else {
            Ok(left.min(requested).max(1))
        }
    }
}
pub(crate) struct Prepared {
    exe: String,
    args: Vec<String>,
    dir: PathBuf,
    runtime: PathBuf,
    compile_log: String,
}
fn prepare(
    p: &Program,
    dir: PathBuf,
    limits: &Limits,
    budget: &Budget,
    extra: &[String],
    live: bool,
) -> Result<Prepared, String> {
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let file = if p.language == "cpp" {
        "source-cpp.cpp"
    } else {
        "source-py.py"
    };
    storage::atomic_write(&dir.join(file), p.source.as_bytes())?;
    let mut args = p.tool.arguments.clone();
    let runtime = Path::new(&p.tool.executable)
        .parent()
        .ok_or("Tool directory")?
        .to_path_buf();
    if p.language == "cpp" {
        if !extra.is_empty() {
            args.retain(|a| !a.starts_with("-O") && a != "-DNDEBUG" && a != "-D_GLIBCXX_DEBUG=0");
            args.extend_from_slice(extra)
        }
        args.extend([file.into(), "-o".into(), runner::SOLUTION_BINARY.into()]);
        let allowed = budget.ms(limits.compile_ms)?;
        let result = runner::process(
            &p.tool.executable,
            &args,
            &dir,
            &[],
            allowed,
            limits.output_bytes,
            budget.cancel,
            &|_| {},
        )?;
        if result.reason.as_deref() == Some("cancelled") {
            return Err("cancelled".into());
        }
        if result.reason.as_deref() == Some("timeout") && allowed < limits.compile_ms {
            return Err("budget".into());
        }
        if result.exit != Some(0) || result.reason.is_some() || !result.cleaned {
            return Err(format!(
                "{}: {}\n{}",
                p.name,
                result.reason.unwrap_or("compile_error".into()),
                String::from_utf8_lossy(&result.err)
            ));
        }
        if !dir.join(runner::SOLUTION_BINARY).is_file() {
            return Err("Компилятор не создал исполняемый файл".into());
        }
        Ok(Prepared {
            exe: dir.join(runner::SOLUTION_BINARY).to_string_lossy().into(),
            args: vec![],
            dir,
            runtime,
            compile_log: format!(
                "{}{}",
                String::from_utf8_lossy(&result.out),
                String::from_utf8_lossy(&result.err)
            ),
        })
    } else {
        if live {
            args.push("-u".into())
        }
        args.push(dir.join(file).to_string_lossy().into());
        Ok(Prepared {
            exe: p.tool.executable.clone(),
            args,
            dir,
            runtime,
            compile_log: String::new(),
        })
    }
}
pub(crate) struct Judge(Prepared);

impl Judge {
    fn prepare(p: &Program, dir: PathBuf, limits: &Limits, budget: &Budget) -> Result<Self, String> {
        if !valid_program(p) || p.source.trim().is_empty() {
            return Err(format!("{}: нужен исходник до 1 МиБ и настроенный инструмент", p.name));
        }
        prepare(p, dir, limits, budget, &[], false).map(Self)
    }

    pub(crate) fn batch(p: &Program, dir: PathBuf, limits: &Limits, cancel: &AtomicBool) -> Result<Self, String> {
        Self::prepare(p, dir, limits, &Budget { start: Instant::now(), wall: u64::MAX, cancel })
    }

    fn evaluate(
        &self, input: &[u8], actual: &[u8], expected: Option<&[u8]>,
        limits: &Limits, budget: &Budget,
    ) -> Result<(i32, String), String> {
        let p = &self.0;
        budget.ms(1)?;
        for (file, bytes) in [
            ("input.txt", input), ("actual.txt", actual), ("expected.txt", expected.unwrap_or_default()),
        ] {
            storage::atomic_write(&p.dir.join(file), bytes)?;
        }
        let mut args = p.args.clone();
        args.extend(["input.txt".into(), "actual.txt".into()]);
        if expected.is_some() {
            args.push("expected.txt".into());
        }
        let allowed = budget.ms(limits.run_ms)?;
        let result = runner::process_with_runtime(
            &p.exe, &args, &p.dir, &[], allowed, limits.output_bytes,
            budget.cancel, &|_| {}, Some(&p.runtime),
        )?;
        if result.reason.as_deref() == Some("cancelled") {
            return Err("cancelled".into());
        }
        if result.reason.as_deref() == Some("timeout") && allowed < limits.run_ms {
            return Err("budget".into());
        }
        let output = format!("{}\n{}", String::from_utf8_lossy(&result.out), String::from_utf8_lossy(&result.err));
        let message = output.trim().to_owned();
        if !result.cleaned {
            return Err("cleanup_error".into());
        }
        if let Some(reason) = result.reason {
            return Err(format!("{reason}\n{message}"));
        }
        Ok((result.exit.ok_or("Не получен код завершения")?, message))
    }

    pub(crate) fn check(
        &self, input: &[u8], actual: &[u8], expected: Option<&[u8]>,
        limits: &Limits, cancel: &AtomicBool,
    ) -> runner::PostCheck {
        let (verdict, message) = match self.evaluate(
            input, actual, expected, limits, &Budget { start: Instant::now(), wall: u64::MAX, cancel },
        ) {
            Ok((0, message)) => ("passed", message),
            Ok((1, message)) => ("mismatch", if message.is_empty() { "Ответ отклонён".into() } else { message }),
            Ok((code, message)) => ("check_error", format!("Код завершения {code}\n{message}")),
            Err(error) if error == "cancelled" => ("cancelled", String::new()),
            Err(error) if error == "cleanup_error" => ("cleanup_error", "Не подтверждена остановка дерева процессов".into()),
            Err(error) => ("check_error", error),
        };
        runner::PostCheck {
            verdict,
            message: (!message.is_empty()).then(|| format!("check.cpp · {}", message.trim())),
        }
    }

    pub(crate) fn score(
        &self, input: &[u8], actual: &[u8], expected: Option<&[u8]>, maximum: f64,
        limits: &Limits, cancel: &AtomicBool,
    ) -> Result<(f64, String), String> {
        let (exit, output) = self.evaluate(input, actual, expected, limits, &Budget { start: Instant::now(), wall: u64::MAX, cancel })?;
        if exit != 0 { return Err(format!("Оценщик завершился с кодом {exit}: {output}")); }
        let (score, note) = output.split_once('\n').unwrap_or((&output, ""));
        let score = score.trim().parse::<f64>().ok().filter(|value| value.is_finite() && (0.0..=maximum).contains(value))
            .ok_or("В первой строке оценщик должен вывести балл от нуля до максимума")?;
        Ok((score, note.trim().chars().take(1000).collect()))
    }
}
fn execute(
    p: &Prepared,
    input: &str,
    seed: Option<u64>,
    s: &Spec,
    b: &Budget,
) -> Result<ProcessResult, String> {
    let mut args = p.args.clone();
    if let Some(seed) = seed {
        args.push(seed.to_string())
    }
    run_prepared(p, input, &args, s, b)
}
fn run_prepared(p: &Prepared, input: &str, args: &[String], s: &Spec, b: &Budget) -> Result<ProcessResult, String> {
    let allowed = b.ms(s.limits.run_ms)?;
    let result = runner::process_with_runtime(
        &p.exe,
        args,
        &p.dir,
        input.as_bytes(),
        allowed,
        s.limits.output_bytes,
        b.cancel,
        &|_| {},
        Some(&p.runtime),
    )?;
    if result.reason.as_deref() == Some("cancelled") {
        return Err("cancelled".into());
    }
    if result.reason.as_deref() == Some("timeout") && allowed < s.limits.run_ms {
        return Err("budget".into());
    }
    if !result.cleaned {
        return Err("Не подтверждена остановка дерева процессов".into());
    }
    Ok(result)
}
fn verdict(p: &ProcessResult) -> String {
    p.reason.clone().unwrap_or_else(|| {
        if !p.cleaned {
            "cleanup_error"
        } else if p.exit == Some(0) {
            "executed"
        } else {
            "runtime_error"
        }
        .into()
    })
}
fn row(p: &ProcessResult) -> Value {
    json!({"verdict":verdict(p),"stdout":String::from_utf8_lossy(&p.out),"stderr":String::from_utf8_lossy(&p.err),"stdoutUtf8":std::str::from_utf8(&p.out).is_ok(),"stdoutSha256":runner::hash(&p.out),"exitCode":p.exit,"ms":p.ms,"cleaned":p.cleaned,"observedBytes":p.observed})
}
fn pair(
    sol: &Prepared,
    reference: &Prepared,
    comparator: Option<&Judge>,
    input: &str,
    s: &Spec,
    b: &Budget,
) -> Result<(String, Value, Option<String>), String> {
    let expected = execute(reference, input, None, s, b)
        .map_err(|error| role_error("reference", error))?;
    if verdict(&expected) != "executed" {
        return Err(role_error("reference", format!(
            "Эталон: {}\n{}",
            verdict(&expected),
            String::from_utf8_lossy(&expected.err)
        )));
    }
    let text = std::str::from_utf8(&expected.out).ok();
    if comparator.is_none() && text.is_none() {
        return Err(role_error("reference", "Вывод эталона должен быть UTF-8".into()));
    }
    let actual = execute(sol, input, None, s, b)?;
    let mut kind = verdict(&actual);
    let mut comparison = None;
    if kind == "executed" {
        kind = if let Some(comparator) = comparator {
            let (code, message) = comparator.evaluate(
                input.as_bytes(), &actual.out, Some(&expected.out), &s.limits, b,
            ).map_err(|e| role_error("comparator", e))?;
            comparison = Some(message);
            match code {
                0 => "passed",
                1 => "mismatch",
                2 => "reference_wrong",
                3 => "both_wrong",
                _ => {
                    let name = s.comparator.as_ref().map_or("Компаратор", |program| program.name.as_str());
                    return Err(role_error("comparator", format!("{name}: код завершения {code}\n{}", comparison.unwrap_or_default())));
                }
            }
        } else {
            comparison = runner::compare(&actual.out, text, &s.checker)?;
            if comparison.is_some() { "mismatch" } else { "passed" }
        }
        .into()
    }
    Ok((
        kind,
        json!({"solution":row(&actual),"reference":row(&expected),"comparison":comparison}),
        text.map(str::to_owned),
    ))
}
fn role_error(role: &str, error: String) -> String {
    if matches!(error.as_str(), "cancelled" | "budget") {
        error
    } else {
        format!("{role}\n{error}")
    }
}
fn error_result(e: &str) -> Value {
    let (role, error) = e.split_once('\n')
        .filter(|(role, _)| matches!(*role, "reference" | "generator" | "comparator"))
        .map_or((None, e), |(role, message)| (Some(role), message));
    let status = match e { "cancelled" | "budget" => e, _ => "error" };
    json!({"status":status,"error":error,"role":role})
}
fn prepare_pair(
    s: &Spec, dir: &Path, b: &Budget,
) -> Result<(Prepared, Prepared, Option<Judge>), String> {
    let sol = prepare(&s.solution, dir.join("solution"), &s.limits, b, &[], false)?;
    let reference = prepare(
        s.reference.as_ref().ok_or("Выберите эталон")?,
        dir.join("reference"), &s.limits, b, &[], false,
    ).map_err(|e| role_error("reference", e))?;
    let comparator = s.comparator.as_ref()
        .map(|p| Judge::prepare(p, dir.join("comparator"), &s.limits, b))
        .transpose().map_err(|e| role_error("comparator", e))?;
    Ok((sol, reference, comparator))
}
fn comparison_issue(failure: &str) -> bool {
    matches!(failure, "reference_wrong" | "both_wrong")
}
fn same_failure(kind: &str, first: &Value, repeated: &(String, Value, Option<String>)) -> bool {
    let (second_kind, second, _) = repeated;
    kind == second_kind
        && first["reference"]["stdoutSha256"] == second["reference"]["stdoutSha256"]
        && (kind != "mismatch" || first["solution"]["stdoutSha256"] == second["solution"]["stdoutSha256"])
        && (kind != "runtime_error" || first["solution"]["exitCode"] == second["solution"]["exitCode"])
}
fn confirm_counterexample(
    mut result: Value,
    repeat: Result<(String, Value, Option<String>), String>,
) -> Value {
    match repeat {
        Ok(second) => {
            result["reproducible"] = json!(same_failure(result["failure"].as_str().unwrap_or(""), &result["details"], &second));
            result["repeatVerdict"] = json!(second.0);
        }
        Err(error) => result["confirmationError"] = json!(error),
    }
    result
}
fn recheck(s: &Spec, dir: &Path, b: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>) -> Result<Value, String> {
    progress(sink, state, json!({"phase":"Компиляция снимков"}));
    let (sol, reference, instrumentation) = match &s.reference {
        Some(_) => {
            let (sol, reference, comparator) = prepare_pair(s, dir, b)?;
            (sol, Some((reference, comparator)), Value::Null)
        }
        None => {
            let (sol, instrumentation) = prepare_hunt(s, dir, b, sink, state)?;
            (sol, None, instrumentation)
        }
    };
    progress(sink, state, json!({"phase":"Проверка сохранённого входа"}));
    let check = || match &reference {
        Some((reference, comparator)) => pair(&sol, reference, comparator.as_ref(), &s.input, s, b),
        None => solution_only(&sol, &s.input, s, b),
    };
    let (failure, details, expected) = check()?;
    if comparison_issue(&failure) {
        return Ok(json!({"status":"comparison_issue","failure":failure,"seed":s.seed,"input":s.input,"details":details}));
    }
    if failure == "passed" {
        return Ok(json!({"status":"passed","tested":1,"seed":s.seed,"instrumentation":instrumentation}));
    }
    Ok(confirm_counterexample(json!({"status":"counterexample","failure":failure,"seed":s.seed,"input":s.input,"expected":expected,"details":details,"instrumentation":instrumentation}), check()))
}
fn progress(sink: &Sink, state: &Arc<Mutex<Value>>, value: Value) {
    {
        let mut st = state.lock().unwrap();
        st["progress"] = value;
    }
    sink(json!({"event":"workbench-change"}));
}
fn stress(
    s: &Spec,
    dir: &Path,
    b: &Budget,
    sink: &Sink,
    state: &Arc<Mutex<Value>>,
) -> Result<Value, String> {
    progress(sink, state, json!({"phase":"Компиляция снимков"}));
    let (sol, reference, comparator) = prepare_pair(s, dir, b)?;
    generated_series(s, dir, b, sink, state, |input| pair(&sol, &reference, comparator.as_ref(), input, s, b))
}
fn solution_only(sol: &Prepared, input: &str, s: &Spec, b: &Budget) -> Result<(String, Value, Option<String>), String> {
    let result = execute(sol, input, None, s, b)?;
    let kind = verdict(&result);
    Ok((if kind == "executed" { "passed".into() } else { kind }, json!({"solution":row(&result)}), None))
}
fn prepare_hunt(s: &Spec, dir: &Path, b: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>) -> Result<(Prepared, Value), String> {
    if s.solution.language == "cpp" {
        diagnostic_build(s, dir, b, sink, state)
    } else {
        Ok((prepare(&s.solution, dir.join("solution"), &s.limits, b, &[], false)?, Value::Null))
    }
}
fn hunt(s: &Spec, dir: &Path, b: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>) -> Result<Value, String> {
    let (sol, instrumentation) = prepare_hunt(s, dir, b, sink, state)?;
    let mut result = generated_series(s, dir, b, sink, state, |input| solution_only(&sol, input, s, b))?;
    result["instrumentation"] = instrumentation;
    Ok(result)
}
fn generated_series(
    s: &Spec, dir: &Path, b: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>,
    check: impl Fn(&str) -> Result<(String, Value, Option<String>), String>,
) -> Result<Value, String> {
    let generator = prepare(
        s.generator.as_ref().ok_or("Выберите генератор")?,
        dir.join("generator"),
        &s.limits,
        b,
        &[],
        false,
    ).map_err(|e| role_error("generator", e))?;
    let start = s.seed.parse::<u64>().unwrap();
    let mut last = Instant::now();
    for i in 0..s.count {
        let seed = start.checked_add(i as u64).ok_or("Переполнение seed")?;
        if i == 0 || last.elapsed() >= Duration::from_millis(100) {
            progress(
                sink,
                state,
                json!({"phase":"Проверка","tested":i,"seed":seed.to_string(),"total":s.count}),
            );
            last = Instant::now()
        }
        let interrupted = |error: String, input: Option<&str>| {
            let mut result = error_result(&error);
            result["seed"] = json!(seed.to_string());
            result["tested"] = json!(i);
            if let Some(input) = input { result["input"] = json!(input); }
            Ok(result)
        };
        let generated = match execute(&generator, "", Some(seed), s, b) {
            Ok(generated) => generated,
            Err(e) => return interrupted(role_error("generator", e), None),
        };
        if verdict(&generated) != "executed" {
            return interrupted(role_error("generator", format!(
                "Генератор: {}\n{}",
                verdict(&generated),
                String::from_utf8_lossy(&generated.err)
            )), None);
        }
        let input = match std::str::from_utf8(&generated.out) {
            Ok(input) => input,
            Err(_) => return interrupted(role_error("generator", "Генератор должен выводить UTF-8".into()), None),
        };
        let (kind, details, expected) = match check(input) {
            Ok(pair) => pair,
            Err(e) => return interrupted(e, Some(input)),
        };
        if comparison_issue(&kind) {
            return Ok(json!({"status":"comparison_issue","failure":kind,"tested":i+1,"seed":seed.to_string(),"input":input,"details":details}));
        }
        if kind != "passed" {
            progress(sink, state, json!({"phase":"Повторная проверка контрпримера","tested":i+1,"total":s.count,"seed":seed.to_string()}));
            return Ok(confirm_counterexample(
                json!({"status":"counterexample","failure":kind,"tested":i+1,"seed":seed.to_string(),"input":input,"expected":expected,"details":details}),
                check(input),
            ));
        }
    }
    Ok(json!({"status":"passed","tested":s.count,"seed":s.seed}))
}
fn benchmark(s: &Spec, dir: &Path, b: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>) -> Result<Value, String> {
    let (solution, reference, _) = prepare_pair(s, dir, b)?;
    let generator = prepare(s.generator.as_ref().unwrap(), dir.join("generator"), &s.limits, b, &[], false)
        .map_err(|e| role_error("generator", e))?;
    let [min, max] = s.sizes.unwrap();
    let seed = s.seed.parse::<u64>().unwrap();
    let mut cases = Vec::new();
    let mut total = 0;
    for index in 0..s.count {
        let size = min + ((max - min) as u64 * index as u64 / (s.count - 1).max(1) as u64) as u32;
        let case_seed = seed + index as u64;
        progress(sink, state, json!({"phase":"Готовим одинаковые входы","tested":index,"total":s.count,"seed":case_seed.to_string()}));
        let mut args = generator.args.clone();
        args.extend([case_seed.to_string(), size.to_string()]);
        let generated = run_prepared(&generator, "", &args, s, b).map_err(|e| role_error("generator", e))?;
        if verdict(&generated) != "executed" { return Err(role_error("generator", verdict(&generated))); }
        total += generated.out.len();
        if total > 16 * 1024 * 1024 { return Err("Готовые входы превышают 16 МиБ".into()); }
        let input = String::from_utf8(generated.out).map_err(|_| role_error("generator", "Генератор должен выводить UTF-8".into()))?;
        cases.push((size, case_seed, input));
    }
    let mut rows = Vec::new();
    let mut slowest: Option<(f64, u32, u64, &str)> = None;
    for (index, (size, seed, input)) in cases.iter().enumerate() {
        progress(sink, state, json!({"phase":"Сравниваем время","tested":index,"total":s.count,"seed":seed.to_string()}));
        let previous = execute(&reference, input, None, s, b).map_err(|e| role_error("reference", e))?;
        let current = execute(&solution, input, None, s, b).map_err(|e| role_error("solution", e))?;
        rows.push(json!({"size":size,"seed":seed.to_string(),"currentMs":current.ms,"referenceMs":previous.ms,
            "currentVerdict":verdict(&current),"referenceVerdict":verdict(&previous)}));
        if slowest.is_none_or(|(ms, ..)| current.ms > ms) { slowest = Some((current.ms, *size, *seed, input)); }
    }
    let slowest = slowest.map(|(ms, size, seed, input)| json!({"ms":ms,"size":size,"seed":seed.to_string(),"input":input}));
    Ok(json!({"status":"benchmark","rows":rows,"slowest":slowest}))
}
fn array(text: &str, f: &Format) -> Option<Vec<i64>> {
    let mut tokens = text.split_whitespace();
    let n = tokens.next()?.parse::<usize>().ok()?;
    if n < f.min_n || n > 100000 {
        return None;
    }
    let values = tokens
        .map(str::parse::<i64>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if values.len() != n || values.iter().any(|x| *x < f.min_value || *x > f.max_value) {
        None
    } else {
        Some(values)
    }
}
fn array_text(v: &[i64]) -> String {
    format!(
        "{}\n{}\n",
        v.len(),
        v.iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(" ")
    )
}
fn acceptable(
    input: &str,
    f: &Format,
    validator: Option<&Prepared>,
    s: &Spec,
    b: &Budget,
) -> Result<bool, String> {
    if f.kind == "array" {
        return Ok(array(input, f).is_some());
    }
    let result = execute(validator.unwrap(), input, None, s, b)?;
    if result.reason.is_some() || !result.cleaned {
        return Err(format!("Валидатор: {}", verdict(&result)));
    }
    Ok(result.exit == Some(0))
}
fn shrink(
    s: &Spec,
    dir: &Path,
    b: &Budget,
    sink: &Sink,
    state: &Arc<Mutex<Value>>,
) -> Result<Value, String> {
    let (sol, reference, comparator) = prepare_pair(s, dir, b)?;
    let validator = s
        .validator
        .as_ref()
        .map(|p| prepare(p, dir.join("validator"), &s.limits, b, &[], false))
        .transpose()?;
    let compare = |input: &str| pair(&sol, &reference, comparator.as_ref(), input, s, b);
    let f = s.format.as_ref().unwrap();
    if !acceptable(&s.input, f, validator.as_ref(), s, b)? {
        return Err("Исходный тест не соответствует указанным ограничениям".into());
    }
    let (failure, mut details, mut expected) = compare(&s.input)?;
    if !matches!(
        failure.as_str(),
        "mismatch" | "runtime_error" | "timeout" | "output_limit"
    ) {
        return Err("Исходный тест не воспроизводит ошибку решения".into());
    }
    if !same_failure(&failure, &details, &compare(&s.input)?) {
        return Err("Ошибка нестабильна: повтор дал другой результат".into());
    }
    let mut best = s.input.clone();
    let mut attempts = 0;
    let mut stopped = "complete";
    // ddmin removes chunks; validators preserve arbitrary structured formats.
    let mut granularity = 2usize;
    let mut tokens = false;
    'outer: loop {
        let units: Vec<&str> = if f.kind == "array" {
            best.split_whitespace().skip(1).collect()
        } else if tokens {
            best.split_whitespace().collect()
        } else {
            best.split_inclusive('\n').collect()
        };
        let length = units.len();
        if length == 0 || (f.kind == "array" && length <= f.min_n) {
            break;
        }
        let chunk = units.len().div_ceil(granularity);
        let mut changed = false;
        for from in (0..units.len()).step_by(chunk.max(1)) {
            if attempts >= s.attempts {
                stopped = "attempts";
                break 'outer;
            }
            if b.ms(1).is_err() {
                stopped = if b.cancel.load(Ordering::SeqCst) {
                    "cancelled"
                } else {
                    "budget"
                };
                break 'outer;
            }
            let end = (from + chunk).min(length);
            let remaining = length - (end - from);
            if f.kind == "array" && remaining < f.min_n { continue; }
            let rest = units[..from].iter().chain(&units[end..]).copied().collect::<Vec<_>>();
            let candidate = if f.kind == "array" {
                format!("{}\n{}\n", remaining, rest.join(" "))
            } else if tokens {
                rest.join(" ") + "\n"
            } else {
                rest.concat()
            };
            if candidate.len() >= best.len() {
                continue;
            }
            attempts += 1;
            let trial = (|| -> Result<Option<(Value, Option<String>)>, String> {
                if !acceptable(&candidate, f, validator.as_ref(), s, b)? {
                    return Ok(None);
                }
                let (kind, d, e) = compare(&candidate)?;
                if kind == failure && same_failure(&kind, &d, &compare(&candidate)?) {
                    Ok(Some((d, e)))
                } else {
                    Ok(None)
                }
            })();
            match trial {
                Ok(Some((d, e))) => {
                    best = candidate;
                    details = d;
                    expected = e;
                    changed = true;
                    progress(
                        sink,
                        state,
                        json!({"phase":"Уменьшение","attempts":attempts,"bytes":best.len(),"initialBytes":s.input.len()}),
                    );
                    break;
                }
                Ok(None) => {}
                Err(e) if e == "budget" || e == "cancelled" => {
                    stopped = if e == "budget" { "budget" } else { "cancelled" };
                    break 'outer;
                }
                Err(e) => return Err(e),
            }
        }
        if changed {
            granularity = granularity.saturating_sub(1).max(2)
        } else if granularity >= length {
            if f.kind == "validator" && !tokens {
                tokens = true;
                granularity = 2;
                continue;
            }
            break;
        } else {
            granularity = (granularity * 2).min(length)
        }
    }
    // Numeric simplification is monotone in (byte length, absolute magnitudes).
    if f.kind == "array" && stopped == "complete" {
        let mut values = array(&best, f).unwrap();
        'values: for i in 0..values.len() {
            let mut near = 0_i64.clamp(f.min_value, f.max_value);
            let mut value = near;
            while value != values[i] {
                if attempts >= s.attempts {
                    stopped = "attempts";
                    break 'values;
                }
                if b.ms(1).is_err() {
                    stopped = if b.cancel.load(Ordering::SeqCst) {
                        "cancelled"
                    } else {
                        "budget"
                    };
                    break 'values;
                }
                let old = values[i];
                values[i] = value;
                let candidate = array_text(&values);
                if candidate.len() > best.len() {
                    values[i] = old;
                    break;
                }
                attempts += 1;
                let result = (|| -> Result<Option<(Value, Option<String>)>, String> {
                    let (k, d, e) = compare(&candidate)?;
                    if k == failure && same_failure(&k, &d, &compare(&candidate)?) {
                        Ok(Some((d, e)))
                    } else {
                        Ok(None)
                    }
                })();
                match result {
                    Ok(Some((d, e))) => {
                        best = candidate;
                        details = d;
                        expected = e
                    }
                    Ok(None) => {
                        values[i] = old;
                        near = value;
                    }
                    Err(e) if e == "budget" || e == "cancelled" => {
                        values[i] = old;
                        stopped = if e == "budget" { "budget" } else { "cancelled" };
                        break 'values;
                    }
                    Err(e) => return Err(e),
                }
                let distance = i128::from(near) - i128::from(values[i]);
                if distance.abs() <= 1 { break; }
                value = (i128::from(values[i]) + distance / 2) as i64;
            }
        }
    }
    Ok(
        json!({"status":"counterexample","failure":failure,"seed":s.seed,"input":best,"expected":expected,"details":details,"attempts":attempts,"initialBytes":s.input.len(),"bytes":best.len(),"stopped":stopped,"reproducible":true,"minimality":"not claimed; bounded valid reductions only"}),
    )
}

#[derive(Clone)]
enum Input {
    Text(String),
    Eof,
}
pub struct Manager {
    data: PathBuf,
    gate: Gate,
    sink: Sink,
    state: Arc<Mutex<Value>>,
    worker: Mutex<Option<JoinHandle<()>>>,
    input: Arc<Mutex<Option<ConsoleInput>>>,
    cancel: Mutex<Option<Arc<AtomicBool>>>,
}
impl Manager {
    const RECEIPT_LIMIT: usize = 64 * 1024 * 1024;
    pub fn new(data: PathBuf, gate: Gate, sink: Sink) -> Self {
        #[cfg(windows)]
        no_crash_dialogs();
        let previous = crate::bounded_io::read(&data.join("lab/latest.json"), Self::RECEIPT_LIMIT, None)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .filter(|v| {
                v["active"] == false
                    && v["result"].is_object()
                    && serde_json::from_value::<Spec>(v["spec"].clone())
                        .ok()
                        .is_some_and(|s| validate(&s).is_ok() && v["id"] == s.id)
            })
            .unwrap_or(json!({"active":false,"id":null,"result":null}));
        Self {
            data,
            gate,
            sink,
            state: Arc::new(Mutex::new(previous)),
            worker: Mutex::new(None),
            input: Arc::new(Mutex::new(None)),
            cancel: Mutex::new(None),
        }
    }
    pub fn status(&self) -> Value {
        let state = self.state.lock().unwrap();
        if state["active"] == true {
            Value::Object(
                state
                    .as_object()
                    .unwrap()
                    .iter()
                    .filter(|(key, _)| key.as_str() != "spec")
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect(),
            )
        } else {
            state.clone()
        }
    }
    pub fn command(
        &self,
        action: &str,
        spec: Option<Spec>,
        id: Option<&str>,
        text: Option<String>,
    ) -> Result<Value, String> {
        match action {
            "status" => Ok(self.status()),
            "read" => {
                let id = id.filter(|id| product::safe_id(id)).ok_or("Неверный номер эксперимента")?;
                let dir = self.data.join("lab").join(id);
                if !fs::symlink_metadata(&dir).is_ok_and(|meta| plain_directory(&meta)) {
                    return Err("Архив эксперимента недоступен".into());
                }
                if fs::read(dir.join(".sportide-owned-lab")).ok().as_deref() != Some(b"sportide/lab/1") {
                    return Err("Архив эксперимента недоступен".into());
                }
                let bytes = crate::bounded_io::read(&dir.join("result.json"), Self::RECEIPT_LIMIT, None).map_err(|_| "Архив эксперимента недоступен")?;
                let value: Value = serde_json::from_slice(&bytes).map_err(|_| "Повреждён результат эксперимента")?;
                if value["id"] != id || value["active"] != false { return Err("Неверный результат эксперимента".into()); }
                Ok(value)
            }
            "start" => self.start(spec.ok_or("Нет параметров эксперимента")?),
            "input" => self.input(id.ok_or("Нет id консоли")?, Some(text.ok_or("Нет ввода")?)),
            "eof" => self.input(id.ok_or("Нет id консоли")?, None),
            "stop" => self.stop(id.ok_or("Нет id эксперимента")?),
            _ => Err("Неизвестная команда эксперимента".into()),
        }
    }
    pub fn start(&self, spec: Spec) -> Result<Value, String> {
        validate(&spec)?;
        let mut worker = self.worker.lock().map_err(|_| "Worker lock")?;
        if worker.is_some() && self.state.lock().unwrap()["active"] == true {
            return Err("Дождитесь завершения текущего эксперимента".into());
        }
        if let Some(w) = worker.take() {
            let _ = w.join();
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut gate = self.gate.lock().map_err(|_| "Run gate")?;
            if gate.is_some() {
                return Err("Уже выполняется другая программа".into());
            }
            *gate = Some(cancel.clone());
        }
        let dir = self.data.join("lab").join(&spec.id);
        let setup = (|| {
            fs::create_dir_all(dir.parent().unwrap()).map_err(|e| e.to_string())?;
            fs::create_dir(&dir).map_err(|_| "Этот эксперимент уже существует")?;
            storage::atomic_write(&dir.join(".sportide-owned-lab"), b"sportide/lab/1")?;
            storage::atomic_write(
                &dir.join("request.json"),
                &serde_json::to_vec(&spec).map_err(|e| e.to_string())?,
            )
        })();
        if let Err(e) = setup {
            *self.gate.lock().unwrap() = None;
            return Err(e);
        }
        let state = self.state.clone();
        let versions = json!({"solution":runner::hash(spec.solution.source.as_bytes()),"generator":spec.generator.as_ref().map(|p|runner::hash(p.source.as_bytes())),"reference":spec.reference.as_ref().map(|p|runner::hash(p.source.as_bytes())),"validator":spec.validator.as_ref().map(|p|runner::hash(p.source.as_bytes())),"comparator":spec.comparator.as_ref().map(|p|runner::hash(p.source.as_bytes()))});
        *state.lock().unwrap() = json!({"active":true,"id":spec.id,"kind":spec.kind,"spec":spec,"versions":versions,"progress":{"phase":"Подготовка"},"result":null});
        *self.cancel.lock().unwrap() = Some(cancel.clone());
        let gate = self.gate.clone();
        let sink = self.sink.clone();
        let input = self.input.clone();
        let data = self.data.clone();
        *worker = Some(thread::spawn(move || {
            let budget = Budget {
                start: Instant::now(),
                wall: spec.wall_ms,
                cancel: &cancel,
            };
            let result = match spec.kind.as_str() {
                "stress" => stress(&spec, &dir, &budget, &sink, &state),
                "hunt" => hunt(&spec, &dir, &budget, &sink, &state),
                "benchmark" => benchmark(&spec, &dir, &budget, &sink, &state),
                "shrink" => shrink(&spec, &dir, &budget, &sink, &state),
                "recheck" => recheck(&spec, &dir, &budget, &sink, &state),
                "diagnostic" => diagnostic(&spec, &dir, &budget, &sink, &state),
                "interactive" => interactive(&spec, &dir, &budget, &sink, &state),
                _ => live(&spec, &dir, &budget, &sink, &state, &input),
            };
            *input.lock().unwrap() = None;
            {
                let mut st = state.lock().unwrap();
                st["result"] = match result {
                    Ok(v) => v,
                    Err(e) => error_result(&e),
                };
                let mut receipt = st.clone();
                receipt["active"] = json!(false);
                receipt["elapsedMs"] = json!(budget.start.elapsed().as_millis());
                if let Err(e) = storage::atomic_write(
                    &dir.join("result.json"),
                    &serde_json::to_vec(&receipt).unwrap(),
                )
                .and_then(|_| {
                    storage::atomic_write(
                        &data.join("lab/latest.json"),
                        &serde_json::to_vec(&receipt).unwrap(),
                    )
                }) {
                    st["storageError"] = json!(e)
                }
            }
            let mut slot = gate.lock().unwrap();
            if slot.as_ref().is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
                *slot = None
            }
            drop(slot);
            prune(&data, &spec.id);
            state.lock().unwrap()["active"] = json!(false);
            sink(json!({"event":"workbench-change"}));
        }));
        Ok(self.status())
    }
    pub fn input(&self, id: &str, text: Option<String>) -> Result<Value, String> {
        if self.state.lock().unwrap()["id"] != id {
            return Err("Консоль уже изменилась".into());
        }
        if text.as_ref().is_some_and(|x| x.len() > 65536) {
            return Err("За один раз можно отправить до 64 КиБ".into());
        }
        let mut slot = self.input.lock().unwrap();
        let tx = slot
            .as_ref()
            .ok_or("Консоль ещё не готова или ввод уже закрыт")?;
        if tx.id!=id {return Err("Консоль уже изменилась".into());}
        let eof = text.is_none();
        tx.sender.try_send(text.map(Input::Text).unwrap_or(Input::Eof))
            .map_err(|_| "Дождитесь обработки предыдущего ввода")?;
        if eof {
            *slot = None
        }
        drop(slot);
        Ok(self.status())
    }
    pub fn stop(&self, id: &str) -> Result<Value, String> {
        if self.state.lock().unwrap()["id"] != id {
            return Err("Эксперимент уже изменился".into());
        }
        if let Some(c) = self.cancel.lock().unwrap().as_ref() {
            c.store(true, Ordering::SeqCst)
        }
        Ok(self.status())
    }
    pub fn shutdown(&self) {
        if let Some(c) = self.cancel.lock().unwrap().as_ref() {
            c.store(true, Ordering::SeqCst)
        }
        if let Some(w) = self.worker.lock().unwrap().take() {
            let _ = w.join();
        }
    }
}
impl Drop for Manager {
    fn drop(&mut self) {
        self.shutdown()
    }
}
#[cfg(windows)]
fn no_crash_dialogs() {
    // Per-process flags, inherited by children; no OS settings or registry changes.
    #[link(name = "kernel32")]
    extern "system" {
        fn SetErrorMode(mode: u32) -> u32;
    }
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        let flags = 0x0001 | 0x0002 | 0x8000;
        let previous = SetErrorMode(flags);
        SetErrorMode(previous | flags);
    });
}
fn plain_directory(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.is_dir() && meta.file_attributes() & 0x400 == 0
    }
    #[cfg(not(windows))]
    {
        meta.is_dir()
    }
}

fn prune(data: &Path, current: &str) {
    let base = data.join("lab");
    let Ok(entries) = fs::read_dir(&base) else {
        return;
    };
    let mut owned = vec![];
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !plain_directory(&meta)
            || path
                .file_name()
                .and_then(|x| x.to_str())
                .is_none_or(|x| !product::safe_id(x))
            || fs::read(path.join(".sportide-owned-lab")).ok().as_deref() != Some(b"sportide/lab/1")
        {
            continue;
        }
        owned.push((meta.modified().ok(), path));
    }
    owned.sort_by(|a, b| b.0.cmp(&a.0));
    let mut keep = usize::from(
        owned
            .iter()
            .any(|(_, p)| p.file_name().and_then(|x| x.to_str()) == Some(current)),
    );
    for (_, path) in owned {
        if path.file_name().and_then(|x| x.to_str()) == Some(current) {
            continue;
        }
        if keep < 5 {
            keep += 1;
            continue;
        }
        if path.file_name().and_then(|x| x.to_str()) != Some(current)
            && path.parent() == Some(base.as_path())
        {
            let _ = fs::remove_dir_all(path);
        }
    }
}

// Implementations below share the same containment and byte limits as ordinary runs.
fn probe(
    s: &Spec,
    dir: &Path,
    b: &Budget,
    name: &str,
    flags: &[&str],
    bad: &str,
    marker: Option<&str>,
) -> (bool, String) {
    let args = flags.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let mut p = s.solution.clone();
    p.name = name.into();
    p.source = "int main(){return 0;}\n".into();
    let attempt = (|| -> Result<(), String> {
        let good = prepare(
            &p,
            dir.join(format!("probe-{name}-good")),
            &s.limits,
            b,
            &args,
            false,
        )?;
        let good_result = execute(&good, "", None, s, b)?;
        if verdict(&good_result) != "executed" {
            return Err(format!("Корректный пример: {}, код {:?}.", verdict(&good_result), good_result.exit));
        }
        p.source = bad.into();
        let bad = prepare(
            &p,
            dir.join(format!("probe-{name}-bad")),
            &s.limits,
            b,
            &args,
            false,
        )?;
        let result = execute(&bad, "", None, s, b)?;
        let stderr = String::from_utf8_lossy(&result.err);
        if result.reason.is_none() && result.exit.is_some_and(|code| code != 0)
            && marker.is_none_or(|m| stderr.contains(m))
        {
            Ok(())
        } else {
            let detail: String = stderr.trim().chars().take(240).collect();
            Err(format!("Ошибочный пример: {}, код {:?}. {detail}", verdict(&result), result.exit))
        }
    })();
    match attempt {
        Ok(()) => (true, "Проверочный ошибочный пример обнаружен, корректный завершился успешно.".into()),
        Err(error) => (false, error),
    }
}
fn diagnostic_build(
    s: &Spec,
    dir: &Path,
    b: &Budget,
    sink: &Sink,
    state: &Arc<Mutex<Value>>,
) -> Result<(Prepared, Value), String> {
    progress(
        sink,
        state,
        json!({"phase":"Проверяем возможности компилятора"}),
    );
    let base = ["-O0", "-g", "-fno-omit-frame-pointer"];
    let asan_bad="#include <cstdlib>\nint main(){volatile int n=3; int* a=new int[1]; a[n]=7; return a[n];}\n";
    let ub_bad="#include <climits>\nint main(){volatile int x=INT_MAX; volatile int y=x+1; (void)y; return 0;}\n";
    let stl_bad =
        "#include <vector>\nint main(){std::vector<int> v(1); volatile int n=3; return v[n];}\n";
    let (asan, asan_detail) = probe(
        s,
        dir,
        b,
        "asan",
        &[base[0], base[1], base[2], "-fsanitize=address"],
        asan_bad,
        Some("AddressSanitizer"),
    );
    progress(
        sink,
        state,
        json!({"phase":"Проверяем неопределённое поведение","asan":asan}),
    );
    let (ubsan, ubsan_detail) = probe(
        s,
        dir,
        b,
        "ubsan",
        &[
            base[0],
            base[1],
            base[2],
            "-fsanitize=undefined",
            "-fno-sanitize-recover=all",
        ],
        ub_bad,
        Some("runtime error"),
    );
    let (trap, trap_detail) = if !ubsan {
        probe(
            s,
            dir,
            b,
            "ubtrap",
            &[
                base[0],
                base[1],
                base[2],
                "-fsanitize=undefined",
                "-fsanitize-undefined-trap-on-error",
            ],
            ub_bad,
            None,
        )
    } else {
        (
            false,
            "Подробная диагностика UBSan уже подтверждена.".into(),
        )
    };
    let (overflow_trap, overflow_detail) = if !ubsan && !trap {
        probe(s, dir, b, "overflow", &[base[0], base[1], base[2], "-ftrapv"], ub_bad, None)
    } else {
        (false, "Проверка переполнения уже подтверждена.".into())
    };
    let (stl, stl_detail) = probe(
        s,
        dir,
        b,
        "stl",
        &[
            base[0],
            base[1],
            base[2],
            "-D_GLIBCXX_DEBUG",
            "-D_GLIBCXX_ASSERTIONS",
        ],
        stl_bad,
        Some("Error:"),
    );
    let mut flags = base.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    flags.extend(["-Wall", "-Wextra", "-Wshadow", "-Wconversion"].map(str::to_string));
    if asan {
        flags.push("-fsanitize=address".into())
    }
    if ubsan {
        flags.extend(["-fsanitize=undefined", "-fno-sanitize-recover=all"].map(str::to_string))
    } else if trap {
        flags.extend(
            ["-fsanitize=undefined", "-fsanitize-undefined-trap-on-error"].map(str::to_string),
        )
    } else if overflow_trap {
        flags.push("-ftrapv".into());
    }
    if stl {
        flags.extend(["-D_GLIBCXX_DEBUG", "-D_GLIBCXX_ASSERTIONS"].map(str::to_string))
    }
    progress(
        sink,
        state,
        json!({"phase":"Диагностическая сборка","asan":asan,"ubsan":ubsan,"ubTrap":trap,"checkedStl":stl}),
    );
    let program = prepare(
        &s.solution,
        dir.join("diagnostic"),
        &s.limits,
        b,
        &flags,
        false,
    )?;
    let report = json!({"asan":asan,"ubsan":ubsan,"ubTrap":trap,"overflowTrap":overflow_trap,"checkedStl":stl,"flags":flags,
        "compileLog":program.compile_log,"probes":{"ASan":asan_detail,"UBSan":ubsan_detail,"UB traps":trap_detail,"Overflow trap":overflow_detail,"STL":stl_detail}});
    Ok((program, report))
}
fn diagnostic(
    s: &Spec, dir: &Path, b: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>,
) -> Result<Value, String> {
    let (program, mut report) = diagnostic_build(s, dir, b, sink, state)?;
    let mut rows = vec![];
    let mut captured = 0usize;
    let mut stopped = "complete";
    for (i, case) in s.cases.iter().enumerate() {
        progress(
            sink,
            state,
            json!({"phase":"Диагностический запуск","test":i+1,"total":s.cases.len()}),
        );
        let result = match execute(&program, &case.input, None, s, b) {
            Ok(p) => p,
            Err(e) if e == "budget" || e == "cancelled" => {
                stopped = if e == "budget" { "budget" } else { "cancelled" };
                break;
            }
            Err(e) => return Err(e),
        };
        captured += result.out.len() + result.err.len();
        if captured > 4 * 1024 * 1024 {
            return Err("Общий вывод диагностических примеров превысил 4 МиБ".into());
        }
        let mut r = row(&result);
        if verdict(&result) == "executed" && case.expected.is_some() {
            r["verdict"] =
                json!(
                    if runner::compare(&result.out, case.expected.as_deref(), &case.checker)?
                        .is_none()
                    {
                        "passed"
                    } else {
                        "mismatch"
                    }
                )
        }
        r["name"] = json!(case.name);
        rows.push(r);
    }
    report["status"] = json!("diagnostic");
    report["rows"] = json!(rows);
    report["total"] = json!(s.cases.len());
    report["stopped"] = json!(stopped);
    Ok(report)
}
struct ConsoleInput { id: String, sender: SyncSender<Input> }

fn interactive(s: &Spec, dir: &Path, budget: &Budget, sink: &Sink, state: &Arc<Mutex<Value>>) -> Result<Value, String> {
    progress(sink, state, json!({"phase":"Готовим решение и интерактор"}));
    let solution = prepare(&s.solution, dir.join("solution"), &s.limits, budget, &[], true)?;
    let interactor = prepare(s.reference.as_ref().ok_or("Выберите интерактор")?,
        dir.join("interactor"), &s.limits, budget, &[], true).map_err(|e| format!("Интерактор: {e}"))?;
    let input_file = interactor.dir.join("test.in");
    storage::atomic_write(&input_file, s.input.as_bytes())?;
    let mut args = interactor.args.clone();
    args.push(input_file.to_string_lossy().into_owned());
    let jobs = [runner::containment::Job::new()?, runner::containment::Job::new()?];
    let mut children = [
        jobs[0].spawn(&solution.exe, &solution.args, &solution.dir, Some(&solution.runtime))?,
        jobs[1].spawn(&interactor.exe, &args, &interactor.dir, Some(&interactor.runtime))?,
    ];
    let limit = s.limits.output_bytes;
    let idle = Duration::from_millis(s.limits.run_ms);
    let started = Instant::now();
    struct Transcript {
        events: Vec<(usize, Vec<u8>)>,
        count: usize,
        last: Instant,
        last_side: Option<usize>,
        overflow: bool,
    }
    let log = Arc::new(Mutex::new(Transcript {
        events: Vec::new(), count: 0, last: started, last_side: None, overflow: false,
    }));
    let mut pipes = Vec::new();
    let mut inputs = [children[0].stdin.take(), children[1].stdin.take()];
    for (side, child) in children.iter_mut().enumerate() {
        for is_error in [false, true] {
            let mut source = if is_error { child.stderr.take() } else { child.stdout.take() }.unwrap();
            let mut target = if is_error { None } else { inputs[1 - side].take() };
            let log = log.clone();
            pipes.push(thread::spawn(move || {
                let mut buf = [0; 4096];
                loop {
                    let Ok(n) = source.read(&mut buf) else { break; };
                    if n == 0 { break; }
                    let overflow = {
                        let mut log = log.lock().unwrap();
                        let remaining = limit.saturating_sub(log.count);
                        let take = n.min(remaining);
                        let stream = side + if is_error { 2 } else { 0 };
                        if take > 0 {
                            if let Some(last) = log.events.last_mut().filter(|last| last.0 == stream) {
                                last.1.extend_from_slice(&buf[..take]);
                            } else if log.events.len() < 4096 {
                                log.events.push((stream, buf[..take].to_vec()));
                            } else {
                                log.overflow = true;
                            }
                        }
                        log.count += take;
                        if !is_error { log.last = Instant::now(); log.last_side = Some(side); }
                        log.overflow |= n > remaining;
                        log.overflow
                    };
                    if overflow { break; }
                    if let Some(pipe) = &mut target {
                        if pipe.write_all(&buf[..n]).is_err() { target = None; }
                    }
                }
            }));
        }
    }
    progress(sink, state, json!({"phase":"Решение и интерактор запущены"}));
    let mut status = [None, None];
    let mut wait_error = None;
    let (reason, waiting) = loop {
        for (child, exit) in children.iter_mut().zip(&mut status) {
            if exit.is_none() {
                match child.try_wait() {
                    Ok(result) => *exit = result,
                    Err(error) => wait_error = Some(error),
                }
            }
        }
        if wait_error.is_some() { break ("error", None); }
        if budget.cancel.load(Ordering::SeqCst) { break ("cancelled", None); }
        if status.iter().all(Option::is_some) { break ("completed", None); }
        let (overflow, inactive, last_side) = {
            let log = log.lock().unwrap();
            (log.overflow, log.last.elapsed(), log.last_side)
        };
        if overflow { break ("output_limit", None); }
        if inactive >= idle {
            let waiting = if status[0].is_some() { Some("interactor") } else if status[1].is_some() { Some("solution") }
                else { last_side.map(|side| if side == 0 { "interactor" } else { "solution" }) };
            break ("timeout", waiting);
        }
        if budget.ms(1).is_err() { break ("budget", None); }
        thread::sleep(Duration::from_millis(5));
    };
    for job in &jobs { job.kill(); }
    for child in &mut children { let _ = child.wait(); }
    for pipe in pipes { let _ = pipe.join(); }
    for _ in 0..100 {
        if jobs.iter().all(|job| job.empty()) { break; }
        thread::sleep(Duration::from_millis(5));
    }
    let cleaned = jobs.iter().all(|job| job.empty());
    let log = log.lock().unwrap();
    let transcript = log.events.iter().map(|(stream, data)| json!({
        "side": (["solution", "interactor", "solution-stderr", "interactor-stderr"][*stream]),
        "text": String::from_utf8_lossy(data),
    })).collect::<Vec<_>>();
    let reason = if !cleaned { "cleanup_error" } else if log.overflow && reason == "completed" { "output_limit" } else { reason };
    Ok(json!({"status":"interactive","reason":reason,"solutionExit":status[0],"interactorExit":status[1],
        "waiting":waiting,"transcript":transcript,"error":wait_error,"elapsedMs":started.elapsed().as_millis()}))
}

fn live(
    s: &Spec,
    dir: &Path,
    b: &Budget,
    sink: &Sink,
    state: &Arc<Mutex<Value>>,
    input: &Arc<Mutex<Option<ConsoleInput>>>,
) -> Result<Value, String> {
    progress(sink, state, json!({"phase":"Подготовка программы"}));
    let p = prepare(&s.solution, dir.join("live"), &s.limits, b, &[], true)?;
    let job = runner::containment::Job::new()?;
    let mut child = job.spawn(&p.exe, &p.args, &p.dir, Some(&p.runtime))?;
    let pid = child.id();
    let (tx, rx) = mpsc::sync_channel(16);
    if s.input_from_field {
        // The writer receives the exact bytes, then closes stdin even for an empty field.
        tx.try_send(Input::Text(s.input.clone())).map_err(|e| e.to_string())?;
        tx.try_send(Input::Eof).map_err(|e| e.to_string())?;
    } else {
        *input.lock().unwrap() = Some(ConsoleInput{id:s.id.clone(),sender:tx});
    }
    let started = Instant::now();
    let done = Arc::new(AtomicBool::new(false));
    let writing_done = done.clone();
    let input_limit = Arc::new(AtomicBool::new(false));
    let writer_limit = input_limit.clone();
    let mut stdin = child.stdin.take().unwrap();
    let writer = thread::spawn(move || {
        let mut written = 0usize;
        while !writing_done.load(Ordering::SeqCst) {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Input::Text(text)) => {
                    written += text.len();
                    if written > 16 * 1024 * 1024 {
                        writer_limit.store(true, Ordering::SeqCst);
                        break;
                    }
                    if stdin
                        .write_all(text.as_bytes())
                        .and_then(|_| stdin.flush())
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(Input::Eof) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    });
    struct Capture {
        out: Vec<u8>,
        err: Vec<u8>,
        observed: usize,
        exceeded: bool,
    }
    let captured = Arc::new(Mutex::new(Capture {
        out: vec![],
        err: vec![],
        observed: 0,
        exceeded: false,
    }));
    let read =
        |mut pipe: Box<dyn Read + Send>, err: bool, cap: usize, captured: Arc<Mutex<Capture>>| {
            thread::spawn(move || {
                let mut buffer = [0u8; 4096];
                loop {
                    match pipe.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let mut c = captured.lock().unwrap();
                            c.observed = c.observed.saturating_add(n);
                            let remaining = cap.saturating_sub(c.out.len() + c.err.len());
                            let take = remaining.min(n);
                            if err {
                                c.err.extend_from_slice(&buffer[..take])
                            } else {
                                c.out.extend_from_slice(&buffer[..take])
                            }
                            if n > remaining {
                                c.exceeded = true
                            }
                        }
                    }
                }
            })
        };
    let out = read(
        Box::new(child.stdout.take().unwrap()),
        false,
        s.limits.output_bytes,
        captured.clone(),
    );
    let err = read(
        Box::new(child.stderr.take().unwrap()),
        true,
        s.limits.output_bytes,
        captured.clone(),
    );
    let mut reason = None;
    let mut sent = Instant::now() - Duration::from_secs(1);
    let mut last_observed = None;
    let status = loop {
        if sent.elapsed() >= Duration::from_millis(100) {
            let c = captured.lock().unwrap();
            if last_observed != Some(c.observed) {
                progress(
                    sink,
                    state,
                    json!({"phase":"Программа работает","pid":pid,"ready":!s.input_from_field,"stdout":String::from_utf8_lossy(&c.out),"stderr":String::from_utf8_lossy(&c.err),"elapsedMs":b.start.elapsed().as_millis()}),
                );
                last_observed = Some(c.observed);
            }
            sent = Instant::now()
        }
        if b.cancel.load(Ordering::SeqCst) {
            reason = Some("cancelled");
            job.kill();
            break child.wait()?;
        }
        if input_limit.load(Ordering::SeqCst) {
            reason = Some("input_limit");
            job.kill();
            break child.wait()?;
        }
        if captured.lock().unwrap().exceeded {
            reason = Some("output_limit");
            job.kill();
            break child.wait()?;
        }
        if b.start.elapsed().as_millis() >= s.wall_ms as u128
            || (s.input_from_field && started.elapsed().as_millis() >= s.limits.run_ms as u128)
        {
            reason = Some("timeout");
            job.kill();
            break child.wait()?;
        }
        if let Some(code) = child.try_wait()? {
            break code;
        }
        thread::sleep(Duration::from_millis(5));
    };
    job.kill();
    done.store(true, Ordering::SeqCst);
    *input.lock().unwrap() = None;
    let _ = writer.join();
    let _ = out.join();
    let _ = err.join();
    for _ in 0..100 {
        if job.empty() {
            break;
        }
        thread::sleep(Duration::from_millis(5))
    }
    let c = captured.lock().unwrap();
    let cleaned=job.empty();
    let reason=runner::completion_reason(reason.map(str::to_owned),c.exceeded,cleaned);
    Ok(
        json!({"status":"live","verdict":reason.as_deref().unwrap_or(if status==0{"executed"}else{"runtime_error"}),"stdout":String::from_utf8_lossy(&c.out),"stderr":String::from_utf8_lossy(&c.err),"stdoutUtf8":std::str::from_utf8(&c.out).is_ok(),"observedBytes":c.observed,"exitCode":status,"pid":pid,"cleaned":cleaned}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn input_is_bound_to_its_console_even_during_a_state_transition() {
        let m=Manager::new(temp(),Arc::new(Mutex::new(None)),Arc::new(|_|{}));
        *m.state.lock().unwrap()=json!({"active":true,"id":"old"});
        let(tx,rx)=mpsc::sync_channel(1);
        *m.input.lock().unwrap()=Some(ConsoleInput{id:"new".into(),sender:tx});
        assert!(m.input("old",Some("wrong console".into())).is_err());
        assert!(rx.try_recv().is_err());
    }
    fn spec() -> Spec {
        let python = if cfg!(windows) { "C:\\python.exe" } else { "/usr/bin/python3" };
        serde_json::from_value(json!({"id":"fixture","kind":"stress","solution":{"name":"main.py","language":"python","source":"print(1)","tool":{"executable":python,"arguments":[]}},"generator":{"name":"gen.py","language":"python","source":"print(1)","tool":{"executable":python,"arguments":[]}},"reference":{"name":"brute.py","language":"python","source":"print(1)","tool":{"executable":python,"arguments":[]}},"validator":null,"seed":"1","count":10,"wallMs":1000,"limits":{"run_ms":100,"compile_ms":1000,"output_bytes":1024},"checker":{"mode":"tokens","absolute_epsilon":0.0,"relative_epsilon":0.0},"input":"","format":null,"attempts":20,"cases":[],"context":"fixture"})).unwrap()
    }
    #[test]
    #[cfg(target_os = "linux")]
    fn prepared_console_writes_exact_bytes_and_eof() {
        let directory = temp();
        let manager = Manager::new(directory.clone(), Arc::new(Mutex::new(None)), Arc::new(|_| {}));
        for (id, input, expected) in [
            ("prepared-text", "é\nlast", "c3a90a6c617374\n"),
            ("prepared-empty", "", "\n"),
        ] {
            let mut spec = spec();
            spec.id = id.into();
            spec.kind = "live".into();
            spec.generator = None;
            spec.reference = None;
            spec.input = input.into();
            spec.input_from_field = true;
            spec.solution.source = "import sys\nprint(sys.stdin.buffer.read().hex())".into();
            spec.wall_ms = 5_000;
            spec.limits.run_ms = 3_000;
            manager.start(spec).unwrap();
            assert!(manager.input(id, Some("extra".into())).is_err());
            let start = Instant::now();
            let result = loop {
                let state = manager.status();
                if state["active"] == false { break state["result"].clone(); }
                assert!(start.elapsed() < Duration::from_secs(6));
                thread::sleep(Duration::from_millis(10));
            };
            assert_eq!(result["verdict"], "executed", "{result}");
            assert_eq!(result["stdout"], expected);
            assert_eq!(result["cleaned"], true);
        }
        drop(manager);
        fs::remove_dir_all(directory).unwrap();
    }
    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "lab-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&p).unwrap();
        p
    }
    #[test]
    fn invalid_requests_never_grant_paths_or_accept_imprecise_seed_ranges() {
        let original = spec();
        assert!(validate(&original).is_ok());
        let mut s = original.clone();
        s.id = "../escape".into();
        assert!(validate(&s).is_err());
        s = original.clone();
        s.solution.tool.executable = "python.exe".into();
        assert!(validate(&s).is_err());
        s = original.clone();
        s.seed = u64::MAX.to_string();
        assert!(validate(&s).is_err());
        s.count = 1;
        assert!(validate(&s).is_ok());
        s = original.clone();
        s.kind = "shrink".into();
        assert!(validate(&s).is_err());
        s.format = Some(Format {
            kind: "validator".into(),
            min_n: 0,
            min_value: 0,
            max_value: 1,
        });
        assert!(validate(&s).is_err());
        s.validator = s.generator.clone();
        assert!(validate(&s).is_ok());
    }
    #[test]
    fn hunt_accepts_a_generator_without_an_oracle() {
        let mut s = spec();
        s.kind = "hunt".into();
        assert!(validate(&s).is_err());
        s.reference = None;
        assert!(validate(&s).is_ok());
        s.generator = None;
        assert!(validate(&s).is_err());
    }
    #[test]
    #[cfg(windows)]
    #[ignore = "requires both the local Python and GCC tools"]
    fn generated_hunt_finds_python_exception_and_cpp_overflow() {
        no_crash_dialogs();
        let compiler = |name: &str| {
            std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .map(|dir| dir.join(name))
                .find(|path| path.is_file() && !path.to_string_lossy().to_lowercase().contains("windowsapps"))
                .expect("installed local tool")
                .to_string_lossy().into_owned()
        };
        let python = compiler("python.exe");
        let mut s = spec();
        s.kind = "hunt".into();
        s.reference = None;
        s.seed = "1".into();
        s.count = 4;
        s.wall_ms = 60_000;
        s.limits.run_ms = 4000;
        s.limits.compile_ms = 12000;
        s.limits.output_bytes = 65536;
        let generator = s.generator.as_mut().unwrap();
        generator.source = "import sys\nprint(sys.argv[1])".into();
        generator.tool.executable = python.clone();
        s.solution.source = "n = int(input())\nassert n != 3\nprint(n)".into();
        s.solution.tool.executable = python;
        let cancel = AtomicBool::new(false);
        let sink: Sink = Arc::new(|_| {});
        let state = Arc::new(Mutex::new(json!({})));
        let run = |spec: &Spec| {
            let budget = Budget { start: Instant::now(), wall: spec.wall_ms, cancel: &cancel };
            let dir = temp();
            let result = hunt(spec, &dir, &budget, &sink, &state);
            fs::remove_dir_all(dir).unwrap();
            result.unwrap()
        };
        let result = run(&s);
        assert_eq!(result["failure"], "runtime_error");
        assert_eq!(result["seed"], "3");
        assert_eq!(result["tested"], 3);
        assert_eq!(result["reproducible"], true);
        assert!(result["expected"].is_null());
        assert!(result["details"]["solution"]["stderr"].as_str().unwrap().contains("AssertionError"));
        s.solution = Program {
            name: "main.cpp".into(), document_id: None, language: "cpp".into(),
            source: "#include <iostream>\n#include <climits>\nint main(){int n; std::cin>>n; volatile int x=n==3?INT_MAX:0; volatile int y=x+1; (void)y;}\n".into(),
            tool: Tool { executable: compiler("g++.exe"), arguments: vec!["-std=c++20".into()] },
        };
        let result = run(&s);
        assert!(["ubsan", "ubTrap", "overflowTrap"].iter().any(|check| result["instrumentation"][*check] == true), "{result}");
        assert_eq!(result["failure"], "runtime_error", "{result}");
        assert_eq!(result["seed"], "3", "{result}");
        assert_eq!(result["reproducible"], true, "{result}");
        println!("Python exception and C++ overflow reproduced on seed 3. Flags: {}", result["instrumentation"]["flags"]);
    }
    #[test]
    fn array_reduction_format_retains_count_bounds_and_rejects_malformed_tests() {
        let f = Format {
            kind: "array".into(),
            min_n: 1,
            min_value: -3,
            max_value: 5,
        };
        assert_eq!(array("3\r\n-3 0 5\r\n", &f), Some(vec![-3, 0, 5]));
        for text in [
            "0\n",
            "3\n1 2\n",
            "1\n6\n",
            "1\n1.5\n",
            "-1\n",
            "1\n9223372036854775808\n",
        ] {
            assert!(array(text, &f).is_none(), "{text}");
        }
        assert_eq!(array(&array_text(&[-3, 5]), &f), Some(vec![-3, 5]));
    }
    #[test]
    fn custom_snippets_are_optional_per_language_and_malformed_profiles_cannot_replace_good_data() {
        let fixture = product::session_fixture();
        let mut profile = fixture["session"].clone();
        profile["settings"]["snippets"] = json!({"cpp":[{"prefix":"dsu","description":"🐍","body":"struct ${name} { ${} };"}],"python":[]});
        let dir = temp();
        product::write_session(&dir, &profile).unwrap();
        let original = fs::read(dir.join("session.json")).unwrap();
        let value = profile["settings"]["snippets"]["cpp"][0].clone();
        profile["settings"]["snippets"]["cpp"]
            .as_array_mut()
            .unwrap()
            .push(value);
        assert!(product::write_session(&dir, &profile).is_err());
        assert_eq!(fs::read(dir.join("session.json")).unwrap(), original);
        assert!(!valid_snippets(
            &json!({"cpp":[{"prefix":"x;calc","description":"","body":"a"}],"python":[]})
        ));
        assert!(!valid_snippets(&json!({"cpp":[],"python":[],"other":[]})));
    }
    #[test]
    fn a_shared_run_gate_rejects_experiments_without_creating_private_files() {
        let data = temp();
        let gate = Arc::new(Mutex::new(Some(Arc::new(AtomicBool::new(false)))));
        let m = Manager::new(data.clone(), gate, Arc::new(|_| {}));
        assert!(m.start(spec()).is_err());
        assert!(!data.join("lab").exists());
        assert!(m.input("stale", Some("x".into())).is_err());
        assert!(m.stop("stale").is_err());
    }
    #[test]
    fn retention_removes_only_marked_direct_experiment_directories() {
        let data = temp();
        fs::create_dir_all(data.join("lab/keep")).unwrap();
        fs::write(data.join("lab/keep/user.txt"), b"keep").unwrap();
        for i in 0..9 {
            let dir = data.join("lab").join(format!("lab-{i}"));
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join(".sportide-owned-lab"), b"sportide/lab/1").unwrap();
        }
        prune(&data, "lab-8");
        assert_eq!(fs::read(data.join("lab/keep/user.txt")).unwrap(), b"keep");
        assert!(data.join("lab/lab-8").exists());
        assert!(fs::read_dir(data.join("lab")).unwrap().count() <= 7);
    }
    #[test]
    fn corrupt_last_experiment_is_not_executed_or_rewritten_on_startup() {
        let data = temp();
        fs::create_dir(data.join("lab")).unwrap();
        let bad = br#"{"active":false,"id":"x","spec":"bad","result":{}}"#;
        fs::write(data.join("lab/latest.json"), bad).unwrap();
        let m = Manager::new(data.clone(), Arc::new(Mutex::new(None)), Arc::new(|_| {}));
        assert_eq!(m.status()["active"], false);
        assert!(m.status()["result"].is_null());
        assert_eq!(fs::read(data.join("lab/latest.json")).unwrap(), bad);
    }
}
