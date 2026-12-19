use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::{Path, PathBuf}, sync::Mutex, time::{Duration, Instant}};
use url::Url;

mod monitor;
pub use monitor::{MonitorRequest, contest_monitor};

const MAX_HTML: usize = 512 * 1024;
const MAX_IMAGES: usize = 2 * 1024 * 1024;
const MAX_STATEMENT: usize = 2 * MAX_HTML + MAX_IMAGES + 64 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Figure {
    pub url: String,
    pub data: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Statement {
    pub html: String,
    #[serde(default)]
    pub images: Vec<Figure>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(rename = "imageCount")]
    pub image_count: Option<usize>,
}

pub fn valid_statement(statement: &Statement) -> bool {
    statement.html.len() <= MAX_HTML
        && statement.html.contains("problem-statement")
        && statement.images.len() <= 32
        && statement.image_count.is_none_or(|n| (statement.images.len()..=32).contains(&n))
        && statement.images.iter().map(|image| image.data.len()).sum::<usize>() <= MAX_IMAGES
        && statement.images.iter().all(|image| {
            image.url.len() <= 2048
                && Url::parse(&image.url).is_ok_and(|url| url.scheme() == "https")
                && ["png", "jpeg", "gif", "webp"].iter().any(|kind| {
                    image.data.strip_prefix(&format!("data:image/{kind};base64,")).is_some_and(|data| {
                        !data.is_empty() && data.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
                    })
                })
        })
}

fn token(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn contest_id(value: &str) -> bool {
    value.parse::<u32>().is_ok_and(|id| id > 0) && value.bytes().all(|b| b.is_ascii_digit())
}

fn problem_url(source: &str) -> Result<Url, String> {
    let url = Url::parse(&crate::companion::canonical_url(source)?).map_err(|_| "Некорректная ссылка Codeforces")?;
    let parts: Vec<_> = url.path_segments().into_iter().flatten().collect();
    let valid = match parts.as_slice() {
        ["contest" | "gym", id, "problem", index] => contest_id(id) && token(index, 12),
        ["group", group, "contest", id, "problem", index] => {
            token(group, 32) && contest_id(id) && token(index, 12)
        }
        _ => false,
    };
    if !valid || url.scheme() != "https" || url.host_str() != Some("codeforces.com") || url.port().is_some() {
        return Err("Нужна ссылка на задачу Codeforces.".into());
    }
    Ok(url)
}

fn cache_path(profile: &Path, url: &Url) -> PathBuf {
    let key = if url.host_str() == Some("atcoder.jp") { url.as_str() } else { url.path() };
    profile.join("codeforces-statements").join(format!("{}.json", crate::runner::hash(key.as_bytes())))
}

fn statement_url(source: &str) -> Result<Url, String> {
    if atcoder_problem(source) {
        return Url::parse(&crate::companion::canonical_url(source)?).map_err(|e| e.to_string());
    }
    problem_url(source)
}

pub fn atcoder_problem(source: &str) -> bool {
    let Ok(url) = Url::parse(source) else { return false; };
    if url.origin().ascii_serialization() != "https://atcoder.jp" || !url.username().is_empty() ||
        url.password().is_some() || url.query().is_some() || url.fragment().is_some() { return false; }
    let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
    let safe = |text: &str, max: usize, dash: bool| !text.is_empty() && text.len() <= max &&
        text.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || (dash && c == b'-'));
    matches!(parts.as_slice(), ["", "contests", contest, "tasks", task]
        if safe(contest, 64, true) && safe(task, 80, false))
}

pub fn cache_statement(profile: &Path, source: &str, statement: &Statement) -> Result<(), String> {
    let url = statement_url(source)?;
    if !valid_statement(statement) {
        return Err("Некорректное условие Codeforces.".into());
    }
    let bytes = serde_json::to_vec(statement).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_STATEMENT {
        return Err("Условие Codeforces слишком большое.".into());
    }
    crate::storage::atomic_write(&cache_path(profile, &url), &bytes)
}

pub fn valid_problem(source: &str) -> bool {
    problem_url(source).is_ok() || atcoder_problem(source)
}

pub fn valid_monitor_scope(source: &str) -> bool {
    let task = format!("{source}/problem/A");
    problem_url(&task).is_ok_and(|parsed| parsed.as_str() == task)
}

pub fn valid_import_url(source: &str) -> bool {
    if valid_problem(source) { return true; }
    let Ok(url) = Url::parse(source) else { return false; };
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() ||
        url.password().is_some() || url.query().is_some() || url.fragment().is_some() { return false; }
    let path = url.path().trim_end_matches('/');
    match url.host_str() {
        Some("codeforces.com") => {
            let scope = path.strip_suffix("/problems").unwrap_or(path);
            valid_problem(&format!("https://codeforces.com{scope}/problem/A"))
        }
        Some("atcoder.jp") => {
            let scope = path.strip_suffix("/tasks").unwrap_or(path);
            atcoder_problem(&format!("https://atcoder.jp{scope}/tasks/placeholder"))
        }
        _ => false,
    }
}

pub fn cached_statement(profile: &Path, source: &str) -> Option<Statement> {
    let url = statement_url(source).ok()?;
    let data = crate::bounded_io::read(&cache_path(profile, &url), MAX_STATEMENT, None).ok()?;
    let statement = serde_json::from_slice(&data).ok()?;
    valid_statement(&statement).then_some(statement)
}

pub fn keep_known_images(statement: &mut Statement, previous: Statement) {
    let total = statement.image_count.unwrap_or(statement.images.len());
    if total == statement.images.len() {
        return;
    }
    let mut size = statement.images.iter().map(|image| image.data.len()).sum::<usize>();
    for image in previous.images {
        if statement.images.len() >= total {
            break;
        }
        if size + image.data.len() <= MAX_IMAGES
            && !statement.images.iter().any(|saved| saved.url == image.url)
            && (statement.html.contains(&image.url) || statement.html.contains(&image.url.replace('&', "&amp;")))
        {
            size += image.data.len();
            statement.images.push(image);
        }
    }
}

pub fn statement(profile: &Path, source: &str) -> Result<Statement, String> {
    let url = statement_url(source)?;
    if let Some(statement) = cached_statement(profile, source) {
        return Ok(statement);
    }
    if url.host_str() == Some("atcoder.jp") {
        return Err("Импортируйте условие AtCoder через расширение belemde.".into());
    }
    let html = String::from_utf8(get(url.path(), MAX_HTML)?).map_err(|_| "Codeforces вернул неверную кодировку.")?;
    let statement = Statement { html, images: Vec::new(), image_count: None };
    if !valid_statement(&statement) {
        return Err("Codeforces не вернул условие задачи.".into());
    }
    Ok(statement)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    id: u64,
    index: String,
    verdict: Option<String>,
    testset: Option<String>,
    language: String,
    time_ms: Option<u64>,
    memory_kb: Option<u64>,
}

pub fn submissions(contest: &str, handle: &str, page: u32) -> Result<Vec<Submission>, String> {
    if !contest_id(contest) || !valid_handle(handle) || !(1..=2000).contains(&page) {
        return Err("Проверь номер контеста и ник Codeforces.".into());
    }
    let from = (page - 1) * 100 + 1;
    let path = format!("/api/contest.status?contestId={contest}&handle={handle}&from={from}&count=100");
    let result = api(&path, 768 * 1024, 10)?;
    let rows = result.as_array().ok_or("Codeforces не вернул список посылок.")?;
    Ok(rows.iter().filter_map(|row| {
        Some(Submission {
            id: row["id"].as_u64()?,
            index: row["problem"]["index"].as_str()?.to_owned(),
            verdict: row["verdict"].as_str().map(str::to_owned),
            testset: row["testset"].as_str().map(str::to_owned),
            language: row["programmingLanguage"].as_str().unwrap_or_default().to_owned(),
            time_ms: row["timeConsumedMillis"].as_u64(),
            memory_kb: row["memoryConsumedBytes"].as_u64().map(|bytes| bytes.div_ceil(1024)),
        })
    }).collect())
}

struct CachedApi {
    path: String,
    value: std::sync::Arc<Value>,
    at: Instant,
}

fn api_request<T: serde::de::DeserializeOwned>(path: &str, limit: usize) -> Result<T, String> {
    static LAST_API_CALL: Mutex<Option<Instant>> = Mutex::new(None);
    {
        let mut last = LAST_API_CALL.lock().map_err(|_| "API Codeforces занят.")?;
        if last.is_some_and(|when| when.elapsed() < Duration::from_secs(2)) {
            return Err("Codeforces просит подождать перед следующим обновлением.".into());
        }
        *last = Some(Instant::now());
    }
    #[derive(Deserialize)]
    struct Response<T> {
        status: String,
        comment: Option<String>,
        result: Option<T>,
    }
    let response: Response<T> = serde_json::from_slice(&get(path, limit)?)
        .map_err(|_| "Codeforces вернул неизвестный формат ответа.")?;
    if response.status != "OK" {
        let detail: String = response.comment.as_deref().unwrap_or("данные недоступны").chars().take(200).collect();
        return Err(format!("Codeforces · {detail}"));
    }
    response.result.ok_or_else(|| "Codeforces не вернул запрошенные данные.".into())
}

fn api(path: &str, limit: usize, ttl: u64) -> Result<std::sync::Arc<Value>, String> {
    static CACHE: Mutex<Vec<CachedApi>> = Mutex::new(Vec::new());
    let cache = CACHE.lock().map_err(|_| "Кэш Codeforces недоступен.")?;
    if let Some(hit) = cache.iter().find(|hit| hit.path == path && hit.at.elapsed() < Duration::from_secs(ttl)) {
        return Ok(hit.value.clone());
    }
    drop(cache);
    let value = std::sync::Arc::new(api_request::<Value>(path, limit)?);
    let mut cache = CACHE.lock().map_err(|_| "Кэш Codeforces недоступен.")?;
    cache.retain(|entry| entry.path != path && entry.at.elapsed() < Duration::from_secs(900));
    if cache.len() >= 12 { cache.remove(0); }
    cache.push(CachedApi { path: path.into(), value: value.clone(), at: Instant::now() });
    Ok(value)
}

pub fn public_round(contest: &str, standings: bool) -> Result<Value, String> {
    if !contest_id(contest) { return Err("Неверный номер раунда.".into()); }
    if standings {
        return monitor::legacy_standings(contest);
    }
    let rounds = api("/api/contest.list", 4 * 1024 * 1024, 300)?;
    let id = contest.parse::<u64>().map_err(|e| e.to_string())?;
    let round = rounds.as_array().and_then(|rows| rows.iter().find(|round| round["id"] == id))
        .ok_or("Раунд недоступен через публичный API.")?;
    Ok(serde_json::json!({"start":round["startTimeSeconds"],"duration":round["durationSeconds"],"phase":round["phase"]}))
}

pub fn catalog() -> Result<Value, String> {
    let result = api("/api/problemset.problems", 12 * 1024 * 1024, 900)?;
    let rows = result["problems"].as_array().ok_or("Каталог задач недоступен.")?;
    Ok(serde_json::json!(rows.iter().take(20000).filter_map(|row| {
        let contest = row["contestId"].as_u64()?;
        let key = row["index"].as_str().filter(|key| token(key, 12))?;
        Some(serde_json::json!({"url":format!("https://codeforces.com/contest/{contest}/problem/{key}"),
            "name":row["name"],"rating":row["rating"],"tags":row["tags"]}))
    }).collect::<Vec<_>>()))
}

pub fn virtual_round(contest: &str, handle: &str) -> Result<Value, String> {
    if !contest_id(contest) || !valid_handle(handle) { return Err("Проверьте раунд и аккаунт Codeforces.".into()); }
    let result = api(&format!("/api/contest.status?contestId={contest}&handle={handle}&from=1&count=100"), 768 * 1024, 10)?;
    let rows = result.as_array().ok_or("Codeforces не вернул список посылок.")?;
    let mut starts = std::collections::BTreeSet::new();
    for row in rows {
        if row["author"]["participantType"] != "VIRTUAL" ||
            !row["author"]["members"].as_array().is_some_and(|members| members.iter().any(|member|
                member["handle"].as_str().is_some_and(|name| name.eq_ignore_ascii_case(handle)))) { continue; }
        if let Some(start) = row["author"]["startTimeSeconds"].as_u64().or_else(||
            row["creationTimeSeconds"].as_u64()?.checked_sub(row["relativeTimeSeconds"].as_u64()?)) {
            if start > 0 { starts.insert(start); }
        }
    }
    Ok(serde_json::json!({"start":starts.last(),"handle":handle}))
}

pub fn valid_handle(value: &str) -> bool {
    !value.is_empty() && value.len() <= 24
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(windows)]
fn get(path: &str, limit: usize) -> Result<Vec<u8>, String> {
    use std::{ffi::c_void, io, ptr::{null, null_mut}};
    use windows_sys::Win32::Networking::WinHttp::*;

    struct Handle(*mut c_void);
    impl Handle {
        fn checked(raw: *mut c_void) -> Result<Self, String> {
            if raw.is_null() { Err(network_error()) } else { Ok(Self(raw)) }
        }
        fn option(&self, option: u32, value: u32) -> Result<(), String> {
            check(unsafe { WinHttpSetOption(self.0, option, (&value as *const u32).cast(), 4) })
        }
    }
    impl Drop for Handle {
        fn drop(&mut self) { unsafe { WinHttpCloseHandle(self.0); } }
    }
    fn network_error() -> String {
        format!("Не удалось получить данные Codeforces. {}", io::Error::last_os_error())
    }
    fn check(ok: i32) -> Result<(), String> {
        if ok == 0 { Err(network_error()) } else { Ok(()) }
    }
    let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let start = Instant::now();
    let session = Handle::checked(unsafe {
        WinHttpOpen(wide("belemde").as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0)
    })?;
    check(unsafe { WinHttpSetTimeouts(session.0, 4000, 4000, 4000, 6500) })?;
    let connection = Handle::checked(unsafe {
        WinHttpConnect(session.0, wide("codeforces.com").as_ptr(), 443, 0)
    })?;
    let request = Handle::checked(unsafe {
        WinHttpOpenRequest(connection.0, wide("GET").as_ptr(), wide(path).as_ptr(), null(), null(), null(), WINHTTP_FLAG_SECURE)
    })?;
    request.option(WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER)?;
    request.option(WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_COOKIES)?;
    request.option(WINHTTP_OPTION_AUTOLOGON_POLICY, WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH)?;
    check(unsafe { WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) })?;
    check(unsafe { WinHttpReceiveResponse(request.0, null_mut()) })?;
    let mut status = 0u32;
    let mut size = 4;
    check(unsafe {
        WinHttpQueryHeaders(request.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, null(), (&mut status as *mut u32).cast(), &mut size, null_mut())
    })?;
    if status != 200 {
        return Err(format!("Codeforces вернул HTTP {status}."));
    }
    let mut result = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        if start.elapsed() > Duration::from_secs(20) {
            return Err("Истекло время ответа Codeforces.".into());
        }
        let mut count = 0;
        check(unsafe { WinHttpReadData(request.0, buffer.as_mut_ptr().cast(), buffer.len() as u32, &mut count) })?;
        if count == 0 { return Ok(result); }
        if result.len() + count as usize > limit {
            return Err("Ответ Codeforces превышает допустимый размер.".into());
        }
        result.extend_from_slice(&buffer[..count as usize]);
    }
}

#[cfg(not(windows))]
fn get(_path: &str, _limit: usize) -> Result<Vec<u8>, String> {
    Err("Загрузка Codeforces доступна в Windows.".into())
}
