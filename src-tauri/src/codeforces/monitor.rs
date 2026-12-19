use super::{api, api_request, contest_id};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PAGE_SIZE: usize = 50;
const STANDINGS_TTL: Duration = Duration::from_secs(45);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorRequest {
    contest: String,
    view: View,
    page: u32,
    #[serde(default)]
    query: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum View {
    Standings,
    Submissions,
    Hacks,
    Rating,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Contest {
    id: u64,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    phase: String,
    frozen: bool,
    start_time_seconds: Option<u64>,
    duration_seconds: u64,
}

#[derive(Deserialize, Serialize)]
struct Problem {
    index: String,
    name: String,
    points: Option<f64>,
    rating: Option<u32>,
}

#[derive(Deserialize, Serialize)]
struct Member {
    handle: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Party {
    members: Vec<Member>,
    team_name: Option<String>,
    participant_type: String,
}

impl Party {
    fn matches(&self, query: &str) -> bool {
        self.team_name.as_ref().is_some_and(|name| name.to_lowercase().contains(query))
            || self.members.iter().any(|member| member.handle.to_lowercase().contains(query))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProblemResult {
    points: f64,
    rejected_attempt_count: u32,
    #[serde(rename = "type")]
    kind: ResultKind,
    best_submission_time_seconds: Option<u64>,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum ResultKind {
    Final,
    Preliminary,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    rank: u32,
    party: Party,
    points: f64,
    penalty: u64,
    successful_hack_count: u32,
    unsuccessful_hack_count: u32,
    problem_results: Vec<ProblemResult>,
}

#[derive(Deserialize)]
struct Standings {
    contest: Contest,
    problems: Vec<Problem>,
    rows: Vec<Row>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProblemCounts {
    final_results: u32,
    preliminary_results: u32,
    full_scores: u32,
    participants_with_attempts: u32,
    rejected_attempts: u64,
}

struct Snapshot {
    standings: Standings,
    counts: Vec<ProblemCounts>,
    received_at: Instant,
    updated_at: u64,
}

impl Snapshot {
    fn new(standings: Standings, contest: &str) -> Result<Self, String> {
        if contest.parse::<u64>().ok() != Some(standings.contest.id)
            || standings.problems.len() > 128
            || standings.rows.iter().any(|row| row.problem_results.len() != standings.problems.len())
        {
            return Err("Codeforces вернул несогласованную таблицу раунда.".into());
        }
        let mut counts: Vec<ProblemCounts> = standings.problems.iter().map(|_| ProblemCounts::default()).collect();
        for row in &standings.rows {
            for ((count, problem), result) in counts.iter_mut().zip(&standings.problems).zip(&row.problem_results) {
                count.rejected_attempts += u64::from(result.rejected_attempt_count);
                if result.points > 0.0 || result.rejected_attempt_count > 0 || result.best_submission_time_seconds.is_some() {
                    count.participants_with_attempts += 1;
                }
                if result.points <= 0.0 { continue; }
                if result.kind == ResultKind::Final {
                    count.final_results += 1;
                    if problem.points.is_some_and(|max| max > 0.0 && result.points >= max) {
                        count.full_scores += 1;
                    }
                } else {
                    count.preliminary_results += 1;
                }
            }
        }
        Ok(Self {
            standings,
            counts,
            received_at: Instant::now(),
            updated_at: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs(),
        })
    }

    fn page(&self, query: &str, page: usize) -> Value {
        let mut matched = 0;
        let mut rows = Vec::with_capacity(PAGE_SIZE);
        for row in &self.standings.rows {
            if !query.is_empty() && !row.party.matches(query) { continue; }
            if (page * PAGE_SIZE..(page + 1) * PAGE_SIZE).contains(&matched) {
                rows.push(row);
            }
            matched += 1;
        }
        json!({
            "contest": self.standings.contest, "problems": self.standings.problems,
            "counts": self.counts, "participants": self.standings.rows.len(), "matched": matched,
            "rows": rows, "updatedAt": self.updated_at, "hasMore": matched > (page + 1) * PAGE_SIZE
        })
    }
}

fn standings(contest: &str) -> Result<Arc<Snapshot>, String> {
    // Keep one typed ranklist and reuse it for all pages and searches.
    static CACHE: Mutex<Option<Arc<Snapshot>>> = Mutex::new(None);
    let mut cache = CACHE.lock().map_err(|_| "Кэш монитора Codeforces недоступен.")?;
    let contest_id = contest.parse::<u64>().map_err(|_| "Неверный номер раунда.")?;
    if let Some(current) = cache.as_ref().filter(|entry|
        entry.standings.contest.id == contest_id && entry.received_at.elapsed() < STANDINGS_TTL)
    {
        return Ok(current.clone());
    }
    // Codeforces only permits contestId on public regular-contest requests.
    let path = format!("/api/contest.standings?contestId={contest}");
    let fresh = Arc::new(Snapshot::new(api_request(&path, 96 * 1024 * 1024)?, contest)?);
    *cache = Some(fresh.clone());
    Ok(fresh)
}

pub(super) fn legacy_standings(contest: &str) -> Result<Value, String> {
    let snapshot = standings(contest)?;
    Ok(json!(snapshot.standings.rows.iter().take(100).map(|row| {
        let members = row.party.members.iter().map(|member| member.handle.as_str()).collect::<Vec<_>>();
        json!({"rank":row.rank,"points":row.points,"name":members.join(", ")})
    }).collect::<Vec<_>>()))
}

fn page_array(rows: &Value, offset: usize, transform: impl Fn(&Value) -> Value) -> Result<Value, String> {
    let rows = rows.as_array().ok_or("Codeforces не вернул список.")?;
    let page = rows.iter().skip(offset).take(PAGE_SIZE).map(transform).collect::<Vec<_>>();
    Ok(json!({"rows":page,"hasMore":rows.len() > offset + PAGE_SIZE}))
}

fn party_label(value: &Value) -> String {
    if let Some(name) = value["teamName"].as_str() { return name.chars().take(150).collect(); }
    value["members"].as_array().map(|members| members.iter().take(8)
        .filter_map(|member| member["handle"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default()
}

pub fn contest_monitor(request: MonitorRequest) -> Result<Value, String> {
    let contest = &request.contest;
    if !contest_id(contest) || request.page > 20_000 || request.query.len() > 256 {
        return Err("Некорректный запрос монитора Codeforces.".into());
    }
    let page = request.page as usize;
    let offset = page * PAGE_SIZE;
    match request.view {
        View::Standings => Ok(standings(contest)?.page(&request.query.trim().to_lowercase(), page)),
        View::Submissions => {
            let path = format!("/api/contest.status?contestId={contest}&from={}&count={}", offset + 1, PAGE_SIZE + 1);
            page_array(api(&path, 768 * 1024, 15)?.as_ref(), 0, |row| json!({
                "id":row["id"], "time":row["creationTimeSeconds"], "index":row["problem"]["index"],
                "author":party_label(&row["author"]), "participantType":row["author"]["participantType"],
                "language":row["programmingLanguage"], "verdict":row["verdict"], "testset":row["testset"],
                "timeMs":row["timeConsumedMillis"], "memoryKb":row["memoryConsumedBytes"].as_u64().map(|size| size.div_ceil(1024)),
                "passedTests":row["passedTestCount"], "points":row["points"]
            }))
        }
        View::Hacks => {
            let path = format!("/api/contest.hacks?contestId={contest}");
            page_array(api(&path, 8 * 1024 * 1024, 45)?.as_ref(), offset, |row| json!({
                "time":row["creationTimeSeconds"], "index":row["problem"]["index"],
                "hacker":party_label(&row["hacker"]), "defender":party_label(&row["defender"]), "verdict":row["verdict"]
            }))
        }
        View::Rating => {
            let path = format!("/api/contest.ratingChanges?contestId={contest}");
            page_array(api(&path, 12 * 1024 * 1024, 300)?.as_ref(), offset, |row| json!({
                "rank":row["rank"], "handle":row["handle"], "oldRating":row["oldRating"], "newRating":row["newRating"]
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Standings {
        let rows: Vec<_> = (1..=102).map(|rank| {
            let (points, kind, rejected) = match rank {
                1 => (100.0, "FINAL", 0),
                2 => (25.0, "FINAL", 2),
                101 => (50.0, "PRELIMINARY", 1),
                102 => (0.0, "FINAL", 3),
                _ => (0.0, "FINAL", 0),
            };
            json!({
                "rank": rank, "points": points, "penalty": 0, "successfulHackCount": 0,
                "unsuccessfulHackCount": 0, "party": {
                    "members": [{"handle":format!("player_{rank}")}], "participantType":"CONTESTANT",
                    "teamName":if rank == 101 { Some("Маяк") } else { None }
                },
                "problemResults": [{"points":points,"type":kind,"rejectedAttemptCount":rejected}]
            })
        }).collect();
        serde_json::from_value(json!({
            "contest":{"id":566,"name":"Example","type":"IOI","phase":"CODING","frozen":true,"durationSeconds":7200},
            "problems":[{"index":"A","name":"Example problem","points":100}],
            "rows":rows
        })).unwrap()
    }

    #[test]
    fn full_ranklist_counts_distinguish_provisional_final_and_full_scores() {
        let snapshot = Snapshot::new(fixture(), "566").unwrap();
        let page = snapshot.page("", 2);
        assert_eq!(page["participants"], 102);
        assert_eq!(page["rows"].as_array().unwrap().len(), 2);
        assert_eq!(page["rows"][0]["rank"], 101);
        assert_eq!(page["hasMore"], false);
        assert_eq!(page["counts"][0], json!({
            "finalResults":2,"preliminaryResults":1,"fullScores":1,
            "participantsWithAttempts":4,"rejectedAttempts":6
        }));
        let found = snapshot.page("маяк", 0);
        assert_eq!(found["matched"], 1);
        assert_eq!(found["rows"][0]["party"]["members"][0]["handle"], "player_101");
        assert_eq!(found["counts"], page["counts"]);
    }

    #[test]
    fn inconsistent_problem_columns_and_wrong_round_are_rejected() {
        let mut payload = fixture();
        payload.rows[0].problem_results.clear();
        assert!(Snapshot::new(payload, "566").is_err());
        assert!(Snapshot::new(fixture(), "567").is_err());
    }

    #[test]
    #[ignore = "requires the public Codeforces API"]
    fn public_round_monitor_reads_standings_and_feeds() {
        let ask = |contest, view, page| contest_monitor(MonitorRequest {
            contest: String::from(contest), view, page, query: String::new(),
        }).unwrap();
        let board = ask("566", View::Standings, 0);
        assert_eq!(board["contest"]["id"], 566);
        assert_eq!(board["counts"].as_array().unwrap().len(), board["problems"].as_array().unwrap().len());
        let later = ask("566", View::Standings, 2);
        assert_eq!(later["updatedAt"], board["updatedAt"]);
        assert!(later["rows"][0]["rank"].as_u64().unwrap() > 100);
        assert_eq!(later["counts"], board["counts"]);
        println!("566: {} ranked entries, {} problems", board["participants"], board["problems"].as_array().unwrap().len());
        for (view, name) in [(View::Submissions, "submissions"), (View::Hacks, "hacks"), (View::Rating, "rating")] {
            std::thread::sleep(Duration::from_millis(2100));
            let result = ask("566", view, 0);
            println!("566: {} {name} on page 1", result["rows"].as_array().unwrap().len());
        }
        std::thread::sleep(Duration::from_millis(2100));
        let large = ask("1979", View::Standings, 0);
        assert!(large["participants"].as_u64().unwrap() > 1000);
        println!("1979: {} ranked entries, {} problems", large["participants"], large["problems"].as_array().unwrap().len());
    }
}
