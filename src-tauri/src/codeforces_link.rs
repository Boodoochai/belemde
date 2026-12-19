//! Opt-in relay between belemde and one paired Chromium extension.
use crate::{codeforces, companion, runner, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{atomic::{AtomicBool, Ordering}, Condvar, Mutex, MutexGuard},
    time::{Duration, Instant},
};

const ONLINE_FOR: Duration = Duration::from_secs(38);
const WAIT: Duration = Duration::from_secs(15);
const DELIVERY_LIMIT: Duration = Duration::from_secs(65);
const JOURNAL_LIMIT: usize = 64 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
struct Pair {
    origin: String,
    digest: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind { Prepare, Submit, History, Import, Materials, Monitor }

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum MonitorView { Standings, Problems, Submissions, Hacks, Rating }

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MonitorQuery {
    view: MonitorView,
    #[serde(default)]
    unofficial: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<u32>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MonitorCell {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    submission: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tone: Option<MonitorTone>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum MonitorTone { Positive, Preliminary, Negative, Own }

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MonitorPage {
    view: MonitorView,
    page: u32,
    contest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remaining_seconds: Option<u32>,
    frozen: bool,
    columns: Vec<MonitorCell>,
    rows: Vec<Vec<MonitorCell>>,
    has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_rows: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    notice: Option<String>,
}

impl MonitorPage {
    fn valid(&self) -> bool {
        let valid_cell = |cell: &MonitorCell| cell.text.len() <= 720
            && cell.detail.as_ref().is_none_or(|value| value.len() <= 512)
            && cell.problem.as_deref().is_none_or(|value| value.len() <= 12 && index(value))
            && cell.submission.is_none_or(id_valid);
        (1..=2000).contains(&self.page)
            && self.contest.len() <= 720
            && self.phase.as_ref().is_none_or(|value| value.len() <= 360)
            && self.remaining_seconds.is_none_or(|value| value <= 30 * 24 * 3600)
            && self.notice.as_ref().is_none_or(|value| value.len() <= 1024)
            && (1..=128).contains(&self.columns.len())
            && self.columns.iter().all(valid_cell)
            && self.rows.len() <= 200
            && match (self.offset, self.total_rows) {
                (None, None) => true,
                (Some(offset), Some(total)) => offset <= 100000 && self.rows.len() <= 50
                    && (offset == 0 || offset < total) && offset + self.rows.len() <= total
                    && (total == 0 || !self.rows.is_empty()),
                _ => false,
            }
            && self.rows.iter().all(|row| row.len() == self.columns.len() && row.iter().all(valid_cell))
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    kind: Kind,
    url: String,
    language: Option<String>,
    source: Option<String>,
    program: Option<String>,
    account: Option<String>,
    page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    monitor: Option<MonitorQuery>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    urls: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    id: String,
    url: String,
    language: String,
    source: String,
    account: Option<String>,
    submission_id: Option<u64>,
    state: String,
    verdict: Option<String>,
    program: Option<String>,
    created_at: u64,
    #[serde(default)]
    delivered: bool,
}

impl Attempt {
    fn valid(&self) -> bool {
        self.id.len() == 32 && self.id.bytes().all(|b| b.is_ascii_hexdigit()) &&
            codeforces::valid_problem(&self.url) && matches!(self.language.as_str(), "cpp" | "python") &&
            self.source.len() <= 256 * 1024 && !self.source.trim().is_empty() &&
            self.account.as_deref().is_none_or(account_name) && self.submission_id.is_none_or(id_valid) &&
            matches!(self.state.as_str(), "queued" | "delivered" | "submitted" | "unknown" | "manual" | "error" | "dismissed")
    }
    fn complete(&mut self, outcome: &Outcome) {
        if let Some(account) = &outcome.account { self.account = Some(account.clone()); }
        if let Some(program) = &outcome.program { self.program = Some(program.clone()); }
        self.submission_id = outcome.submission_id.filter(|_| outcome.state == "ok" && self.account.is_some());
        self.state = match outcome.state.as_str() {
            "ok" if self.submission_id.is_some() => "submitted",
            "ok" | "unknown" => "unknown",
            "manual" => "manual",
            _ => "error",
        }.into();
    }
}

fn account_name(value: &str) -> bool {
    (1..=24).contains(&value.len())
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

fn program_id(value: &str) -> bool {
    (1..=8).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit())
}

fn index(value: &str) -> bool {
    (1..=80).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

impl Request {
    fn valid(&self) -> bool {
        if self.url.len() > 256 {
            return false;
        }
        if self.kind == Kind::Monitor {
            return codeforces::valid_monitor_scope(&self.url)
                && self.monitor.is_some_and(|query| (!query.unofficial || matches!(query.view, MonitorView::Standings | MonitorView::Problems))
                    && query.offset.is_none_or(|offset| offset <= 100000)
                    && (query.view != MonitorView::Problems || (self.page == Some(1) && query.offset.unwrap_or(0) == 0)))
                && self.page.is_some_and(|page| (1..=2000).contains(&page))
                && self.urls.is_empty() && self.language.is_none() && self.source.is_none()
                && self.program.is_none() && self.account.is_none();
        }
        if self.monitor.is_some() { return false; }
        if matches!(self.kind, Kind::Import | Kind::Materials) {
            let valid_urls = if self.kind == Kind::Materials {
                self.urls.first() == Some(&self.url) && self.urls.len() <= 128 &&
                    self.urls.iter().collect::<HashSet<_>>().len() == self.urls.len() &&
                    self.urls.iter().all(|url| url.len() <= 256 && codeforces::valid_problem(url) &&
                        companion::canonical_url(url).is_ok_and(|canonical| canonical == *url))
            } else {
                self.urls.is_empty()
            };
            return valid_urls && codeforces::valid_import_url(&self.url) && self.language.is_none() &&
                self.source.is_none() && self.program.is_none() && self.account.is_none() && self.page.is_none();
        }
        if !self.urls.is_empty() || !codeforces::valid_problem(&self.url) { return false; }
        let language = self.language.as_deref().is_some_and(|v| matches!(v, "cpp" | "python"));
        let account = self.account.as_deref().is_none_or(account_name);
        match self.kind {
            Kind::Prepare => language && self.source.is_none() && self.program.is_none() && self.account.is_none() && self.page.is_none(),
            Kind::History => self.language.is_none() && self.source.is_none() && self.program.is_none()
                && account && self.page.is_none_or(|page| (1..=2000).contains(&page)),
            Kind::Submit => language && account && self.program.as_deref().is_none_or(program_id) && self.page.is_none()
                && self.source.as_deref().is_some_and(|v| !v.trim().is_empty() && v.len() <= 256 * 1024),
            Kind::Import | Kind::Materials | Kind::Monitor => false,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Row {
    id: u64,
    index: String,
    verdict: Option<String>,
    label: String,
    language: String,
    time_ms: Option<u64>,
    memory_kb: Option<u64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Language { id: String, label: String }

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Outcome {
    state: String,
    message: Option<String>,
    account: Option<String>,
    submission_id: Option<u64>,
    #[serde(default)]
    program: Option<String>,
    next_page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    monitor: Option<MonitorPage>,
    #[serde(default)]
    languages: Vec<Language>,
    #[serde(default)]
    rows: Vec<Row>,
}

fn id_valid(id: u64) -> bool { (1..=9_007_199_254_740_991).contains(&id) }

impl Outcome {
    fn valid(&self) -> bool {
        matches!(self.state.as_str(), "ok" | "error" | "unknown" | "manual")
            && self.message.as_ref().is_none_or(|text| text.len() <= 1024)
            && self.account.as_deref().is_none_or(account_name)
            && self.submission_id.is_none_or(id_valid)
            && self.program.as_ref().is_none_or(|label| label.len() <= 160)
            && self.next_page.is_none_or(|page| (2..=2000).contains(&page))
            && self.monitor.as_ref().is_none_or(MonitorPage::valid)
            && self.languages.len() <= 40
            && self.languages.iter().all(|language| program_id(&language.id) && language.label.len() <= 160)
            && self.rows.len() <= 50
            && self.rows.iter().all(|row| id_valid(row.id) && index(&row.index)
                && row.verdict.as_ref().is_none_or(|v| v.len() <= 48)
                && row.label.len() <= 180 && row.language.len() <= 160)
    }
}

struct Job {
    id: String,
    kind: Kind,
    request: Option<Request>,
    materials: HashMap<String, bool>,
    scope: String,
    monitor: Option<(MonitorView, u32)>,
    until: Instant,
}

#[derive(Default)]
struct State {
    pair: Option<Pair>,
    code: Option<(String, Instant)>,
    seen: Option<Instant>,
    protocol: u64,
    job: Option<Job>,
    result: Value,
    waiting: bool,
    attempts: Vec<Attempt>,
    journal_error: Option<String>,
}

pub struct Link {
    path: PathBuf,
    journal: PathBuf,
    state: Mutex<State>,
    changed: Condvar,
}

fn random_hex(bytes: usize) -> Result<String, String> {
    let mut random = vec![0u8; bytes];
    getrandom::fill(&mut random).map_err(|_| "Система не выдала случайный ключ")?;
    let mut result = String::with_capacity(2 * bytes);
    for b in random {
        let _ = std::fmt::Write::write_fmt(&mut result, format_args!("{b:02x}"));
    }
    Ok(result)
}

fn authenticated(pair: &Pair, origin: &str, token: &str) -> bool {
    if pair.origin != origin || token.len() != 64 { return false; }
    runner::hash(token.as_bytes()).bytes().zip(pair.digest.bytes())
        .fold(0, |difference, (a, b)| difference | (a ^ b)) == 0
}

impl Link {
    pub fn new(path: PathBuf) -> Self {
        let pair = crate::bounded_io::read(&path, 1024, None).ok()
            .and_then(|bytes| serde_json::from_slice::<Option<Pair>>(&bytes).ok().flatten())
            .filter(|pair| pair.origin.starts_with("chrome-extension://")
                && pair.digest.len() == 64 && pair.digest.bytes().all(|b| b.is_ascii_hexdigit()));
        let journal = path.with_file_name("judge-submissions.json");
        let (attempts, journal_error) = if journal.exists() {
            match crate::bounded_io::read(&journal, JOURNAL_LIMIT, None)
                .ok().and_then(|bytes| serde_json::from_slice::<Vec<Attempt>>(&bytes).ok()) {
                Some(mut attempts) if attempts.iter().all(Attempt::valid) => {
                    for attempt in &mut attempts {
                        match attempt.state.as_str() {
                            "queued" => attempt.state = "error".into(),
                            "delivered" => attempt.state = "unknown".into(),
                            _ => {}
                        }
                    }
                    (attempts, None)
                }
                _ => (Vec::new(), Some("Журнал посылок не читается. Проверьте файл judge-submissions.json в профиле.".into())),
            }
        } else { (Vec::new(), None) };
        Self { path, journal, state: Mutex::new(State { pair, attempts, journal_error, ..State::default() }), changed: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn write_attempts(&self, state: &mut State, edit: impl FnOnce(&mut Vec<Attempt>)) -> Result<(), String> {
        if let Some(error) = &state.journal_error { return Err(error.clone()); }
        let mut attempts = state.attempts.clone();
        edit(&mut attempts);
        let bytes = serde_json::to_vec(&attempts).map_err(|e| e.to_string())?;
        if bytes.len() > JOURNAL_LIMIT {
            return Err("Журнал посылок превышает 64 МиБ. Сохраните его копию и очистите старые записи.".into());
        }
        storage::atomic_write(&self.journal, &bytes)?;
        state.attempts = attempts;
        Ok(())
    }

    fn expire(&self, state: &mut State) {
        if state.code.as_ref().is_some_and(|(_, until)| Instant::now() >= *until) {
            state.code = None;
        }
        if state.job.as_ref().is_some_and(|job| Instant::now() >= job.until) {
            let job = state.job.take().unwrap();
            let unknown = job.kind == Kind::Submit && job.request.is_none();
            if job.kind == Kind::Submit {
                let saved = self.write_attempts(state, |attempts| {
                    if let Some(attempt) = attempts.iter_mut().find(|a| a.id == job.id) {
                        attempt.state = if unknown { "unknown" } else { "error" }.into();
                    }
                });
                if saved.is_err() {
                    if let Some(attempt) = state.attempts.iter_mut().find(|a| a.id == job.id) {
                        attempt.state = "unknown".into();
                    }
                }
            }
            state.result = json!({"id":job.id,"outcome":{
                "state":if unknown {"unknown"} else {"error"},
                "message":if unknown {"Подтверждение потеряно. Проверьте посылки перед повторной отправкой."}
                    else {"Браузер не ответил вовремя."}
            }});
        }
    }

    fn snapshot(state: &State) -> Value {
        json!({
            "paired":state.pair.is_some(),
            "connected":state.seen.is_some_and(|time| time.elapsed() < ONLINE_FOR),
            "protocol":state.protocol,
            "code":state.code.as_ref().map(|(code, _)| code),
            "job":state.job.as_ref().map(|job|json!({
                "id":job.id,"delivered":job.request.is_none(),
                "saved":job.materials.values().filter(|saved| **saved).count(),
                "total":job.materials.len()
            })),
            "result":state.result
        })
    }

    pub fn command(&self, action: &str, request: Value) -> Result<Value, String> {
        let mut state = self.lock();
        self.expire(&mut state);
        match action {
            "status" => {}
            "materials-status" => {
                let urls = request["urls"].as_array().filter(|items| items.len() <= 128)
                    .ok_or("Некорректный список задач")?;
                let profile = self.path.parent().ok_or("Профиль недоступен")?;
                drop(state);
                let rows: Vec<_> = urls.iter().filter_map(|item| {
                    let url = item.as_str().filter(|url| url.len() <= 256)?;
                    let statement = codeforces::cached_statement(profile, url)?;
                    let saved = statement.images.len();
                    Some(json!({"url":url,"saved":saved,"total":statement.image_count.unwrap_or(saved)}))
                }).collect();
                return Ok(json!({"rows":rows}));
            }
            "attempts" => {
                let scope = request["scope"].as_str().ok_or("Нужна ссылка на раунд")?;
                if scope.len() > 256 { return Err("Некорректная ссылка на раунд".into()); }
                let prefix = format!("{scope}/");
                let rows: Vec<_> = state.attempts.iter().rev().filter(|a| a.url.starts_with(&prefix)).take(256)
                    .map(|a| json!({"id":a.id,"url":a.url,"language":a.language,"account":a.account,
                        "submissionId":a.submission_id,"state":a.state,"verdict":a.verdict,"program":a.program,"createdAt":a.created_at}))
                    .collect();
                return Ok(json!({"rows":rows,"error":state.journal_error}));
            }
            "attempt" => {
                let id = request["id"].as_str().ok_or("Нужен номер попытки")?;
                let row = state.attempts.iter().find(|a| a.id == id).ok_or("Снимок посылки недоступен")?;
                return serde_json::to_value(row).map_err(|e| e.to_string());
            }
            "dismiss-attempt" => {
                let id = request["id"].as_str().ok_or("Нужен номер попытки")?;
                if !state.attempts.iter().any(|a| a.id == id && a.state == "unknown") {
                    return Err("Попытка уже изменилась. Обновите историю.".into());
                }
                self.write_attempts(&mut state, |attempts| {
                    if let Some(row) = attempts.iter_mut().find(|a| a.id == id) { row.state = "dismissed".into(); }
                })?;
            }
            "pair" if state.job.is_none() => {
                state.code = Some((random_hex(16)?, Instant::now() + Duration::from_secs(300)));
            }
            "forget" if state.job.is_none() => {
                storage::atomic_write(&self.path, b"null")?;
                state.pair = None;
                state.code = None;
                state.seen = None;
                state.result = Value::Null;
                self.changed.notify_all();
            }
            "queue" => {
                if state.job.is_some() { return Err("Дождитесь ответа браузера.".into()); }
                if !state.seen.is_some_and(|time| time.elapsed() < ONLINE_FOR) {
                    return Err("Откройте вкладку подключения расширения belemde.".into());
                }
                let request = serde_json::from_value::<Request>(request)
                    .ok().filter(Request::valid).ok_or("Некорректный запрос Codeforces")?;
                if (request.kind == Kind::Import || codeforces::atcoder_problem(&request.url)) && state.protocol < 3 {
                    return Err("Обновите расширение belemde до 1.4.0.".into());
                }
                if request.kind == Kind::Materials && state.protocol < 4 {
                    return Err("Для догрузки материалов обновите расширение belemde до 1.4.1.".into());
                }
                if request.kind == Kind::Monitor && state.protocol < 6 {
                    return Err("Для монитора обновите расширение belemde до 1.6.0.".into());
                }
                let id = random_hex(16)?;
                if request.kind == Kind::Submit {
                    if state.attempts.iter().any(|row| row.url == request.url && row.state == "unknown" &&
                        row.account.as_ref().zip(request.account.as_ref()).is_none_or(|(a, b)| a.eq_ignore_ascii_case(b))) {
                        return Err("Для этой задачи есть неподтверждённая попытка. Сначала проверьте её в истории посылок.".into());
                    }
                    self.write_attempts(&mut state, |rows| rows.push(Attempt {
                        id: id.clone(), url: request.url.clone(), source: request.source.clone().unwrap(),
                        language: request.language.clone().unwrap(), account: request.account.clone(),
                        state: "queued".into(), submission_id: None, verdict: None, program: None,
                        created_at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default().as_millis() as u64,
                        delivered: false,
                    }))?;
                }
                state.result = Value::Null;
                let scope = request.url.rsplit_once('/').map(|(parent, _)| format!("{parent}/")).unwrap();
                let monitor = request.monitor.zip(request.page).map(|(query, page)| (query.view, page));
                state.job = Some(Job {
                    id, kind: request.kind,
                    materials: request.urls.iter().map(|url| (url.clone(), false)).collect(),
                    request: Some(request),
                    scope,
                    monitor,
                    until: Instant::now() + Duration::from_secs(22),
                });
                self.changed.notify_all();
            }
            "cancel" => {
                if state.job.as_ref().is_some_and(|job| job.request.is_some() && request["id"].as_str() == Some(&job.id)) {
                    let job = state.job.as_ref().unwrap();
                    if job.kind == Kind::Submit {
                        let id = job.id.clone();
                        self.write_attempts(&mut state, |rows| {
                            if let Some(attempt) = rows.iter_mut().find(|a| a.id == id) { attempt.state = "error".into(); }
                        })?;
                    }
                    state.job = None;
                    state.result = Value::Null;
                    self.changed.notify_all();
                } else { return Err("Запрос уже передан браузеру.".into()); }
            }
            _ => return Err("Действие недоступно во время запроса Codeforces.".into()),
        }
        Ok(Self::snapshot(&state))
    }

    pub fn pair(&self, origin: &str, value: &Value) -> Result<Value, String> {
        let mut state = self.lock();
        self.expire(&mut state);
        if state.job.is_some() || !state.code.as_ref().is_some_and(|(code, _)| value["code"].as_str() == Some(code)) {
            return Err("Код подключения неверен или истёк.".into());
        }
        let token = random_hex(32)?;
        let pair = Pair { origin: origin.to_owned(), digest: runner::hash(token.as_bytes()) };
        storage::atomic_write(&self.path, &serde_json::to_vec(&pair).map_err(|e| e.to_string())?)?;
        state.pair = Some(pair);
        state.seen = None;
        state.code = None;
        self.changed.notify_all();
        Ok(json!({"token":token}))
    }

    pub fn authorize(&self, origin: &str, token: &str) -> bool {
        self.lock().pair.as_ref().is_some_and(|pair| authenticated(pair, origin, token))
    }

    pub fn reserve(&self) -> bool {
        let mut state = self.lock();
        if state.waiting { return false; }
        state.waiting = true;
        true
    }

    pub fn release(&self) { self.lock().waiting = false; }

    pub fn wait(&self, origin: &str, token: &str, protocol: u64, stop: &AtomicBool, respond: impl FnOnce(u16, Value)) {
        let deadline = Instant::now() + WAIT;
        let mut state = self.lock();
        let (code, body) = loop {
            if !state.pair.as_ref().is_some_and(|pair| authenticated(pair, origin, token)) {
                break (403, json!({"error":"Подключение отозвано."}));
            }
            if stop.load(Ordering::SeqCst) { break (503, json!({"error":"Приёмник выключен."})); }
            state.seen = Some(Instant::now());
            state.protocol = protocol;
            self.expire(&mut state);
            if protocol < 6 && state.job.as_ref().is_some_and(|job| job.kind == Kind::Monitor && job.request.is_some()) {
                let job = state.job.take().unwrap();
                state.result = json!({"id":job.id,"outcome":{"state":"error",
                    "message":"Для монитора обновите расширение belemde до 1.6.0."}});
            }
            if let Some(job) = &state.job {
                if job.kind == Kind::Submit && job.request.is_some() {
                    let id = job.id.clone();
                    if let Err(error) = self.write_attempts(&mut state, |rows| {
                        if let Some(attempt) = rows.iter_mut().find(|a| a.id == id) {
                            attempt.state = "delivered".into();
                            attempt.delivered = true;
                        }
                    }) {
                        break (500, json!({"error":error}));
                    }
                }
            }
            if let Some(job) = &mut state.job {
                if let Some(request) = job.request.take() {
                    job.until = Instant::now() + if matches!(job.kind, Kind::Import | Kind::Materials) {
                        Duration::from_secs(900)
                    } else { DELIVERY_LIMIT };
                    let mut payload = json!(request);
                    if job.kind == Kind::Materials {
                        let profile = self.path.parent().unwrap_or_else(|| std::path::Path::new("."));
                        let known: HashMap<_, _> = request.urls.iter().filter_map(|url| {
                            let statement = codeforces::cached_statement(profile, url)?;
                            Some((url, statement.images.into_iter().map(|image| image.url).collect::<Vec<_>>()))
                        }).collect();
                        payload["knownImages"] = json!(known);
                    }
                    break (200, json!({"job":{"id":job.id,"request":payload}}));
                }
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() { break (200, json!({"job":null})); }
            state = self.changed.wait_timeout(state, remaining).unwrap_or_else(|error| error.into_inner()).0;
        };
        state.waiting = false;
        drop(state);
        respond(code, body);
    }

    pub fn save_materials(&self, origin: &str, token: &str, mut value: Value) -> Result<Value, String> {
        let mut state = self.lock();
        self.expire(&mut state);
        if !state.pair.as_ref().is_some_and(|pair| authenticated(pair, origin, token)) {
            return Err("Подключение отозвано.".into());
        }
        let job = state.job.as_mut().filter(|job| job.kind == Kind::Materials &&
            job.request.is_none() && value["id"].as_str() == Some(&job.id))
            .ok_or("Догрузка завершена или устарела.")?;
        let url = value["url"].as_str().ok_or("Нет ссылки на задачу")?.to_owned();
        let saved = job.materials.get_mut(&url).ok_or("Задача не входит в запрос догрузки")?;
        let mut statement = serde_json::from_value::<codeforces::Statement>(value["statement"].take())
            .ok().filter(codeforces::valid_statement).ok_or("Некорректное условие задачи")?;
        let profile = self.path.parent().ok_or("Профиль недоступен")?;
        if let Some(previous) = codeforces::cached_statement(profile, &url) {
            let downloaded = codeforces::Statement { html: String::new(),
                images: std::mem::take(&mut statement.images), image_count: None };
            codeforces::keep_known_images(&mut statement, previous);
            codeforces::keep_known_images(&mut statement, downloaded);
        }
        codeforces::cache_statement(profile, &url, &statement)?;
        *saved = true;
        state.seen = Some(Instant::now());
        Ok(json!({"saved":statement.images.len(),"total":statement.image_count.unwrap_or(statement.images.len())}))
    }

    pub fn finish(&self, origin: &str, token: &str, mut value: Value) -> Result<Value, String> {
        let mut state = self.lock();
        self.expire(&mut state);
        let outcome = serde_json::from_value::<Outcome>(value["outcome"].take())
            .ok().filter(Outcome::valid).ok_or("Некорректный ответ браузера")?;
        if !state.pair.as_ref().is_some_and(|pair| authenticated(pair, origin, token)) {
            return Err("Запрос завершён или устарел.".into());
        }
        if outcome.monitor.is_some() && !state.job.as_ref().is_some_and(|job|
            job.kind == Kind::Monitor && job.request.is_none() && value["id"].as_str() == Some(&job.id)) {
            return Err("Запрос монитора завершён или устарел.".into());
        }
        if !state.job.as_ref().is_some_and(|job| job.request.is_none() && value["id"].as_str() == Some(&job.id)) {
            let id = value["id"].as_str().unwrap_or("");
            let row = state.attempts.iter().find(|row| row.id == id && row.delivered)
                .ok_or("Запрос завершён или устарел.")?;
            if matches!(row.state.as_str(), "unknown" | "dismissed") && outcome.state == "ok" &&
                outcome.submission_id.is_some() && outcome.account.as_ref().is_some_and(|account|
                    row.account.as_ref().is_none_or(|expected| expected.eq_ignore_ascii_case(account))) {
                self.write_attempts(&mut state, |rows| {
                    if let Some(row) = rows.iter_mut().find(|row| row.id == id) {
                        row.complete(&outcome);
                        row.verdict = outcome.rows.iter().find(|entry| Some(entry.id) == row.submission_id)
                            .and_then(|entry| entry.verdict.clone());
                    }
                })?;
            }
            return Ok(json!({"status":"accepted"}));
        }
        let job = state.job.as_ref().unwrap();
        if job.kind == Kind::Monitor {
            if !matches!(outcome.state.as_str(), "ok" | "error")
                || !outcome.rows.is_empty() || !outcome.languages.is_empty() || outcome.submission_id.is_some()
                || outcome.program.is_some() || outcome.next_page.is_some()
                || (outcome.state == "ok") != outcome.monitor.is_some()
                || outcome.monitor.as_ref().is_some_and(|page| Some((page.view, page.page)) != job.monitor)
            {
                return Err("Некорректная страница монитора.".into());
            }
            let id = job.id.clone();
            state.job = None;
            state.seen = Some(Instant::now());
            state.result = json!({"id":id,"outcome":outcome});
            return Ok(json!({"status":"accepted"}));
        }
        let id = job.id.clone();
        let scope = job.scope.clone();
        let account_matches = |attempt: &Attempt| {
            attempt.url.starts_with(&scope) && outcome.account.as_ref().is_some_and(|account|
                attempt.account.as_ref().is_some_and(|name| name.eq_ignore_ascii_case(account)))
        };
        let update_verdicts = state.attempts.iter().filter(|attempt| account_matches(attempt))
            .any(|attempt| outcome.rows.iter().any(|row| Some(row.id) == attempt.submission_id && row.verdict != attempt.verdict));
        if job.kind == Kind::Submit || update_verdicts {
            self.write_attempts(&mut state, |attempts| {
                if let Some(attempt) = attempts.iter_mut().find(|a| a.id == id) { attempt.complete(&outcome); }
                for attempt in attempts.iter_mut().filter(|attempt| account_matches(attempt)) {
                    if let Some(row) = outcome.rows.iter().find(|row| Some(row.id) == attempt.submission_id) {
                        attempt.verdict = row.verdict.clone();
                    }
                }
            })?;
        }
        state.job = None;
        state.seen = Some(Instant::now());
        state.result = json!({"id":id,"outcome":outcome});
        Ok(json!({"status":"accepted"}))
    }

    pub fn stop(&self) {
        self.lock().seen = None;
        self.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn materials_job_persists_each_authorized_task_and_reuses_cached_figures() {
        let folder = runner::own_root().join(".tmp").join(format!("judge-materials-{}", random_hex(8).unwrap()));
        let pairing = folder.join("pair.json");
        let link = Link::new(pairing.clone());
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let code = link.command("pair", Value::Null).unwrap()["code"].clone();
        let token = link.pair(origin, &json!({"code":code})).unwrap()["token"].as_str().unwrap().to_owned();
        let first = "https://codeforces.com/contest/42/problem/A";
        let second = "https://atcoder.jp/contests/abc400/tasks/abc400_a";
        let known = "https://espresso.codeforces.com/known";
        let new = "https://espresso.codeforces.com/new";
        let html = format!(r#"<div class="problem-statement"><img src="{known}"><img src="{new}"></div>"#);
        let data = "data:image/png;base64,AA==";
        codeforces::cache_statement(&folder, first, &codeforces::Statement {
            html: html.clone(), images: vec![codeforces::Figure { url: known.into(), data: data.into() }],
            image_count: Some(2),
        }).unwrap();
        {
            let mut state = link.lock();
            state.seen = Some(Instant::now());
            state.protocol = 3;
        }
        let request = json!({"kind":"materials","url":first,"urls":[first,second]});
        assert!(link.command("queue", request.clone()).is_err());
        link.lock().protocol = 4;
        let id = link.command("queue", request).unwrap()["job"]["id"].clone();
        let receipt = |url| json!({"id":id,"url":url,
            "statement":{"html":html,"images":[{"url":new,"data":data}],"imageCount":2}});
        assert!(link.save_materials(origin, &token, receipt(first)).is_err());
        link.wait(origin, &token, 4, &AtomicBool::new(false), |status, body| {
            assert_eq!(status, 200);
            assert_eq!(body["job"]["request"]["urls"], json!([first,second]));
            assert_eq!(body["job"]["request"]["knownImages"][first], json!([known]));
        });
        assert!(link.save_materials(origin, &token, receipt("https://codeforces.com/contest/42/problem/B")).is_err());
        assert!(link.save_materials(origin, "wrong", receipt(first)).is_err());
        assert_eq!(link.save_materials(origin, &token, receipt(first)).unwrap(), json!({"saved":2,"total":2}));
        assert_eq!(link.command("status", Value::Null).unwrap()["job"]["saved"], 1);
        assert_eq!(link.save_materials(origin, &token, receipt(second)).unwrap(), json!({"saved":1,"total":2}));
        drop(link);
        let reopened = Link::new(pairing);
        let status = reopened.command("materials-status", json!({"urls":[first,second]})).unwrap();
        assert_eq!(status["rows"], json!([{"url":first,"saved":2,"total":2},{"url":second,"saved":1,"total":2}]));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn delivered_attempt_survives_restart_and_late_confirmation_without_requeue() {
        let folder = runner::own_root().join(".tmp").join(format!("judge-journal-{}", random_hex(8).unwrap()));
        let pairing = folder.join("pair.json");
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let first = Link::new(pairing.clone());
        let pairing_code = first.command("pair", Value::Null).unwrap()["code"].clone();
        let token = first.pair(origin, &json!({"code":pairing_code})).unwrap()["token"].as_str().unwrap().to_owned();
        {
            let mut state = first.lock();
            state.seen = Some(Instant::now());
            state.protocol = 3;
        }
        let url = "https://atcoder.jp/contests/abc400/tasks/abc400_a";
        let request = json!({"kind":"submit","url":url,"language":"python","source":"print(42)\n","account":"example"});
        let queued = first.command("queue", request.clone()).unwrap();
        let id = queued["job"]["id"].clone();
        first.wait(origin, &token, 3, &AtomicBool::new(false), |status, body| {
            assert_eq!(status, 200);
            assert_eq!(body["job"]["id"], id);
        });
        drop(first);
        let reopened = Link::new(pairing.clone());
        let read = || reopened.command("attempt", json!({"id":id})).unwrap();
        assert_eq!(read()["source"], "print(42)\n");
        assert_eq!(read()["state"], "unknown");
        {
            let mut state = reopened.lock();
            state.seen = Some(Instant::now());
            state.protocol = 3;
        }
        assert!(reopened.command("queue", request).is_err());
        let finish = json!({"id":id,"outcome":{"state":"ok","account":"example","submissionId":123,
            "rows":[{"id":123,"index":"abc400_a","verdict":"OK","label":"AC","language":"Python"}]}});
        reopened.finish(origin, &token, finish.clone()).unwrap();
        reopened.finish(origin, &token, finish).unwrap();
        assert_eq!(read()["submissionId"], 123);
        assert_eq!(read()["verdict"], "OK");
        assert_eq!(reopened.command("status", Value::Null).unwrap()["job"], Value::Null);
        drop(reopened);
        std::fs::remove_file(pairing).unwrap();
        std::fs::remove_file(folder.join("judge-submissions.json")).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }
}
