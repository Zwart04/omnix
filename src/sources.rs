//! Discovery of the agent transcripts already on this machine.
//!
//! Every agent keeps its own format, so each one gets a small reader here and
//! everything is normalised into the same `history::Entry` rows:
//!
//! - Codex:  `~/.codex/sessions/**/rollout-*.jsonl`
//! - Claude: `~/.claude/projects/<slug>/<uuid>.jsonl` (subagents skipped)
//! - OpenCode: `~/.local/share/opencode/opencode.db` (sessions + messages)
//! - OMP: `~/.omp/agent/sessions/<project>/*.jsonl` and configured profiles

use crate::history::{self, Entry, TranscriptLine};
use anyhow::{Context, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// One transcript can be hundreds of megabytes of tool output; a single
/// gigantic file must never stall the scan or blow up the FTS index.
const MAX_LINE_BYTES: usize = 1 << 20;
const MAX_LINES_PER_FILE: usize = 12_000;
/// A single transcript can reach hundreds of megabytes; indexing its head keeps
/// the scan bounded and still yields the title plus a usable resume command.
const MAX_FILE_BYTES: u64 = 16 << 20;

#[derive(Debug, Default)]
pub struct ScanReport {
    pub files: usize,
    pub messages: usize,
    pub skipped: usize,
    /// agent -> (sessions, messages)
    pub agents: BTreeMap<String, (usize, usize)>,
    pub unchanged: usize,
    pub pruned: usize,
}

impl ScanReport {
    fn add(&mut self, agent: &str, messages: usize) {
        let slot = self.agents.entry(agent.to_string()).or_insert((0, 0));
        slot.0 += 1;
        slot.1 += messages;
        self.files += 1;
        self.messages += messages;
    }
}

struct Parsed {
    agent: String,
    session_id: String,
    title: Option<String>,
    cwd: Option<String>,
    updated_at: i64,
    lines: Vec<TranscriptLine>,
    usage: history::Usage,
}

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn codex_root() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".codex"))
        .join("sessions")
}

fn claude_root() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".claude"))
        .join("projects")
}

fn opencode_db() -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".local").join("share"))
        .join("opencode")
        .join("opencode.db")
}

#[derive(Clone, Copy, PartialEq)]
enum Format {
    Codex,
    Claude,
    Omp,
}

/// Roots for every account: the base login plus each configured profile.
fn roots_for(root: &Path) -> Vec<(String, PathBuf, Format)> {
    let mut out = vec![
        ("codex".to_string(), codex_root(), Format::Codex),
        ("claude".to_string(), claude_root(), Format::Claude),
        (
            "omp".to_string(),
            std::env::var_os("PI_CODING_AGENT_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| home().join(".omp/agent"))
                .join("sessions"),
            Format::Omp,
        ),
    ];
    for row in crate::agent::profile_rows(root) {
        let Some(name) = row.get("name").and_then(Value::as_str) else {
            continue;
        };
        if row.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let base = row.get("base").and_then(Value::as_str).unwrap_or("");
        let profile_home = if base == "omp" {
            home()
        } else {
            crate::control::home()
        };
        let Some(dir) = crate::agent::profile_dir_at(&profile_home, root, name) else {
            continue;
        };
        match base {
            "codex" => out.push((name.to_string(), dir.join("sessions"), Format::Codex)),
            "claude" => out.push((name.to_string(), dir.join("projects"), Format::Claude)),
            "omp" => out.push((name.to_string(), dir.join("sessions"), Format::Omp)),
            _ => {}
        }
    }
    out
}

/// OpenCode profiles keep their own config, data, and state folders, so each
/// has its own database. The base login is always first.
fn opencode_dbs(root: &Path) -> Vec<(String, PathBuf)> {
    let mut out = vec![("opencode".to_string(), opencode_db())];
    for row in crate::agent::profile_rows(root) {
        let Some(name) = row.get("name").and_then(Value::as_str) else {
            continue;
        };
        if row.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let base = row.get("base").and_then(Value::as_str).unwrap_or("");
        if !matches!(base, "opencode" | "opencode2") {
            continue;
        }
        let Some(dir) = crate::agent::profile_dir_at(&crate::control::home(), root, name) else {
            continue;
        };
        let db = dir.join("data").join("opencode").join("opencode.db");
        if !out.iter().any(|(_, seen)| seen == &db) {
            out.push((name.to_string(), db));
        }
    }
    out
}

/// Roots that actually exist, for the GUI's "scanned N files" line.
pub fn roots(root: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    for (agent, path, _) in roots_for(root) {
        if path.exists() && !out.iter().any(|(_, seen)| seen == &path) {
            out.push((agent, path));
        }
    }
    for (agent, db) in opencode_dbs(root) {
        if db.exists() && !out.iter().any(|(_, seen)| seen == &db) {
            out.push((agent, db));
        }
    }
    out
}

fn walk_jsonl(entries: fs::ReadDir, out: &mut Vec<PathBuf>) {
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if path.file_name().and_then(|s| s.to_str()) == Some("subagents") {
                continue;
            }
            if let Ok(entries) = fs::read_dir(&path) {
                walk_jsonl(entries, out);
            }
        } else if kind.is_file() && path.extension().is_some_and(|e| e == "jsonl") {
            out.push(path);
        }
    }
}

fn text_of(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| match item {
                Value::String(text) => Some(text.clone()),
                Value::Object(map) => map
                    .get("text")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .filter(|_| {
                        matches!(
                            map.get("type").and_then(Value::as_str),
                            Some("text" | "Text" | "input_text" | "output_text")
                        )
                    }),
                _ => None,
            })
            .filter(|text| !text.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Codex rollouts keep user/assistant text in `event_msg` items.
fn parse_codex(path: &Path) -> Option<Parsed> {
    let reader = std::io::Read::take(
        std::io::BufReader::new(fs::File::open(path).ok()?),
        MAX_FILE_BYTES,
    );
    let mut cwd = None;
    let mut session_id = None;
    let mut lines = Vec::new();
    let mut usage = history::Usage::default();
    let mut seen = 0usize;

    for line in std::io::BufRead::lines(reader) {
        let Ok(line) = line else { continue };
        if seen >= MAX_LINES_PER_FILE {
            break;
        }
        seen += 1;
        if line.len() > MAX_LINE_BYTES {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("session_meta") => {
                let payload = &value["payload"];
                cwd = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or(cwd);
                session_id = payload
                    .get("session_id")
                    .or_else(|| payload.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or(session_id);
            }
            Some("turn_context") => {
                if let Some(model) = value.pointer("/payload/model").and_then(Value::as_str) {
                    usage.model = Some(model.to_owned());
                }
            }
            Some("response_item") => {
                let payload = &value["payload"];
                if payload.get("type").and_then(Value::as_str) != Some("message") {
                    continue;
                }
                let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
                if !matches!(role, "user" | "assistant") {
                    continue;
                }
                let text = text_of(&payload["content"]);
                if text.trim().is_empty() {
                    continue;
                }
                lines.push(TranscriptLine {
                    role: role.to_string(),
                    text,
                    ts: value
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                });
            }
            Some("event_msg") => {
                let payload = &value["payload"];
                if payload.get("type").and_then(Value::as_str) == Some("token_count") {
                    /* Codex writes the running total after every turn; the
                    last snapshot is the session's usage. */
                    if let Some(total) = payload.pointer("/info/total_token_usage") {
                        let input = total
                            .get("input_tokens")
                            .and_then(Value::as_i64)
                            .unwrap_or(0);
                        let cached = total
                            .get("cached_input_tokens")
                            .and_then(Value::as_i64)
                            .unwrap_or(0);
                        usage.input = (input - cached).max(0);
                        usage.cache_read = cached;
                        usage.cache_write = 0;
                        usage.output = total
                            .get("output_tokens")
                            .and_then(Value::as_i64)
                            .unwrap_or(0);
                    }
                    continue;
                }
                if payload.get("type").and_then(Value::as_str) != Some("item_completed") {
                    continue;
                }
                let item = &payload["item"];
                let role = match item.get("type").and_then(Value::as_str) {
                    Some("UserMessage") => "user",
                    Some("AgentMessage") => "assistant",
                    _ => continue,
                };
                let text = text_of(&item["content"]);
                if text.trim().is_empty() {
                    continue;
                }
                lines.push(TranscriptLine {
                    role: role.to_string(),
                    text,
                    ts: value
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                });
            }
            _ => {}
        }
    }

    if lines.is_empty() {
        return None;
    }
    let fallback = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("session");
    let session_id = session_id.unwrap_or_else(|| {
        fallback
            .rsplit('-')
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("-")
    });
    Some(Parsed {
        agent: "codex".into(),
        title: None,
        session_id,
        cwd,
        updated_at: history::file_mtime(path),
        lines,
        usage,
    })
}

fn parse_claude(path: &Path) -> Option<Parsed> {
    let reader = std::io::Read::take(
        std::io::BufReader::new(fs::File::open(path).ok()?),
        MAX_FILE_BYTES,
    );
    let mut cwd = None;
    let mut session_id = None;
    let mut lines = Vec::new();
    let mut usage = history::Usage::default();
    let mut seen = 0usize;

    for line in std::io::BufRead::lines(reader) {
        let Ok(line) = line else { continue };
        if seen >= MAX_LINES_PER_FILE {
            break;
        }
        seen += 1;
        if line.len() > MAX_LINE_BYTES {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if let Some(dir) = value.get("cwd").and_then(Value::as_str) {
            cwd = Some(dir.to_string());
        }
        if let Some(id) = value.get("sessionId").and_then(Value::as_str) {
            session_id = Some(id.to_string());
        }
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "user" | "assistant") {
            continue;
        }
        let message = &value["message"];
        if kind == "assistant" {
            if let Some(reported) = message.get("usage") {
                usage.input += reported
                    .get("input_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                usage.cache_write += reported
                    .get("cache_creation_input_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                usage.cache_read += reported
                    .get("cache_read_input_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                usage.output += reported
                    .get("output_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
            }
            if let Some(model) = message.get("model").and_then(Value::as_str) {
                if !model.is_empty() {
                    usage.model = Some(model.to_string());
                }
            }
        }
        let text = text_of(&message["content"]);
        if text.trim().is_empty() {
            continue;
        }
        lines.push(TranscriptLine {
            role: kind.to_string(),
            text,
            ts: value
                .get("timestamp")
                .and_then(Value::as_str)
                .map(str::to_string),
        });
    }

    if lines.is_empty() {
        return None;
    }
    let session_id = session_id.or_else(|| {
        path.file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string)
    })?;
    Some(Parsed {
        agent: "claude".into(),
        title: None,
        session_id,
        cwd,
        updated_at: history::file_mtime(path),
        lines,
        usage,
    })
}

fn parse_omp(path: &Path) -> Option<Parsed> {
    use std::io::{BufRead, BufReader, Read};
    let file = fs::File::open(path).ok()?;
    let mut complete_cost = file.metadata().ok()?.len() <= MAX_FILE_BYTES;
    let reader = BufReader::new(file).take(MAX_FILE_BYTES);
    let (mut id, mut cwd, mut title) = (None, None, None);
    let mut lines = Vec::new();
    let mut usage = history::Usage::default();
    for (i, line) in reader.lines().enumerate() {
        if i >= MAX_LINES_PER_FILE {
            complete_cost = false;
            break;
        }
        let Ok(line) = line else {
            complete_cost = false;
            break;
        };
        if line.len() > MAX_LINE_BYTES {
            complete_cost = false;
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            complete_cost = false;
            continue;
        };
        match v["type"].as_str() {
            Some("session") => {
                id = v["id"].as_str().map(str::to_owned);
                cwd = v["cwd"].as_str().map(str::to_owned);
            }
            Some("title" | "title_change") => {
                if let Some(s) = v["title"].as_str().filter(|s| !s.trim().is_empty()) {
                    title = Some(s.to_owned());
                }
            }
            Some("message") => {
                let m = &v["message"];
                let Some(role @ ("user" | "assistant")) = m["role"].as_str() else {
                    continue;
                };
                if role == "assistant" {
                    let u = &m["usage"];
                    usage.input += u["input"].as_i64().unwrap_or(0);
                    usage.output += u["output"].as_i64().unwrap_or(0);
                    usage.cache_read += u["cacheRead"].as_i64().unwrap_or(0);
                    usage.cache_write += u["cacheWrite"].as_i64().unwrap_or(0);
                    // OMP records its own USD estimate per assistant turn. Don't
                    // infer a rate from a model ID or count a partial sum as priced.
                    if let Some(cost) = u
                        .pointer("/cost/total")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite() && *v >= 0.0)
                    {
                        let total = usage.cost_usd.get_or_insert(0.0);
                        *total += cost;
                        complete_cost &= total.is_finite();
                    } else {
                        complete_cost = false;
                    }
                    if let Some(model) = m["model"].as_str() {
                        usage.model = Some(model.to_owned());
                    }
                }
                let text = text_of(&m["content"]);
                if !text.trim().is_empty() {
                    lines.push(TranscriptLine {
                        role: role.into(),
                        text,
                        ts: v["timestamp"].as_str().map(str::to_owned),
                    });
                }
            }
            _ => {}
        }
    }
    if !complete_cost {
        usage.cost_usd = None;
    }
    if lines.is_empty() {
        return None;
    }
    Some(Parsed {
        agent: "omp".into(),
        session_id: id?,
        title,
        cwd,
        updated_at: history::file_mtime(path),
        lines,
        usage,
    })
}

fn omp_files(entries: fs::ReadDir, out: &mut Vec<PathBuf>) {
    for project in entries.flatten() {
        if !project.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        for file in fs::read_dir(project.path()).into_iter().flatten().flatten() {
            let path = file.path();
            if path.extension().is_some_and(|e| e == "jsonl")
                && file.file_type().is_ok_and(|t| t.is_file())
            {
                out.push(path);
            }
        }
    }
}

struct OpencodeMeta {
    id: String,
    cwd: Option<String>,
    updated_at: i64,
}

/// OpenCode keeps everything in SQLite; read-only, never write that database.
fn opencode_scan(
    conn: &mut Connection,
    db: &Path,
    agent: &str,
    report: &mut ScanReport,
) -> Result<()> {
    let src = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .context("open opencode.db read-only")?;

    // Pruning against top-level IDs below removes formerly indexed children
    // without issuing one lookup per child on every warm scan.
    let mut meta_stmt =
        src.prepare("SELECT id, directory, time_updated FROM session_v2 WHERE parent_id IS NULL")?;
    let metas: Vec<OpencodeMeta> = meta_stmt
        .query_map([], |row| {
            Ok(OpencodeMeta {
                id: row.get(0)?,
                cwd: row.get(1)?,
                updated_at: row.get::<_, Option<i64>>(2)?.unwrap_or(0),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    drop(meta_stmt);

    let mut messages = src.prepare(
        "SELECT type, CASE WHEN octet_length(data) <= ?2 THEN data END, time_created
         FROM session_message WHERE session_id = ?1 AND type IN ('user','assistant')
         ORDER BY seq LIMIT ?3",
    )?;

    let mut keep = HashSet::with_capacity(metas.len());
    for meta in metas {
        keep.insert(meta.id.clone());
        let key = format!("{agent}://{}", meta.id);
        let updated_at = meta.updated_at / 1000;
        let version = fresh_usage_version(conn, &key, updated_at)?;
        if version.is_some_and(|v| v >= history::USAGE_VERSION) {
            report.unchanged += 1;
            continue;
        }
        let mut rows = messages.query(params![meta.id, MAX_LINE_BYTES, MAX_LINES_PER_FILE])?;
        let mut bytes = 0;
        let mut lines = Vec::new();
        let mut model: Option<String> = None;
        while let Some(row) = rows.next()? {
            let data = match row.get_ref(1)? {
                rusqlite::types::ValueRef::Text(s) | rusqlite::types::ValueRef::Blob(s) => s,
                _ => continue,
            };
            bytes += data.len() as u64;
            if bytes > MAX_FILE_BYTES {
                break;
            }
            let kind: String = row.get(0)?;
            let created: Option<i64> = row.get(2)?;
            let Ok(value) = serde_json::from_slice::<Value>(data) else {
                continue;
            };
            if kind == "assistant" {
                if let Some(reported) = value.get("model") {
                    let id = reported
                        .get("id")
                        .and_then(Value::as_str)
                        .or_else(|| reported.as_str());
                    if let Some(id) = id.filter(|id| !id.is_empty()) {
                        let provider = reported
                            .get("providerID")
                            .and_then(Value::as_str)
                            .filter(|p| !p.is_empty());
                        model = Some(match provider {
                            Some(provider) => format!("{provider}/{id}"),
                            None => id.to_string(),
                        });
                    }
                }
            }
            if version.is_some() {
                continue; // Backfilling a model, not replacing indexed text.
            }
            let text = match value.get("content") {
                Some(content) => text_of(content),
                None => value
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            };
            if text.trim().is_empty() {
                continue;
            }
            lines.push(TranscriptLine {
                role: kind,
                text,
                ts: created.map(|ts| ts.to_string()),
            });
        }
        if version.is_some() {
            // No model is valid (e.g. user-only sessions). Mark extraction
            // complete even then; never rebuild unchanged FTS rows for it.
            conn.execute(
                "UPDATE sessions SET model=COALESCE(?1, model), usage_version=?2 WHERE file_path=?3",
                params![model, history::USAGE_VERSION, key],
            )?;
            report.unchanged += 1;
            continue;
        }
        if lines.is_empty() {
            continue;
        }
        let parsed = Parsed {
            agent: agent.to_string(),
            title: None,
            session_id: meta.id,
            cwd: meta.cwd,
            updated_at,
            lines,
            usage: history::Usage {
                model,
                ..history::Usage::default()
            },
        };
        store(conn, &key, parsed, report)?;
    }
    report.pruned += history::prune_opencode(conn, agent, &keep)?;
    Ok(())
}

fn fresh_usage_version(conn: &Connection, key: &str, updated_at: i64) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached(
            "SELECT usage_version FROM sessions WHERE file_path=?1 AND updated_at=?2 AND message_count > 0",
        )?
        .query_row(params![key, updated_at], |row| row.get(0))
        .optional()?)
}

fn store(conn: &mut Connection, key: &str, parsed: Parsed, report: &mut ScanReport) -> Result<()> {
    let title = parsed
        .title
        .unwrap_or_else(|| history::session_title(&parsed.lines, &parsed.session_id));
    let resume_command =
        crate::agent::resume_command(&parsed.agent, &parsed.session_id).unwrap_or_default();
    let stored = history::upsert(
        conn,
        &Entry {
            key,
            agent: &parsed.agent,
            session_id: &parsed.session_id,
            title: &title,
            cwd: parsed.cwd.as_deref(),
            updated_at: parsed.updated_at,
            resume_command: &resume_command,
            hash: "",
            lines: &parsed.lines,
            usage: parsed.usage,
        },
    )?;
    report.add(&parsed.agent, stored);
    Ok(())
}

/// One scan at a time: the GUI boot scan and a manual rescan can overlap.
static SCAN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Refresh accounting only, including for profiles first seen after migration.
/// Leave indexed messages intact; retry unreadable sources on the next scan.
fn backfill_usage(conn: &Connection, key: &str, usage: &history::Usage) -> Result<()> {
    conn.execute(
        "UPDATE sessions SET input_tokens=?1, cache_read_tokens=?2, cache_write_tokens=?3,
            output_tokens=?4, model=?5, cost_usd=?6, usage_version=?7 WHERE file_path=?8",
        params![
            usage.input,
            usage.cache_read,
            usage.cache_write,
            usage.output,
            usage.model,
            usage.cost_usd,
            history::USAGE_VERSION,
            key
        ],
    )?;
    Ok(())
}

/// Index every transcript found under the known agent roots.
pub fn scan(conn: &mut Connection, settings_root: &Path) -> Result<ScanReport> {
    let _guard = SCAN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut report = ScanReport::default();

    let roots = roots_for(settings_root);
    let mut sources = Vec::new();
    let mut seen = HashSet::new();
    let mut scanned = Vec::new();
    for (label, dir, format) in &roots {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        scanned.push((label.as_str(), dir.as_path()));
        let mut found = Vec::new();
        if *format == Format::Omp {
            omp_files(entries, &mut found);
        } else {
            walk_jsonl(entries, &mut found);
        }
        for path in found {
            if !seen.insert(path.to_string_lossy().into_owned()) {
                continue;
            }
            sources.push((path, label.clone(), *format));
        }
    }
    sources.sort_by(|a, b| a.0.cmp(&b.0));

    let verbose = std::env::var_os("OMNIX_GUI_PROBE").is_some();
    if verbose {
        eprintln!("scan: {} jsonl files", sources.len());
    }
    for (path, label, format) in &sources {
        let key = path.to_string_lossy().to_string();
        let version = fresh_usage_version(conn, &key, history::file_mtime(path))?;
        if version.is_some_and(|v| v >= history::USAGE_VERSION) {
            report.unchanged += 1;
            continue;
        }
        let parsed = match format {
            Format::Codex => parse_codex(path),
            Format::Claude => parse_claude(path),
            Format::Omp => parse_omp(path),
        };
        let Some(mut parsed) = parsed else {
            report.skipped += 1;
            continue;
        };
        if version.is_some_and(|v| v >= 0) {
            backfill_usage(conn, &key, &parsed.usage)?;
            report.unchanged += 1;
            continue;
        }
        parsed.agent = label.clone();
        store(conn, &key, parsed, &mut report)?;
        if verbose && report.files % 25 == 0 {
            eprintln!("scan: {} files, {} msgs", report.files, report.messages);
        }
    }

    for (agent, db) in opencode_dbs(settings_root) {
        if !db.exists() {
            continue;
        }
        // schema drift must not take the JSONL sources down with it
        if let Err(err) = opencode_scan(conn, &db, &agent, &mut report) {
            eprintln!("scan: {agent} {}: {err:#}", db.display());
            report.skipped += 1;
        }
    }

    report.pruned += history::prune_missing(conn, &scanned, &seen)?;
    if report.files > 0 || report.pruned > 0 {
        history::maintain(conn)?;
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::opencode_dbs;

    #[test]
    fn skipped_sidechain_cannot_relabel_parent_session() {
        let dir = crate::control::TestDir::new("history-sidechain");
        let path = dir.join("session.jsonl");
        std::fs::write(&path, r#"{"type":"user","sessionId":"parent","cwd":"/repo","message":{"content":"parent message"}}
{"type":"user","sessionId":"worker","cwd":"/private","isSidechain":true,"message":{"content":"worker message"}}"#).unwrap();
        let parsed = super::parse_claude(&path).unwrap();
        assert_eq!(parsed.session_id, "parent");
        assert_eq!(parsed.cwd.as_deref(), Some("/repo"));
        assert_eq!(parsed.lines.len(), 1);
    }

    #[test]
    fn omp_project_history_excludes_tools_and_worker_logs() {
        let root = crate::control::TestDir::new("omnix-omp-history");
        let dir = root.join("project");
        std::fs::create_dir_all(dir.join("workers")).unwrap();
        let path = dir.join("main.jsonl");
        let data = r#"{"type":"title","title":"Release"}
{"type":"session","id":"abc","cwd":"/my_project"}
{"type":"message","message":{"role":"user","content":[{"type":"text","text":"report"}]}}
{"type":"message","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hidden"},{"type":"text","text":"done"}],"usage":{"input":4}}}
{"type":"message","message":{"role":"toolResult","content":"internal"}}"#;
        std::fs::write(&path, data).unwrap();
        std::fs::write(dir.join("workers/task.jsonl"), data).unwrap();
        let mut files = Vec::new();
        super::omp_files(std::fs::read_dir(&root).unwrap(), &mut files);
        assert_eq!(files, std::slice::from_ref(&path));
        let parsed = super::parse_omp(&path).unwrap();
        assert_eq!(parsed.cwd.as_deref(), Some("/my_project"));
        assert_eq!(parsed.title.as_deref(), Some("Release"));
        assert_eq!(
            parsed
                .lines
                .iter()
                .map(|l| l.text.as_str())
                .collect::<Vec<_>>(),
            ["report", "done"]
        );
        assert_eq!(parsed.usage.input, 4);
    }

    #[test]
    fn omp_cost_requires_every_assistant_estimate_and_backfills_existing_row() {
        let dir = crate::control::TestDir::new("omp-recorded-cost");
        let path = dir.join("session.jsonl");
        let records = r#"{"type":"session","id":"s"}
{"type":"message","message":{"role":"assistant","content":"answer","usage":{"input":2,"cost":{"total":0.25}}}}
{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":0.5}}}}"#;
        std::fs::write(&path, records).unwrap();
        let usage = super::parse_omp(&path).unwrap().usage;
        assert_eq!(usage.cost_usd, Some(0.75));
        let conn = crate::history::open(&dir.join("history.db")).unwrap();
        conn.execute(
            "INSERT INTO sessions(agent,session_id,file_path,title,resume_command)
                      VALUES('omp','s','key','title','resume')",
            [],
        )
        .unwrap();
        super::backfill_usage(&conn, "key", &usage).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT cost_usd,input_tokens,usage_version FROM sessions",
                [],
                |r| Ok((
                    r.get::<_, f64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?
                ))
            )
            .unwrap(),
            (0.75, 2, crate::history::USAGE_VERSION)
        );
        for missing in ["null", "-1", "\"0.2\""] {
            std::fs::write(&path, records.replace("0.5", missing)).unwrap();
            assert_eq!(super::parse_omp(&path).unwrap().usage.cost_usd, None);
        }
    }

    #[test]
    fn opencode_warm_scan_keeps_model_less_sessions_and_bounds_large_messages() {
        let dir = crate::control::TestDir::new("opencode-warm-scan");
        let path = dir.join("opencode.db");
        let src = rusqlite::Connection::open(&path).unwrap();
        src.execute_batch(
            "CREATE TABLE session_v2(id, directory, time_updated, parent_id);
             CREATE TABLE session_message(session_id, seq, type, data, time_created);
             INSERT INTO session_v2 VALUES ('id', '/work', 123000, NULL);
             INSERT INTO session_message VALUES ('id', 1, 'user', '{\"text\":\"hello\"}', 1);
             INSERT INTO session_message VALUES ('id', 2, 'assistant',
                json_object('text', printf('%.*c', 1048577, 'x')), 2);",
        )
        .unwrap();
        let mut index = crate::history::open(&dir.join("history.db")).unwrap();
        let mut report = super::ScanReport::default();
        super::opencode_scan(&mut index, &path, "opencode:work", &mut report).unwrap();
        assert_eq!((report.files, report.messages), (1, 1));
        let mut report = super::ScanReport::default();
        super::opencode_scan(&mut index, &path, "opencode:work", &mut report).unwrap();
        assert_eq!((report.files, report.unchanged), (0, 1));
    }

    #[test]
    fn opencode_scan_prunes_only_its_synthetic_keys() {
        let dir = crate::control::TestDir::new("opencode-prune");
        let path = dir.join("opencode.db");
        let src = rusqlite::Connection::open(&path).unwrap();
        src.execute_batch(
            "CREATE TABLE session_v2(id, directory, time_updated, parent_id);
             CREATE TABLE session_message(session_id, seq, type, data, time_created);
             INSERT INTO session_v2 VALUES ('top', '/work', 123000, NULL),
                                           ('child', '/work', 123000, 'top');
             INSERT INTO session_message VALUES ('top', 1, 'user', '{\"text\":\"hello\"}', 1);",
        )
        .unwrap();
        let mut index = crate::history::open(&dir.join("history.db")).unwrap();
        index
            .execute_batch(
                "INSERT INTO sessions(agent,session_id,file_path,title,resume_command) VALUES
                ('opencode:work','child','/manual/child.jsonl','manual child',''),
                ('opencode:work','child','opencode:work://child','synthetic child',''),
                ('opencode:work','import','/manual/import.jsonl','manual import',''),
                ('opencode:work','gone','opencode:work://gone','missing',''),
                ('opencode:other','child','opencode:other://child','other profile','');",
            )
            .unwrap();

        let mut report = super::ScanReport::default();
        super::opencode_scan(&mut index, &path, "opencode:work", &mut report).unwrap();
        assert_eq!(report.pruned, 2);
        let rows = crate::history::list(&index, None, None, None, 10, 0, false).unwrap();
        let mut paths: Vec<_> = rows.iter().map(|row| row.file_path.as_str()).collect();
        paths.sort_unstable();
        assert_eq!(
            paths,
            [
                "/manual/child.jsonl",
                "/manual/import.jsonl",
                "opencode:other://child",
                "opencode:work://top",
            ]
        );
    }

    #[test]
    fn opencode_profile_gets_its_own_database() {
        let base = std::env::temp_dir().join(format!("omnix-sources-oc-{}", std::process::id()));
        std::fs::create_dir_all(base.join(".omnix")).unwrap();
        std::fs::write(
            base.join(".omnix").join("agents.json"),
            r#"{"opencode:akun2":{"label":"Akun 2"}}"#,
        )
        .unwrap();
        let dbs = opencode_dbs(&base);
        assert!(dbs.iter().any(|(agent, db)| {
            agent == "opencode:akun2"
                && db.ends_with("profiles/opencode/akun2/data/opencode/opencode.db")
        }));
        std::fs::remove_dir_all(&base).ok();
    }
}
