//! The Compass assistant, answered by Claude Code on this PC.
//!
//! The worker queues each chat turn (see "Claude relay" in worker.js). This
//! module long-polls it for work, runs `claude -p` with Navid's own Claude
//! login, streams the text back as it arrives, and marks the job done.
//!
//! Claude runs here as a writer only: every built-in tool is switched off
//! (`--tools ""`), no MCP servers, no settings, hooks, skills or session files,
//! and it starts in an empty folder. Whatever a message says, the most it can
//! do is reply. Compass itself carries out actions, each behind its own
//! approve-first card.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Longest one answer may take before Claude is stopped.
const MAX_SECS: u64 = 240;

/// Where `claude.exe` is: on PATH, else where its installer puts it.
pub fn exe() -> Option<PathBuf> {
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let p = dir.join("claude.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let home = std::env::var_os("USERPROFILE")?;
    let p = PathBuf::from(home).join(".local").join("bin").join("claude.exe");
    p.is_file().then_some(p)
}

fn agent(timeout: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout))
        .build()
}

fn read(r: ureq::Response) -> Option<Value> {
    let mut s = String::new();
    std::io::Read::read_to_string(&mut std::io::Read::take(r.into_reader(), 4_000_000), &mut s).ok()?;
    serde_json::from_str(&s).ok()
}

fn post(ag: &ureq::Agent, url: &str, secret: &str, body: &Value) -> Result<Value, String> {
    match ag.post(url).set("Content-Type", "application/json").set("X-Compass-Secret", secret).send_string(&body.to_string()) {
        Ok(r) => read(r).ok_or_else(|| "the worker's answer wasn't JSON".to_string()),
        Err(ureq::Error::Status(code, r)) => {
            let msg = read(r).and_then(|v| v.get("error").and_then(Value::as_str).map(String::from));
            Err(msg.unwrap_or_else(|| format!("the worker answered {code}")))
        }
        Err(e) => Err(e.to_string()),
    }
}

/// Wait up to ~20 s for a chat turn. `Ok(None)` when none came.
pub fn take(url: &str, secret: &str, version: &str) -> Result<Option<(String, Value)>, String> {
    let v = post(&agent(40), url, secret, &json!({"action": "relay.take", "wait": 20000, "version": version}))?;
    let Some(job) = v.get("job").filter(|j| !j.is_null()) else { return Ok(None) };
    let id = job.get("id").and_then(Value::as_str).ok_or("a job without an id")?.to_string();
    Ok(Some((id, job.get("req").cloned().unwrap_or(Value::Null))))
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .map(|p| match p.get("type").and_then(Value::as_str) {
                Some("text") => p.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                Some("image_url") => "[image]".to_string(),
                _ => String::new(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A data: URL image part as a Claude image block.
fn image_block(p: &Value) -> Option<Value> {
    let url = p.get("image_url")?.get("url")?.as_str()?;
    let rest = url.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    let media = meta.strip_suffix(";base64")?;
    if !["image/png", "image/jpeg", "image/gif", "image/webp"].contains(&media) {
        return None;
    }
    Some(json!({"type": "image", "source": {"type": "base64", "media_type": media, "data": data}}))
}

/// The OpenAI-style messages Compass sends, as Claude's system prompt and one
/// user turn: earlier turns become a transcript, images of the last turn ride along.
pub fn prompt(req: &Value) -> (String, Vec<Value>) {
    let msgs = req.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    let system: Vec<String> = msgs
        .iter()
        .filter(|m| m.get("role").and_then(Value::as_str) == Some("system"))
        .map(|m| text_of(m.get("content").unwrap_or(&Value::Null)))
        .collect();
    let convo: Vec<&Value> = msgs.iter().filter(|m| m.get("role").and_then(Value::as_str) != Some("system")).collect();
    let last_user = convo.iter().rposition(|m| m.get("role").and_then(Value::as_str) == Some("user"));
    let mut blocks = Vec::new();
    let mut text = String::new();
    if convo.len() > 1 {
        text.push_str("The conversation so far, oldest first:\n\n");
        for (i, m) in convo.iter().enumerate() {
            let who = match m.get("role").and_then(Value::as_str) {
                Some("user") => "Navid",
                Some("assistant") => "You (the Compass assistant)",
                Some("tool") => "Result of an action you asked for",
                _ => "Note",
            };
            if Some(i) == last_user && i + 1 == convo.len() {
                continue;
            }
            text.push_str(&format!("[{who}]\n{}\n\n", text_of(m.get("content").unwrap_or(&Value::Null)).trim()));
        }
    }
    if let Some(i) = last_user {
        let m = convo[i];
        if convo.len() > 1 && i + 1 == convo.len() {
            text.push_str("[Navid, now]\n");
        }
        text.push_str(text_of(m.get("content").unwrap_or(&Value::Null)).trim());
        if convo.len() > 1 && i + 1 != convo.len() {
            text.push_str("\n\nContinue from the last entry above.");
        }
        if let Some(parts) = m.get("content").and_then(Value::as_array) {
            blocks.extend(parts.iter().filter_map(image_block));
        }
    } else {
        text.push_str("Continue.");
    }
    blocks.insert(0, json!({"type": "text", "text": text}));
    (system.join("\n\n"), blocks)
}

/* ── memory ─────────────────────────────────────────────────────────────
   Claude's memory of Navid, kept the way Claude Code keeps memory: a MEMORY.md
   in ~/.claude/projects/<this folder>/memory/. It goes into every turn, and
   Claude changes it with a ```memory block in its reply (+ adds a line,
   - forgets one), which is taken out before he sees the answer. */

/// Claude Code's memory folder for a working folder.
pub fn memory_file(work: &PathBuf) -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")?;
    let enc: String = work.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    Some(PathBuf::from(home).join(".claude").join("projects").join(enc).join("memory").join("MEMORY.md"))
}

const MEM_HEAD: &str = "# What Claude remembers about Navid\n\nKept by the Compass assistant (Claude Code on his PC). One fact per line.\n\n";

fn memory_lines(work: &PathBuf) -> Vec<String> {
    let Some(f) = memory_file(work) else { return Vec::new() };
    std::fs::read_to_string(f)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.strip_prefix("- ").map(|x| x.trim().to_string()))
        .filter(|l| !l.is_empty())
        .collect()
}

fn today() -> String {
    let days = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) / 86400) as i64;
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

fn memory_prompt(work: &PathBuf) -> String {
    let lines = memory_lines(work);
    let path = memory_file(work).map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let mut s = String::from("\n\n=== YOUR MEMORY OF NAVID ===\n");
    s.push_str(&format!("This is your Claude Code memory for the Compass assistant, kept on his PC ({path}). It carries across every chat.\n"));
    if lines.is_empty() {
        s.push_str("(Nothing yet.)\n");
    } else {
        let mut total = 0;
        for l in lines.iter().rev() {
            total += l.len();
            if total > 7000 {
                break;
            }
            s.push_str(&format!("- {l}\n"));
        }
    }
    s.push_str(concat!(
        "\nWhen you learn something lasting about him (a preference, a routine, a goal, people in his life, how he likes his ",
        "plans and his week), remember it by adding this block anywhere in your reply:\n",
        "```memory\n+ one fact per line, written so it still makes sense months from now\n- the text of a line above, to forget it\n```\n",
        "Only what's worth keeping for months, never passwords, codes or anything he asks you not to keep. He doesn't see ",
        "the block, only a short note that you remembered. If he asks what you remember, tell him from the list above."
    ));
    s
}

/// The text without its ```memory blocks, and their lines. An unfinished block
/// (mid-stream) is cut off from where it starts.
pub fn split_memory(text: &str) -> (String, Vec<String>) {
    let mut out = String::new();
    let mut lines = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("```memory") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 9..];
        match after.find("```") {
            Some(j) => {
                lines.extend(after[..j].lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()));
                rest = &after[j + 3..];
            }
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    (out, lines)
}

/// Apply + and - lines to the memory file. Returns the facts added.
fn remember(work: &PathBuf, cmds: &[String]) -> Vec<String> {
    let Some(f) = memory_file(work) else { return Vec::new() };
    let mut lines = memory_lines(work);
    let mut added = Vec::new();
    for c in cmds {
        if let Some(x) = c.strip_prefix('+') {
            let x = x.trim().replace('\n', " ");
            if x.len() > 3 && !lines.iter().any(|l| l.to_lowercase().starts_with(&x.to_lowercase())) {
                lines.push(format!("{x} ({})", today()));
                added.push(x);
            }
        } else if let Some(x) = c.strip_prefix('-') {
            let x = x.trim().to_lowercase();
            if x.len() > 3 {
                lines.retain(|l| !l.to_lowercase().contains(&x));
            }
        }
    }
    while lines.len() > 120 {
        lines.remove(0);
    }
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body: String = lines.iter().map(|l| format!("- {l}\n")).collect();
    let _ = std::fs::write(&f, format!("{MEM_HEAD}{body}"));
    added
}

/// The answer he sees: memory blocks out, a short note in, before any ```compass block.
fn finish(work: &PathBuf, text: &str) -> String {
    let (clean, cmds) = split_memory(text);
    if cmds.is_empty() {
        return clean;
    }
    let added = remember(work, &cmds);
    if added.is_empty() {
        return clean;
    }
    let note = format!("\n\n*Remembered: {}*\n\n", added.join("; "));
    match clean.find("```compass") {
        Some(i) => format!("{}{}{}", clean[..i].trim_end(), note, &clean[i..]),
        None => format!("{}{}", clean.trim_end(), note.trim_end()),
    }
}

/// Run Claude on one turn. `on_text` is called with the whole answer so far.
pub fn answer(req: &Value, work: &PathBuf, mut on_text: impl FnMut(&str)) -> Result<String, String> {
    let exe = exe().ok_or("Claude Code isn't installed on this PC.")?;
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let (system, blocks) = prompt(req);
    let sys_file = work.join("system.txt");
    let system = format!("{}{}", if system.trim().is_empty() { "You are the Compass assistant." } else { &system }, memory_prompt(work));
    std::fs::write(&sys_file, &system).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.current_dir(work)
        .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose"])
        .args(["--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--disable-slash-commands"])
        .arg("--system-prompt-file")
        .arg(&sys_file);
    if let Some(m) = req.get("model").and_then(Value::as_str).filter(|m| m.starts_with("claude-") && m.len() < 64) {
        cmd.args(["--model", m]);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("couldn't start Claude Code: {e}"))?;
    {
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        let line = json!({"type": "user", "message": {"role": "user", "content": blocks}});
        writeln!(stdin, "{line}").map_err(|e| e.to_string())?;
    }
    let out = child.stdout.take().ok_or("no stdout")?;
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let started = Instant::now();
    let mut text = String::new();
    let mut result: Option<Result<String, String>> = None;
    loop {
        if started.elapsed() > Duration::from_secs(MAX_SECS) {
            let _ = child.kill();
            result = Some(if text.is_empty() { Err("Claude took too long.".into()) } else { Ok(text.clone()) });
            break;
        }
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(line) => {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                match v.get("type").and_then(Value::as_str) {
                    Some("stream_event") => {
                        let ev = v.get("event").unwrap_or(&Value::Null);
                        if ev.get("type").and_then(Value::as_str) == Some("content_block_delta") {
                            if let Some(d) = ev.get("delta").filter(|d| d.get("type").and_then(Value::as_str) == Some("text_delta")) {
                                text.push_str(d.get("text").and_then(Value::as_str).unwrap_or(""));
                                on_text(&split_memory(&text).0);
                            }
                        }
                    }
                    Some("result") => {
                        let r = v.get("result").and_then(Value::as_str).unwrap_or("").to_string();
                        result = Some(if v.get("is_error").and_then(Value::as_bool).unwrap_or(false) {
                            Err(if r.is_empty() { v.get("subtype").and_then(Value::as_str).unwrap_or("error").to_string() } else { r })
                        } else {
                            Ok(if r.is_empty() { text.clone() } else { r })
                        });
                    }
                    _ => {}
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let _ = child.wait();
    match result {
        Some(r) => r.map(|s| finish(work, &s)),
        None if !text.is_empty() => Ok(finish(work, &text)),
        None => {
            let mut err = String::new();
            if let Some(mut e) = child.stderr.take() {
                let _ = std::io::Read::read_to_string(&mut e, &mut err);
            }
            Err(format!("Claude Code stopped without an answer. {}", err.trim().chars().take(300).collect::<String>()))
        }
    }
}

/// Take one job if there is one and answer it. `Ok(true)` when a job was handled.
pub fn serve_once(url: &str, secret: &str, work: &PathBuf, version: &str, busy: impl Fn(bool)) -> Result<bool, String> {
    let Some((id, req)) = take(url, secret, version)? else { return Ok(false) };
    busy(true);
    let ag = agent(20);
    let mut last = Instant::now();
    let mut sent = 0usize;
    let res = answer(&req, work, |t| {
        if t.len() > sent && last.elapsed() > Duration::from_millis(1200) {
            let _ = post(&ag, url, secret, &json!({"action": "relay.part", "id": id, "out": t}));
            sent = t.len();
            last = Instant::now();
        }
    });
    let body = match &res {
        Ok(t) => json!({"action": "relay.done", "id": id, "out": t}),
        Err(e) => json!({"action": "relay.done", "id": id, "out": "", "err": e}),
    };
    let done = post(&ag, url, secret, &body);
    busy(false);
    done.map(|_| true)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against a running worker: RELAY_URL=… RELAY_SECRET=… cargo test -- --ignored live_relay
    #[test]
    #[ignore]
    fn live_relay() {
        let url = std::env::var("RELAY_URL").expect("RELAY_URL");
        let secret = std::env::var("RELAY_SECRET").expect("RELAY_SECRET");
        let work = std::env::temp_dir().join("compass-claude-test");
        assert!(serve_once(&url, &secret, &work, "test", |_| {}).unwrap(), "no job came");
    }

    #[test]
    fn memory_blocks_are_taken_out_and_kept() {
        let (clean, cmds) = split_memory("Sure.
```memory
+ Likes plans before 22:00
```
Done.
```compass
[]
```");
        assert_eq!(cmds, vec!["+ Likes plans before 22:00".to_string()]);
        assert!(!clean.contains("memory") && clean.contains("Done.") && clean.contains("```compass"));
        let (partial, _) = split_memory("Okay ```memory
+ half");
        assert_eq!(partial, "Okay ");
        let work = std::env::temp_dir().join(format!("compass-mem-test-{}", std::process::id()));
        let out = finish(&work, "Plan below.
```memory
+ Studies best in the evening
```
```compass
[1]
```");
        assert!(out.contains("*Remembered: Studies best in the evening*") && out.find("Remembered").unwrap() < out.find("```compass").unwrap());
        assert!(memory_lines(&work).iter().any(|l| l.starts_with("Studies best in the evening")));
        finish(&work, "```memory
- studies best
```");
        assert!(memory_lines(&work).is_empty());
        let _ = std::fs::remove_dir_all(memory_file(&work).unwrap().parent().unwrap().parent().unwrap());
    }

    #[test]
    fn one_question_goes_straight_through() {
        let (sys, b) = prompt(&json!({"messages": [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "Hi"}]}));
        assert_eq!(sys, "Be brief.");
        assert_eq!(b, vec![json!({"type": "text", "text": "Hi"})]);
    }

    #[test]
    fn a_conversation_becomes_a_transcript_with_the_last_images() {
        let req = json!({"messages": [
            {"role": "system", "content": "S"},
            {"role": "user", "content": "First"},
            {"role": "assistant", "content": "Answer one"},
            {"role": "user", "content": [{"type": "text", "text": "What is this?"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]}
        ]});
        let (_, b) = prompt(&req);
        let t = b[0]["text"].as_str().unwrap();
        assert!(t.contains("[Navid]\nFirst") && t.contains("Answer one") && t.ends_with("[Navid, now]\nWhat is this?\n[image]"));
        assert_eq!(b[1]["source"]["media_type"], "image/png");
    }
}
