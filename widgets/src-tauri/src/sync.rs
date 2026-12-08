//! Reading Compass's synced state from the worker. Read-only by design: the only
//! action this app ever sends is `sync.get`, so it can never cause a sync clash or
//! overwrite anything Compass saved.

use serde_json::{Map, Value};
use std::io::Read;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub struct Fetched {
    pub rev: Option<u64>,
    pub updated_at: Option<String>,
    pub device: Option<String>,
    pub state: Option<Value>,
}

/// Only https, apart from a local worker (`wrangler dev`) for testing.
pub fn check_url(url: &str) -> Result<String, String> {
    let u = url.trim().trim_end_matches('/').to_string();
    let local = u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost");
    if !(u.starts_with("https://") || local) || u.len() < 12 || u.contains(char::is_whitespace) {
        return Err("That doesn't look like your worker URL. It starts with https://".into());
    }
    Ok(u)
}

pub fn host_of(url: &str) -> String {
    let rest = url.split("://").nth(1).unwrap_or(url);
    rest.split('/').next().unwrap_or(rest).to_string()
}

pub fn fetch(url: &str, secret: &str) -> Result<Fetched, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(25))
        .user_agent("compass-widgets/0.1")
        .build();
    let res = agent
        .post(url)
        .set("Content-Type", "application/json")
        .set("X-Compass-Secret", secret)
        .send_string(r#"{"action":"sync.get"}"#);

    let body = match res {
        Ok(r) => {
            let mut s = String::new();
            r.into_reader()
                .take(8_000_000)
                .read_to_string(&mut s)
                .map_err(|_| "The worker's answer was cut off.".to_string())?;
            s
        }
        Err(ureq::Error::Status(code, r)) => {
            let said = r
                .into_string()
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string));
            return Err(match code {
                401 => "Wrong passphrase.".into(),
                403 => "The worker refused this app (origin check).".into(),
                503 => said.unwrap_or_else(|| "Sync isn't set up on the worker.".into()),
                _ => match said {
                    Some(m) => format!("The worker said: {m}"),
                    None => format!("The worker answered {code}."),
                },
            });
        }
        Err(ureq::Error::Transport(t)) => {
            return Err(match t.kind() {
                ureq::ErrorKind::Dns | ureq::ErrorKind::ConnectionFailed => {
                    "Can't reach the worker (offline?).".into()
                }
                ureq::ErrorKind::InvalidUrl => "That URL isn't valid.".into(),
                _ => "Can't reach the worker.".into(),
            })
        }
    };

    let v: Value = serde_json::from_str(&body).map_err(|_| {
        "That URL answered, but not like the Compass worker. Check the address.".to_string()
    })?;
    if !v.is_object() || (v.get("state").is_none() && v.get("rev").is_none()) {
        return Err("That URL answered, but not like the Compass worker. Check the address.".into());
    }
    Ok(Fetched {
        rev: v.get("rev").and_then(Value::as_u64),
        updated_at: v.get("updatedAt").and_then(Value::as_str).map(str::to_string),
        device: v.get("device").and_then(Value::as_str).map(str::to_string),
        state: v.get("state").filter(|s| s.is_object()).map(trim),
    })
}

/// Keep only what the widgets draw, so the on-disk cache stays small and holds
/// as little as possible: the planner, Lectio, tasks, recent days, habits,
/// subjects, revision topics, past papers, milestones, the focus goal with half
/// a year of session lengths (date, minutes, subject: no titles) and recent
/// nutrition.
pub fn trim(state: &Value) -> Value {
    let cutoff = ymd_days_ago(14);
    let log_cutoff = ymd_days_ago(200);
    let mut out = Map::new();
    let Some(s) = state.as_object() else { return Value::Object(out) };

    for k in ["plan", "lectio", "tasks", "habits", "subjects", "rev", "papers", "predict", "ms"] {
        if let Some(v) = s.get(k) {
            out.insert(k.into(), v.clone());
        }
    }
    /* The Notion link's syllabus (chapters and their sections); not its
       deadline snapshots or settings. */
    if let Some(syl) = s.get("notion").and_then(|n| n.get("syl")) {
        let mut n = Map::new();
        n.insert("syl".into(), syl.clone());
        out.insert("notion".into(), Value::Object(n));
    }
    if let Some(Value::Object(days)) = s.get("days") {
        let kept: Map<String, Value> = days
            .iter()
            .filter(|(k, _)| k.as_str() >= cutoff.as_str())
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        out.insert("days".into(), Value::Object(kept));
    }
    if let Some(Value::Object(f)) = s.get("focus") {
        let mut fo = Map::new();
        for k in ["goal", "plan"] {
            if let Some(v) = f.get(k) {
                fo.insert(k.into(), v.clone());
            }
        }
        if let Some(Value::Array(log)) = f.get("log") {
            let kept: Vec<Value> = log
                .iter()
                .filter_map(Value::as_object)
                .filter(|x| x.get("d").and_then(Value::as_str).is_some_and(|d| d >= log_cutoff.as_str()))
                .map(|x| {
                    let mut o = Map::new();
                    for k in ["d", "m", "s"] {
                        if let Some(v) = x.get(k) {
                            o.insert(k.into(), v.clone());
                        }
                    }
                    Value::Object(o)
                })
                .collect();
            fo.insert("log".into(), Value::Array(kept));
        }
        out.insert("focus".into(), Value::Object(fo));
    }
    if let Some(Value::Object(n)) = s.get("nutri") {
        let mut no = Map::new();
        if let Some(g) = n.get("goals") {
            no.insert("goals".into(), g.clone());
        }
        if let Some(Value::Object(log)) = n.get("log") {
            let kept: Map<String, Value> = log
                .iter()
                .filter(|(k, _)| k.as_str() >= cutoff.as_str())
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            no.insert("log".into(), Value::Object(kept));
        }
        out.insert("nutri".into(), Value::Object(no));
    }
    Value::Object(out)
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// "YYYY-MM-DD", n days before today (UTC; a day either way doesn't matter here).
fn ymd_days_ago(n: i64) -> String {
    let days = (now_ms() / 86_400_000) as i64 - n;
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn trims_to_what_widgets_draw() {
        let today = super::ymd_days_ago(0);
        let s = json!({
            "plan": {"blocks": [1]}, "notes": ["x"], "chats": ["y"], "rev": [1], "papers": [2],
            "notion": {"syl": {"ma": {"ch": []}}, "dl": {"snap": {"x": 1}}},
            "days": {"2001-01-01": {}, today.clone(): {"focus": 5}},
            "focus": {"goal": 90, "log": [
                {"d": "2001-01-01", "m": 30, "s": "su1", "t": "old"},
                {"d": today.clone(), "m": 45, "s": "su2", "t": "private title", "at": 1}
            ]},
            "nutri": {"goals": {"kcal": 1}, "foods": [1], "log": {"2001-01-01": [], today.clone(): [1]}}
        });
        let t = super::trim(&s);
        assert!(t.get("notes").is_none() && t.get("chats").is_none());
        assert!(t["rev"] == json!([1]) && t["papers"] == json!([2]));
        assert!(t["notion"] == json!({"syl": {"ma": {"ch": []}}}));
        assert!(t["days"].get("2001-01-01").is_none() && t["days"].get(&today).is_some());
        assert!(t["focus"]["goal"] == 90);
        assert_eq!(t["focus"]["log"], json!([{"d": today.clone(), "m": 45, "s": "su2"}]));
        assert!(t["nutri"].get("foods").is_none() && t["nutri"]["log"].get(&today).is_some());
        assert!(t["nutri"]["log"].get("2001-01-01").is_none());
    }

    #[test]
    fn urls() {
        assert!(super::check_url("https://compass.x.workers.dev/").is_ok());
        assert!(super::check_url("http://evil.example").is_err());
        assert!(super::check_url("http://127.0.0.1:8787").is_ok());
        assert_eq!(super::host_of("https://a.b.dev/x"), "a.b.dev");
        assert_eq!(super::ymd_days_ago(0).len(), 10);
    }
}
