//! Find the session id of an agent pane that Omnix started without one.
//!
//! Claude takes `--session-id` up front, but Codex, OpenCode, OMP, and
//! Antigravity pick their own id. Their TUIs never print it, so a fresh pane
//! used to stay without an id: handoff said "No session selected", the pane
//! was never tracked for resume, and the sidebar fell back to the pane key.
//! Each CLI writes the id to its own store as soon as the session exists, so
//! the newest session created in the pane's folder after the pane started is
//! the pane's session. Every store is only read, never written.

use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

/// A session created this long before the pane's start still counts: the CLI
/// stamps its own clock, and the spawn itself takes a moment.
const SLACK_SECS: i64 = 10;
/// Only the tail of Antigravity's prompt log can hold a new pane's entry.
const AGY_TAIL_BYTES: u64 = 512 * 1024;
/// A Codex/OMP header line is small; a longer first line is not a header.
const MAX_HEAD_BYTES: u64 = 4 << 20;

/// True for agents whose id Omnix has to look up after the launch.
pub fn needs_lookup(agent: &str) -> bool {
    matches!(
        crate::agent::base_agent(agent),
        "codex" | "opencode" | "opencode2" | "omp" | "antigravity"
    )
}

/// The newest-but-earliest session the agent created in `cwd` at or after
/// `since` (epoch seconds) whose id is not already owned by another pane.
pub fn find(
    root: &Path,
    agent: &str,
    cwd: &str,
    since: u64,
    taken: &HashSet<String>,
) -> Option<String> {
    find_at(&crate::control::home(), root, agent, cwd, since, taken)
}

pub fn find_at(
    home: &Path,
    root: &Path,
    agent: &str,
    cwd: &str,
    since: u64,
    taken: &HashSet<String>,
) -> Option<String> {
    let since = since as i64 - SLACK_SECS;
    let cwd = normalize(cwd);
    let profile_dir = crate::agent::profile_dir_at(home, root, agent);
    let mut found: Vec<(i64, String)> = match crate::agent::base_agent(agent) {
        "codex" => {
            let base = match &profile_dir {
                Some(dir) => dir.clone(),
                None => std::env::var_os("CODEX_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| home.join(".codex")),
            };
            codex(&base.join("sessions"), &cwd, since)
        }
        "omp" => {
            let base = profile_dir.unwrap_or_else(|| home.join(".omp").join("agent"));
            omp(&base.join("sessions"), &cwd, since)
        }
        "antigravity" => {
            let base = profile_dir.unwrap_or_else(|| home.join(".gemini"));
            antigravity(
                &base.join("antigravity-cli").join("history.jsonl"),
                &cwd,
                since,
            )
        }
        "opencode" | "opencode2" => {
            let data = match &profile_dir {
                Some(dir) => dir.join("data"),
                None => std::env::var_os("XDG_DATA_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| home.join(".local").join("share")),
            };
            opencode(&data.join("opencode").join("opencode.db"), &cwd, since)
        }
        _ => Vec::new(),
    };
    found.retain(|(_, id)| !taken.contains(id));
    found.sort();
    found.into_iter().next().map(|(_, id)| id)
}

fn normalize(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".into()
    } else {
        trimmed.into()
    }
}

fn same_dir(a: &str, b: &str) -> bool {
    normalize(a) == b
}

fn modified_secs(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Sub-folders sorted newest name first (Codex uses `YYYY/MM/DD`).
fn sorted_dirs(dir: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    out.sort();
    out.reverse();
    out
}

fn jsonl_files(dir: &Path, since: i64) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|e| e.to_str()) == Some("jsonl"))
        .filter(|path| modified_secs(path) >= since)
        .collect()
}

/// The first `count` JSON lines of a file, skipping any that are too long.
fn head_lines(path: &Path, count: usize) -> Vec<Value> {
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    let mut reader = BufReader::new(file.take(MAX_HEAD_BYTES));
    let mut out = Vec::new();
    let mut line = String::new();
    while out.len() < count {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                if let Ok(value) = serde_json::from_str::<Value>(line.trim()) {
                    out.push(value);
                }
            }
        }
    }
    out
}

fn iso_secs(value: Option<&Value>) -> Option<i64> {
    crate::usage::parse_iso_seconds(value?.as_str()?)
}

/// `sessions/YYYY/MM/DD/rollout-*.jsonl`; the first line is `session_meta`.
fn codex(sessions: &Path, cwd: &str, since: i64) -> Vec<(i64, String)> {
    let mut days = Vec::new();
    'outer: for year in sorted_dirs(sessions) {
        for month in sorted_dirs(&year) {
            for day in sorted_dirs(&month) {
                days.push(day);
                // A pane started just before midnight writes into yesterday.
                if days.len() >= 2 {
                    break 'outer;
                }
            }
        }
    }
    let mut out = Vec::new();
    for day in days {
        for file in jsonl_files(&day, since) {
            let Some(head) = head_lines(&file, 1).into_iter().next() else {
                continue;
            };
            if head.get("type").and_then(Value::as_str) != Some("session_meta") {
                continue;
            }
            let payload = &head["payload"];
            let Some(dir) = payload.get("cwd").and_then(Value::as_str) else {
                continue;
            };
            let id = payload
                .get("id")
                .or_else(|| payload.get("session_id"))
                .and_then(Value::as_str);
            let created =
                iso_secs(payload.get("timestamp")).or_else(|| iso_secs(head.get("timestamp")));
            if let (Some(id), Some(created)) = (id, created) {
                if same_dir(dir, cwd) && created >= since {
                    out.push((created, id.to_string()));
                }
            }
        }
    }
    out
}

/// `sessions/<folder>/<time>_<id>.jsonl`; a `session` line carries id and cwd.
fn omp(sessions: &Path, cwd: &str, since: i64) -> Vec<(i64, String)> {
    let mut out = Vec::new();
    for dir in sorted_dirs(sessions) {
        if modified_secs(&dir) < since {
            continue;
        }
        for file in jsonl_files(&dir, since) {
            let Some(head) = head_lines(&file, 4)
                .into_iter()
                .find(|v| v.get("type").and_then(Value::as_str) == Some("session"))
            else {
                continue;
            };
            let (Some(id), Some(dir_text), Some(created)) = (
                head.get("id").and_then(Value::as_str),
                head.get("cwd").and_then(Value::as_str),
                iso_secs(head.get("timestamp")),
            ) else {
                continue;
            };
            if same_dir(dir_text, cwd) && created >= since {
                out.push((created, id.to_string()));
            }
        }
    }
    out
}

/// `history.jsonl` logs every prompt with its `conversationId` and folder.
/// A conversation shows up here with its first prompt.
fn antigravity(history: &Path, cwd: &str, since: i64) -> Vec<(i64, String)> {
    let Ok(mut file) = fs::File::open(history) else {
        return Vec::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(AGY_TAIL_BYTES);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }
    let mut out: Vec<(i64, String)> = Vec::new();
    let reader = BufReader::new(file);
    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let (Some(id), Some(dir), Some(ms)) = (
            value.get("conversationId").and_then(Value::as_str),
            value.get("workspace").and_then(Value::as_str),
            value.get("timestamp").and_then(Value::as_i64),
        ) else {
            continue;
        };
        let at = ms / 1000;
        if id.is_empty() || !same_dir(dir, cwd) || at < since {
            continue;
        }
        // Keep the first prompt of each conversation: that is when it began.
        if !out.iter().any(|(_, seen)| seen == id) {
            out.push((at, id.to_string()));
        }
    }
    out
}

/// OpenCode keeps sessions in SQLite. Child sessions (sub-tasks) never own a
/// pane, so only top-level rows count.
fn opencode(db: &Path, cwd: &str, since: i64) -> Vec<(i64, String)> {
    if !db.is_file() {
        return Vec::new();
    }
    let Ok(conn) = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(500));
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, time_created FROM session_v2
         WHERE directory = ?1 AND parent_id IS NULL AND time_created >= ?2
         ORDER BY time_created LIMIT 20",
    ) else {
        return Vec::new();
    };
    stmt.query_map(rusqlite::params![cwd, since * 1000], |row| {
        Ok((row.get::<_, i64>(1)? / 1000, row.get::<_, String>(0)?))
    })
    .map(|rows| rows.filter_map(Result::ok).collect())
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn scratch(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!(
            "omnix-discover-{name}-{}-{}",
            std::process::id(),
            crate::agent::new_session_id()
        ));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    const START: u64 = 1_796_350_000; // 2026-12-04T02:06:40Z
    const AFTER: &str = "2026-12-04T02:06:45.120Z";
    const BEFORE: &str = "2026-12-04T01:00:00.000Z";

    #[test]
    fn codex_pane_gets_the_session_made_in_its_folder() {
        let home = scratch("codex");
        let day = home.0.join(".codex/sessions/2026/12/04");
        fs::create_dir_all(&day).unwrap();
        let meta = |id: &str, cwd: &str, ts: &str| {
            format!(
                "{{\"timestamp\":\"{ts}\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\",\"timestamp\":\"{ts}\",\"cwd\":\"{cwd}\"}}}}\n"
            )
        };
        fs::write(day.join("rollout-a.jsonl"), meta("old-1", "/w/app", BEFORE)).unwrap();
        fs::write(
            day.join("rollout-b.jsonl"),
            meta("other-1", "/w/else", AFTER),
        )
        .unwrap();
        fs::write(day.join("rollout-c.jsonl"), meta("new-1", "/w/app", AFTER)).unwrap();
        let taken = HashSet::new();
        let id = find_at(&home.0, &home.0, "codex", "/w/app/", START, &taken);
        assert_eq!(id.as_deref(), Some("new-1"));
        let taken: HashSet<String> = ["new-1".to_string()].into();
        assert_eq!(
            find_at(&home.0, &home.0, "codex", "/w/app", START, &taken),
            None
        );
    }

    #[test]
    fn omp_pane_reads_the_session_line() {
        let home = scratch("omp");
        let dir = home.0.join(".omp/agent/sessions/-w-app");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("2026-12-04T02-06-45-120Z_0199.jsonl"),
            format!(
                "{{\"type\":\"title\",\"v\":1,\"title\":\"\"}}\n{{\"type\":\"session\",\"version\":3,\"id\":\"0199\",\"timestamp\":\"{AFTER}\",\"cwd\":\"/w/app\"}}\n"
            ),
        )
        .unwrap();
        let id = find_at(&home.0, &home.0, "omp", "/w/app", START, &HashSet::new());
        assert_eq!(id.as_deref(), Some("0199"));
    }

    #[test]
    fn antigravity_pane_takes_the_first_prompt_after_start() {
        let home = scratch("agy");
        let dir = home.0.join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).unwrap();
        let ms = START as i64 * 1000;
        fs::write(
            dir.join("history.jsonl"),
            format!(
                "{{\"display\":\"x\",\"timestamp\":{},\"workspace\":\"/w/app\",\"conversationId\":\"old\"}}\n\
                 {{\"display\":\"/model\",\"timestamp\":{},\"workspace\":\"/w/app\",\"type\":\"slash_command\"}}\n\
                 {{\"display\":\"hi\",\"timestamp\":{},\"workspace\":\"/w/app\",\"conversationId\":\"conv-2\"}}\n",
                ms - 3_600_000,
                ms + 2_000,
                ms + 4_000
            ),
        )
        .unwrap();
        let id = find_at(
            &home.0,
            &home.0,
            "antigravity",
            "/w/app",
            START,
            &HashSet::new(),
        );
        assert_eq!(id.as_deref(), Some("conv-2"));
    }

    #[test]
    fn opencode_pane_skips_child_sessions() {
        let home = scratch("opencode");
        let dir = home.0.join("xdg/opencode");
        fs::create_dir_all(&dir).unwrap();
        let conn = Connection::open(dir.join("opencode.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT, time_created INTEGER);",
        )
        .unwrap();
        let ms = START as i64 * 1000;
        conn.execute(
            "INSERT INTO session_v2 VALUES ('child', '/w/app', 'ses_main', ?1), ('ses_main', '/w/app', NULL, ?2)",
            rusqlite::params![ms + 1000, ms + 3000],
        )
        .unwrap();
        drop(conn);
        let found = opencode(
            &dir.join("opencode.db"),
            "/w/app",
            START as i64 - SLACK_SECS,
        );
        assert_eq!(found, vec![(START as i64 + 3, "ses_main".to_string())]);
    }

    #[test]
    fn only_self_naming_agents_need_a_lookup() {
        assert!(needs_lookup("codex"));
        assert!(needs_lookup("codex:akun2"));
        assert!(needs_lookup("omp"));
        assert!(!needs_lookup("claude"));
        assert!(!needs_lookup("terminal"));
    }
}
