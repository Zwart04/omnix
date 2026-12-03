use anyhow::{Context, Result};
use rusqlite::{Connection, params};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const SCHEMA_VERSION: i64 = 3;
const MAX_MESSAGE_CHARS: usize = 8_000;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  session_id TEXT NOT NULL,
  file_path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  cwd TEXT,
  updated_at INTEGER,
  message_count INTEGER NOT NULL DEFAULT 0,
  resume_command TEXT NOT NULL,
  content_hash TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  model TEXT
);
CREATE INDEX IF NOT EXISTS sessions_agent ON sessions(agent);
CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(updated_at);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY,
  session_row_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  ts TEXT,
  text_truncated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_session ON messages(session_row_id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  user_text, assistant_text, tool_text, identifiers,
  tokenize="unicode61 tokenchars '_.-/+'", detail=column
);
"#;

#[derive(Deserialize)]
pub struct TranscriptLine {
    pub role: String,
    pub text: String,
    #[serde(default)]
    pub ts: Option<String>,
}

#[derive(Debug)]
pub struct IndexReport {
    pub files: usize,
    pub messages: usize,
    pub skipped_lines: usize,
}

pub fn open(db_path: &Path) -> Result<Connection> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(db_path)?;
    // Switching journal mode needs an exclusive lock and does not retry, so a
    // concurrent writer must not turn "open" into a hard failure.
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    // Panel reads and a background rescan can overlap; wait instead of failing.
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    let prior: i64 = conn
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM meta WHERE key='schema_version'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    conn.execute_batch(SCHEMA)?;
    ensure_session_columns(&conn)?;
    if prior < 2 {
        migrate_fts(&conn)?;
    }
    conn.execute(
        "INSERT INTO meta(key,value) VALUES('schema_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value <> excluded.value",
        params![SCHEMA_VERSION.to_string()],
    )?;
    Ok(conn)
}

/// Databases created before token accounting get the new columns in place;
/// their values remain zero until the next scan backfills them.
fn ensure_session_columns(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare("SELECT name FROM pragma_table_info('sessions')")?;
    let existing: HashSet<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .collect();
    for (name, decl) in [
        ("input_tokens", "INTEGER NOT NULL DEFAULT 0"),
        ("cache_read_tokens", "INTEGER NOT NULL DEFAULT 0"),
        ("cache_write_tokens", "INTEGER NOT NULL DEFAULT 0"),
        ("output_tokens", "INTEGER NOT NULL DEFAULT 0"),
        ("model", "TEXT"),
    ] {
        if !existing.contains(name) {
            conn.execute(
                &format!("ALTER TABLE sessions ADD COLUMN {name} {decl}"),
                [],
            )?;
        }
    }
    Ok(())
}

pub fn meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
        .ok()
}

pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO meta(key,value) VALUES(?1,?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// `detail=full` stores a position for every token; `detail=column` keeps
/// enough positions for snippets and phrase queries at a fraction of the
/// index size. Rebuild once, copying content before the swap so a failed
/// migration never loses transcript text.
fn migrate_fts(conn: &Connection) -> Result<()> {
    let sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='messages_fts'",
            [],
            |r| r.get(0),
        )
        .ok();
    let Some(sql) = sql else {
        return Ok(());
    };
    if !sql.to_ascii_lowercase().contains("detail=full") {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        DROP TABLE IF EXISTS messages_fts_v2;
        CREATE VIRTUAL TABLE messages_fts_v2 USING fts5(
          user_text, assistant_text, tool_text, identifiers,
          tokenize="unicode61 tokenchars '_.-/+'", detail=column
        );
        INSERT INTO messages_fts_v2(rowid,user_text,assistant_text,tool_text,identifiers)
          SELECT rowid,user_text,assistant_text,tool_text,identifiers FROM messages_fts;
        BEGIN IMMEDIATE;
        DROP TABLE messages_fts;
        ALTER TABLE messages_fts_v2 RENAME TO messages_fts;
        COMMIT;
        "#,
    )?;
    // The freed pages stay in the file until a vacuum. One pass after the
    // one-time migration is cheaper than a smaller index that never shrinks.
    conn.execute_batch("VACUUM")?;
    Ok(())
}

fn jsonl_files(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir).with_context(|| format!("read {}", dir.display()))? {
        let path = entry?.path();
        if path.is_dir() {
            jsonl_files(&path, out)?;
        } else if path.extension().is_some_and(|e| e == "jsonl") {
            out.push(path);
        }
    }
    Ok(())
}

fn collapse(s: &str, max: usize) -> String {
    let mut out = String::new();
    for word in s.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
        if out.chars().count() >= max {
            break;
        }
    }
    out.chars().take(max).collect()
}

fn camel_split(word: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut prev_lower = false;
    for c in word.chars() {
        if c.is_uppercase() && prev_lower && !current.is_empty() {
            parts.push(current.clone());
            current.clear();
        }
        prev_lower = c.is_lowercase() || c.is_ascii_digit();
        current.push(c.to_ascii_lowercase());
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

/// FTS-only identifiers: `resolveTerminalPath` also matches `resolve terminal path`.
fn identifiers(text: &str) -> String {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '-' | '/'))) {
        for part in raw.split(['_', '.', '-', '/']) {
            if part.len() < 2 {
                continue;
            }
            for token in camel_split(part) {
                if token.len() >= 2 && seen.insert(token.clone()) {
                    out.push(token);
                    if out.len() >= 4_000 {
                        return out.join(" ");
                    }
                }
            }
        }
    }
    out.join(" ")
}

fn content_hash(lines: &[TranscriptLine]) -> String {
    let mut hash = Sha256::new();
    for line in lines.iter().take(8) {
        hash.update(b"\0");
        hash.update(line.role.as_bytes());
        hash.update(b"\0");
        hash.update(line.text.as_bytes());
    }
    format!("{:x}", hash.finalize())
}

/// Secrets never reach the index. The scanner is deliberately token-shaped:
/// bearer keys, GitHub/OpenAI tokens, JWTs, and `KEY=value` pairs whose name
/// says it holds a credential. No regex dependency, no backtracking.
pub fn redact(text: &str) -> String {
    fn take_while(text: &str, f: impl Fn(char) -> bool) -> usize {
        text.char_indices()
            .find(|(_, c)| !f(*c))
            .map(|(i, _)| i)
            .unwrap_or(text.len())
    }
    fn secret_at(rest: &str) -> Option<usize> {
        let lower = rest.to_ascii_lowercase();
        for prefix in [
            "sk-",
            "sk-proj-",
            "ghp_",
            "gho_",
            "ghu_",
            "ghs_",
            "ghr_",
            "github_pat_",
        ] {
            if lower.starts_with(prefix) {
                let len = take_while(rest, |c| {
                    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')
                });
                if len >= prefix.len() + 12 {
                    return Some(len);
                }
            }
        }
        if rest.starts_with("AKIA") {
            let len = take_while(rest, |c| c.is_ascii_alphanumeric());
            if len >= 20 {
                return Some(len);
            }
        }
        if rest.starts_with("eyJ") {
            let len = take_while(rest, |c| {
                c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')
            });
            if len >= 30 && rest[..len].matches('.').count() >= 2 {
                return Some(len);
            }
        }
        // LABEL=value / "label": "value" for credential-shaped labels.
        let word_len = take_while(rest, |c| c.is_ascii_alphanumeric() || c == '_');
        if word_len >= 4 {
            let word = rest[..word_len].to_ascii_lowercase();
            let credential = word.contains("secret")
                || word.contains("password")
                || word.contains("passwd")
                || word.contains("api_key")
                || word.contains("apikey")
                || word == "token"
                || word.ends_with("_token")
                || word.ends_with("_key")
                || word == "authorization";
            if credential {
                let after = &rest[word_len..];
                let trimmed = after.trim_start_matches([' ', '\t']);
                if let Some(pair) = trimmed
                    .strip_prefix('=')
                    .or_else(|| trimmed.strip_prefix(':'))
                {
                    let spaced = pair.trim_start_matches([' ', '\t', '"', '\'']);
                    let value_len = take_while(spaced, |c| {
                        !c.is_whitespace() && !matches!(c, '"' | '\'' | ',' | ')' | ']' | '}')
                    });
                    if value_len >= 8 {
                        let consumed = rest.len() - spaced.len() + value_len;
                        return Some(consumed);
                    }
                }
            }
        }
        None
    }

    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < text.len() {
        let rest = &text[index..];
        match secret_at(rest) {
            Some(len) if len > 0 => {
                out.push_str("[redacted]");
                index += len;
            }
            _ => {
                let ch = rest.chars().next().unwrap_or('\0');
                out.push(ch);
                index += ch.len_utf8();
            }
        }
    }
    out
}

pub fn index_dir(
    conn: &mut Connection,
    dir: &Path,
    agent_override: Option<&str>,
    cwd: &str,
) -> Result<IndexReport> {
    let mut files = Vec::new();
    jsonl_files(dir, &mut files)?;
    files.sort();

    let mut report = IndexReport {
        files: 0,
        messages: 0,
        skipped_lines: 0,
    };

    for path in files {
        let raw = fs::read_to_string(&path)
            .with_context(|| format!("read transcript {}", path.display()))?;
        let mut lines = Vec::new();
        for line in raw.lines() {
            if line.trim().is_empty() {
                continue;
            }
            match serde_json::from_str::<TranscriptLine>(line) {
                Ok(parsed) => lines.push(parsed),
                Err(_) => report.skipped_lines += 1,
            }
        }
        if lines.is_empty() {
            continue;
        }

        let file_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("session");
        let agent = agent_override
            .map(str::to_string)
            .or_else(|| {
                path.parent()
                    .and_then(|p| p.file_name())
                    .and_then(|s| s.to_str())
                    .filter(|s| super::agent::launch_cmd(s).is_some())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "unknown".into());

        let title = session_title(&lines, file_name);
        let resume_command = super::agent::resume_command(&agent, file_name).unwrap_or_default();
        let updated_at = file_mtime(&path);
        let hash = content_hash(&lines);

        report.messages += upsert(
            conn,
            &Entry {
                key: &path.to_string_lossy(),
                agent: &agent,
                session_id: file_name,
                title: &title,
                cwd: Some(cwd),
                updated_at,
                resume_command: &resume_command,
                hash: &hash,
                lines: &lines,
                usage: Usage::default(),
            },
        )?;
        report.files += 1;
    }
    Ok(report)
}

#[derive(Debug)]
pub struct SessionRow {
    pub agent: String,
    pub session_id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub updated_at: Option<i64>,
    pub message_count: i64,
    pub resume_command: String,
    pub file_path: String,
    pub model: Option<String>,
    pub preview: String,
}

/// Shared WHERE clause for the history panel's list and count queries.
fn push_filters(
    sql: &mut String,
    params: &mut Vec<Box<dyn rusqlite::ToSql>>,
    agent: Option<&str>,
    cwd_prefix: Option<&str>,
    query: Option<&str>,
) {
    if let Some(agent) = agent.filter(|a| !a.is_empty() && *a != "all") {
        sql.push_str(" AND s.agent = ?");
        params.push(Box::new(agent.to_string()));
    }
    if let Some(prefix) = cwd_prefix.filter(|p| !p.is_empty()) {
        sql.push_str(" AND (s.cwd = ? OR s.cwd LIKE ? || '/%' OR s.cwd LIKE ? || '\\%')");
        params.push(Box::new(prefix.to_string()));
        params.push(Box::new(prefix.to_string()));
        params.push(Box::new(prefix.to_string()));
    }
    if let Some(query) = query.filter(|q| !q.trim().is_empty()) {
        sql.push_str(" AND (s.title LIKE ? OR s.session_id LIKE ? OR s.cwd LIKE ?)");
        let like = format!("%{}%", query.trim());
        params.push(Box::new(like.clone()));
        params.push(Box::new(like.clone()));
        params.push(Box::new(like));
    }
}

/// Session browser for the right-hand history panel.
pub fn list(
    conn: &Connection,
    agent: Option<&str>,
    cwd_prefix: Option<&str>,
    query: Option<&str>,
    limit: usize,
) -> Result<Vec<SessionRow>> {
    let mut sql = String::from(
        "SELECT s.agent, s.session_id, s.title, s.cwd, s.updated_at, s.message_count,
                s.resume_command, s.file_path, s.model,
                COALESCE((SELECT substr(f.user_text, 1, 220) FROM messages m
                          JOIN messages_fts f ON f.rowid = m.id
                          WHERE m.session_row_id = s.id AND m.role = 'user'
                          ORDER BY m.id DESC LIMIT 1), '')
         FROM sessions s WHERE 1=1",
    );
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    push_filters(&mut sql, &mut params, agent, cwd_prefix, query);
    sql.push_str(" ORDER BY s.updated_at DESC, s.id DESC LIMIT ?");
    params.push(Box::new(limit.clamp(1, 500) as i64));

    let mut stmt = conn.prepare(&sql)?;
    let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok(SessionRow {
            agent: row.get(0)?,
            session_id: row.get(1)?,
            title: row.get(2)?,
            cwd: row.get(3)?,
            updated_at: row.get(4)?,
            message_count: row.get(5)?,
            resume_command: row.get(6)?,
            file_path: row.get(7)?,
            model: row.get(8)?,
            preview: row
                .get::<_, String>(9)?
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
        })
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

/// Total sessions matching the panel filters, so the summary reflects the
/// active search and scope instead of the global scan totals.
pub fn count(
    conn: &Connection,
    agent: Option<&str>,
    cwd_prefix: Option<&str>,
    query: Option<&str>,
) -> Result<i64> {
    let mut sql = String::from("SELECT COUNT(*) FROM sessions s WHERE 1=1");
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    push_filters(&mut sql, &mut params, agent, cwd_prefix, query);
    let mut stmt = conn.prepare(&sql)?;
    let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    Ok(stmt.query_row(refs.as_slice(), |row| row.get(0))?)
}

/// Remove one session from the local index. The agent transcript on disk is
/// left untouched; a later rescan can index it again.
pub fn remove_session(conn: &Connection, agent: &str, session_id: &str) -> Result<bool> {
    let row: Option<i64> = conn
        .query_row(
            "SELECT id FROM sessions WHERE agent = ?1 AND session_id = ?2",
            params![agent, session_id],
            |row| row.get(0),
        )
        .ok();
    let Some(row_id) = row else {
        return Ok(false);
    };
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE session_row_id = ?1)",
        params![row_id],
    )?;
    tx.execute(
        "DELETE FROM messages WHERE session_row_id = ?1",
        params![row_id],
    )?;
    tx.execute("DELETE FROM sessions WHERE id = ?1", params![row_id])?;
    tx.commit()?;
    Ok(true)
}

/// Drop indexed sessions that the source database no longer has, including
/// child sessions and rows removed from OpenCode itself.
pub fn prune_opencode(conn: &Connection, agent: &str, keep: &HashSet<String>) -> Result<usize> {
    let keep: Vec<&str> = keep.iter().map(String::as_str).collect();
    let mut stale = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT session_id FROM sessions WHERE agent = ?1")?;
        let rows = stmt.query_map([agent], |row| row.get::<_, String>(0))?;
        for row in rows {
            let session_id = row?;
            if !keep.contains(&session_id.as_str()) {
                stale.push(session_id);
            }
        }
    }
    for session_id in &stale {
        remove_session(conn, agent, session_id)?;
    }
    Ok(stale.len())
}

#[derive(Debug)]
pub struct ProjectRow {
    pub path: String,
    pub sessions: i64,
    pub messages: i64,
    pub updated_at: Option<i64>,
    pub agents: String,
}

/// Distinct working directories, the way the left project tree groups sessions.
pub fn projects(conn: &Connection, limit: usize) -> Result<Vec<ProjectRow>> {
    let mut stmt = conn.prepare(
        "SELECT cwd, COUNT(*), COALESCE(SUM(message_count), 0), MAX(updated_at),
                GROUP_CONCAT(DISTINCT agent)
         FROM sessions WHERE cwd IS NOT NULL AND cwd <> ''
         GROUP BY cwd ORDER BY MAX(updated_at) DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit.clamp(1, 300) as i64], |row| {
        Ok(ProjectRow {
            path: row.get(0)?,
            sessions: row.get(1)?,
            messages: row.get(2)?,
            updated_at: row.get(3)?,
            agents: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
        })
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[derive(Debug)]
pub struct AgentCount {
    pub agent: String,
    pub sessions: i64,
    pub messages: i64,
}

pub fn agent_counts(conn: &Connection) -> Result<Vec<AgentCount>> {
    let mut stmt = conn.prepare(
        "SELECT agent, COUNT(*), COALESCE(SUM(message_count), 0)
         FROM sessions GROUP BY agent ORDER BY COUNT(*) DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(AgentCount {
            agent: row.get(0)?,
            sessions: row.get(1)?,
            messages: row.get(2)?,
        })
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

/// Token counters reported by an agent transcript. `input` is uncached prompt
/// text, so prompt tokens = input + cache_read + cache_write.
#[derive(Debug, Default, Clone)]
pub struct Usage {
    pub input: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub output: i64,
    pub model: Option<String>,
}

pub struct Entry<'a> {
    pub key: &'a str,
    pub agent: &'a str,
    pub session_id: &'a str,
    pub title: &'a str,
    pub cwd: Option<&'a str>,
    pub updated_at: i64,
    pub resume_command: &'a str,
    pub hash: &'a str,
    pub lines: &'a [TranscriptLine],
    pub usage: Usage,
}

pub fn session_title(lines: &[TranscriptLine], fallback: &str) -> String {
    lines
        .iter()
        .find(|l| l.role == "user")
        .map(|l| collapse(&l.text, 80))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

pub fn file_mtime(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// One row per transcript/session: replace messages, keep the session row fresh.
pub fn upsert(conn: &mut Connection, entry: &Entry) -> Result<usize> {
    // IMMEDIATE takes the write lock up front: a deferred transaction that reads
    // first gets SQLITE_BUSY_SNAPSHOT at once and would ignore busy_timeout.
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let old_id: Option<i64> = tx
        .query_row(
            "SELECT id FROM sessions WHERE file_path = ?1",
            params![entry.key],
            |r| r.get(0),
        )
        .ok();
    if let Some(id) = old_id {
        tx.execute(
            "DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE session_row_id = ?1)",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM messages WHERE session_row_id = ?1",
            params![id],
        )?;
    }
    tx.execute(
        r#"INSERT INTO sessions(agent,session_id,file_path,title,cwd,updated_at,message_count,resume_command,content_hash,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,model)
           VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
           ON CONFLICT(file_path) DO UPDATE SET
             agent=excluded.agent, session_id=excluded.session_id, title=excluded.title,
             cwd=excluded.cwd, updated_at=excluded.updated_at,
             message_count=excluded.message_count, resume_command=excluded.resume_command,
             content_hash=excluded.content_hash, input_tokens=excluded.input_tokens,
             cache_read_tokens=excluded.cache_read_tokens,
             cache_write_tokens=excluded.cache_write_tokens,
             output_tokens=excluded.output_tokens, model=excluded.model"#,
        params![
            entry.agent,
            entry.session_id,
            entry.key,
            entry.title,
            entry.cwd,
            entry.updated_at,
            entry.lines.len() as i64,
            entry.resume_command,
            entry.hash,
            entry.usage.input,
            entry.usage.cache_read,
            entry.usage.cache_write,
            entry.usage.output,
            entry.usage.model
        ],
    )?;
    let session_row: i64 = tx.query_row(
        "SELECT id FROM sessions WHERE file_path = ?1",
        params![entry.key],
        |r| r.get(0),
    )?;

    let mut insert_msg = tx.prepare(
        "INSERT INTO messages(session_row_id, role, ts, text_truncated) VALUES(?1,?2,?3,?4)",
    )?;
    let mut insert_fts = tx.prepare(
        "INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers) VALUES(?1,?2,?3,?4,?5)",
    )?;
    let mut stored = 0usize;
    for line in entry.lines {
        let truncated = line.text.chars().count() > MAX_MESSAGE_CHARS;
        let text: String = redact(&line.text).chars().take(MAX_MESSAGE_CHARS).collect();
        insert_msg.execute(params![
            session_row,
            line.role,
            line.ts,
            if truncated { 1 } else { 0 }
        ])?;
        let id = tx.last_insert_rowid();
        let (user, assistant, tool) = match line.role.as_str() {
            "user" => (text.as_str(), "", ""),
            "assistant" => ("", text.as_str(), ""),
            "tool" => ("", "", text.as_str()),
            _ => ("", "", ""),
        };
        insert_fts.execute(params![id, user, assistant, tool, identifiers(&text)])?;
        stored += 1;
    }
    drop(insert_msg);
    drop(insert_fts);
    tx.commit()?;
    Ok(stored)
}

#[derive(Debug)]
pub struct Hit {
    pub agent: String,
    pub session_id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub updated_at: Option<i64>,
    pub snippet: String,
    pub resume_command: String,
    pub score: f64,
}

/// Tokenizer keeps `.` inside tokens, so `resolveTerminalPath.` is one term.
/// Strip edge punctuation from the query side to match the stored token.
fn clean_term(term: &str) -> &str {
    term.trim_matches(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '-' | '/' | '+')))
}

fn quoted_terms(query: &str) -> Vec<String> {
    query
        .split_whitespace()
        .map(clean_term)
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect()
}

fn attempts(query: &str) -> Vec<String> {
    let terms = quoted_terms(query);
    let mut out = Vec::new();
    if terms.len() > 1 {
        out.push(terms.join(" "));
        out.push(terms.join(" AND "));
    }
    out.push(terms.join(" OR "));
    out.push(
        terms
            .iter()
            .map(|t| format!("{t}*"))
            .collect::<Vec<_>>()
            .join(" OR "),
    );
    out
}

pub fn search(
    conn: &Connection,
    query: &str,
    agent: Option<&str>,
    conversation_only: bool,
    newest_first: bool,
    limit: usize,
) -> Result<Vec<Hit>> {
    let limit = limit.clamp(1, 100);
    let mut last_error = None;
    let mut empty_result: Option<Vec<Hit>> = None;
    for fts_query in attempts(query) {
        let scoped = if conversation_only {
            format!("{{user_text assistant_text}}: ({fts_query})")
        } else {
            fts_query
        };
        let sql = format!(
            r#"SELECT s.agent, s.session_id, s.title, s.cwd, s.updated_at, s.resume_command,
                      snippet(messages_fts, -1, '[', ']', '…', 12) AS snip,
                      bm25(messages_fts, 1.0, 1.0, 0.35, 0.5) AS rank
               FROM messages_fts f
               JOIN messages m ON m.id = f.rowid
               JOIN sessions s ON s.id = m.session_row_id
               WHERE messages_fts MATCH ?1 AND m.role != 'tool'
                 AND (?2 IS NULL OR s.agent = ?2)
               ORDER BY {}
               LIMIT ?3"#,
            if newest_first {
                "s.updated_at DESC, rank"
            } else {
                "rank ASC"
            }
        );
        let mut stmt = match conn.prepare(&sql) {
            Ok(stmt) => stmt,
            Err(e) => {
                last_error = Some(e);
                continue;
            }
        };
        let rows = stmt.query_map(params![scoped, agent, (limit * 8) as i64], |row| {
            Ok(Hit {
                agent: row.get(0)?,
                session_id: row.get(1)?,
                title: row.get(2)?,
                cwd: row.get(3)?,
                updated_at: row.get(4)?,
                resume_command: row.get(5)?,
                snippet: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
                score: -row.get::<_, f64>(7)?,
            })
        });
        let mut hits = Vec::new();
        let mut seen = HashSet::new();
        match rows {
            Ok(rows) => {
                for hit in rows {
                    let hit = hit?;
                    if seen.insert(hit.session_id.clone()) {
                        hits.push(hit);
                        if hits.len() >= limit {
                            break;
                        }
                    }
                }
                if hits.is_empty() {
                    empty_result = Some(hits);
                    continue;
                }
                return Ok(hits);
            }
            Err(e) => {
                last_error = Some(e);
                continue;
            }
        }
    }
    if let Some(hits) = empty_result {
        return Ok(hits);
    }
    Err(last_error
        .map(anyhow::Error::from)
        .unwrap_or_else(|| anyhow::anyhow!("search failed")))
}

#[derive(Debug)]
pub struct Transcript {
    pub title: String,
    pub cwd: Option<String>,
    pub messages: usize,
    pub text: String,
}

/// Rebuild a session transcript from the index for agent-to-agent handoff.
/// `focused` keeps only the tail (the stopping point), `full` keeps everything.
pub fn transcript(
    conn: &Connection,
    agent: &str,
    session_id: &str,
    focused: bool,
) -> Result<Transcript> {
    let (row_id, title, cwd): (i64, String, Option<String>) = conn
        .query_row(
            "SELECT id, title, cwd FROM sessions WHERE agent = ?1 AND session_id = ?2
             ORDER BY updated_at DESC, id DESC LIMIT 1",
            params![agent, session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .with_context(|| format!("session {agent}/{session_id} is not indexed yet"))?;

    let limit = if focused { 40i64 } else { -1 };
    let mut stmt = conn.prepare(
        "SELECT m.role,
                COALESCE(NULLIF(f.user_text, ''), NULLIF(f.assistant_text, ''),
                         NULLIF(f.tool_text, ''), '')
         FROM messages m JOIN messages_fts f ON f.rowid = m.id
         WHERE m.session_row_id = ?1 ORDER BY m.id DESC LIMIT ?2",
    )?;
    let mut rows: Vec<(String, String)> = stmt
        .query_map(params![row_id, limit], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .filter_map(Result::ok)
        .filter(|(_, text)| !text.trim().is_empty())
        .collect();
    rows.reverse();

    let mut text = String::new();
    for (role, body) in &rows {
        let clipped: String = body.trim().chars().take(6_000).collect();
        text.push_str(&format!("### {role}\n\n{clipped}\n\n"));
        if text.len() > 160_000 {
            text.push_str("_(truncated)_\n");
            break;
        }
    }

    Ok(Transcript {
        title,
        cwd,
        messages: rows.len(),
        text,
    })
}

pub fn status(conn: &Connection, db_path: &Path) -> Result<(i64, i64, u64)> {
    let sessions: i64 = conn.query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0))?;
    let messages: i64 = conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))?;
    let bytes = fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    Ok((sessions, messages, bytes))
}

/// Drop indexed sessions whose transcript file is gone. Only agents whose
/// source root was walked are touched, and a folder we cannot read keeps its
/// rows: a permission error must never look like a deleted transcript.
pub fn prune_missing(
    conn: &mut Connection,
    agents: &[&str],
    keep: &HashSet<String>,
) -> Result<usize> {
    let mut stale = Vec::new();
    for agent in agents {
        let mut stmt = conn.prepare("SELECT id, file_path FROM sessions WHERE agent=?1")?;
        let rows = stmt.query_map([agent], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (id, path) = row?;
            if keep.contains(&path) {
                continue;
            }
            let parent = Path::new(&path).parent();
            let gone = match parent {
                Some(dir) => match fs::read_dir(dir) {
                    Ok(_) => true,
                    Err(_) => !dir.exists(),
                },
                None => false,
            };
            if gone {
                stale.push(id);
            }
        }
    }
    if stale.is_empty() {
        return Ok(0);
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    for id in &stale {
        tx.execute(
            "DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE session_row_id = ?1)",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM messages WHERE session_row_id = ?1",
            params![id],
        )?;
        tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?;
    }
    tx.commit()?;
    Ok(stale.len())
}

/// Post-scan housekeeping: truncate the WAL and vacuum only when free pages
/// make the file noticeably larger than its contents. Returns bytes reclaimed.
pub fn maintain(conn: &Connection) -> Result<u64> {
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA optimize;")?;
    let free: i64 = conn
        .query_row("PRAGMA freelist_count", [], |row| row.get(0))
        .unwrap_or(0);
    let page: i64 = conn
        .query_row("PRAGMA page_size", [], |row| row.get(0))
        .unwrap_or(0);
    let freed = free.max(0) as u64 * page.max(0) as u64;
    if freed >= 8 << 20 {
        conn.execute_batch("VACUUM")?;
        return Ok(freed);
    }
    Ok(0)
}

/// Force a compact pass, for `omnix history compact` after deleting transcripts.
pub fn compact(conn: &Connection) -> Result<()> {
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA optimize;")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "omnix-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn migrates_full_fts_to_column_and_keeps_search() {
        let dir = temp_dir("fts-migrate");
        let db = dir.join("history.db");
        {
            let conn = Connection::open(&db).unwrap();
            let old_schema = SCHEMA.replace("detail=column", "detail=full");
            conn.execute_batch(&old_schema).unwrap();
            conn.execute(
                "INSERT INTO meta(key,value) VALUES('schema_version','1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions(id,agent,session_id,file_path,title,resume_command)
                 VALUES(1,'codex','s1','/tmp/transcript.jsonl','t','codex resume s1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages(id,session_row_id,role,text_truncated)
                 VALUES(1,1,'assistant',0)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers)
                 VALUES(1,'','blank restore needle','','needle')",
                [],
            )
            .unwrap();
        }
        let conn = open(&db).unwrap();
        let sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE name='messages_fts'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(sql.contains("detail=column"));
        let hits = search(&conn, "blank", None, false, false, 5).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("blank"));
        let version: String = conn
            .query_row(
                "SELECT value FROM meta WHERE key='schema_version'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION.to_string());
    }

    #[test]
    fn index_and_search_finds_session_with_resume_command() {
        let dir = temp_dir("history");
        let tx_dir = dir.join("transcripts").join("codex");
        fs::create_dir_all(&tx_dir).unwrap();
        let mut f = fs::File::create(tx_dir.join("abc-123.jsonl")).unwrap();
        writeln!(
            f,
            r#"{{"role":"user","text":"where is resolveTerminalPath defined?","ts":"2026-01-01T00:00:00Z"}}"#
        )
        .unwrap();
        writeln!(
            f,
            r#"{{"role":"assistant","text":"It is in terminal path resolution.","ts":"2026-01-01T00:00:01Z"}}"#
        )
        .unwrap();
        writeln!(
            f,
            r#"{{"role":"tool","text":"secret tool output","ts":"2026-01-01T00:00:02Z"}}"#
        )
        .unwrap();

        let db = dir.join("history.sqlite");
        let mut conn = open(&db).unwrap();
        let report = index_dir(&mut conn, &dir.join("transcripts"), None, "/repo").unwrap();
        assert_eq!(report.files, 1);
        assert_eq!(report.messages, 3);

        assert_eq!(count(&conn, None, None, None).unwrap(), 1);
        assert_eq!(count(&conn, Some("codex"), None, None).unwrap(), 1);
        assert_eq!(count(&conn, Some("claude"), None, None).unwrap(), 0);
        assert_eq!(count(&conn, None, Some("/repo"), None).unwrap(), 1);
        assert_eq!(count(&conn, None, None, Some("resolve")).unwrap(), 1);
        assert_eq!(count(&conn, None, None, Some("nothing")).unwrap(), 0);

        let hits = search(&conn, "resolveTerminalPath", None, false, false, 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].agent, "codex");
        assert_eq!(hits[0].resume_command, "codex resume abc-123");
        assert!(hits[0].snippet.contains("[resolveTerminalPath]"));

        let tool_hits = search(&conn, "secret", None, false, false, 10).unwrap();
        assert_eq!(tool_hits.len(), 0, "tool rows are not search results");

        let tool_scope = search(&conn, "secret", None, true, false, 10).unwrap();
        assert_eq!(tool_scope.len(), 0, "conversation scope excludes tool rows");

        let scoped = search(&conn, "resolveTerminalPath", None, true, false, 10).unwrap();
        assert_eq!(
            scoped.len(),
            1,
            "user text stays searchable in conversation scope"
        );
    }

    #[test]
    fn transcript_keeps_recent_messages_for_handoff() {
        let dir = temp_dir("transcript");
        let db = dir.join("history.sqlite");
        let conn = open(&db).unwrap();
        conn.execute(
            "INSERT INTO sessions(id,agent,session_id,file_path,title,cwd,resume_command)
             VALUES(1,'codex','s1','/tmp/s1.jsonl','fix tabs','/repo','codex resume s1')",
            [],
        )
        .unwrap();
        for i in 1..=45 {
            conn.execute(
                "INSERT INTO messages(id,session_row_id,role,text_truncated)
                 VALUES(?1,1,'user',0)",
                [i],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers)
                 VALUES(?1,?2,'','','')",
                rusqlite::params![i, format!("msg-{i}")],
            )
            .unwrap();
        }

        let focused = transcript(&conn, "codex", "s1", true).unwrap();
        assert_eq!(focused.title, "fix tabs");
        assert_eq!(focused.cwd.as_deref(), Some("/repo"));
        assert_eq!(focused.messages, 40, "focused keeps the last 40 messages");
        assert!(focused.text.contains("msg-45"), "newest message survives");
        assert!(!focused.text.contains("msg-1\n"), "focused drops the start");

        let full = transcript(&conn, "codex", "s1", false).unwrap();
        assert_eq!(full.messages, 45);
        assert!(
            full.text.contains("msg-1\n"),
            "full keeps the whole session"
        );
    }

    #[test]
    fn trailing_punctuation_and_camel_case_still_match() {
        let dir = temp_dir("punct");
        let tx_dir = dir.join("transcripts");
        fs::create_dir_all(&tx_dir).unwrap();
        let mut f = fs::File::create(tx_dir.join("s2.jsonl")).unwrap();
        writeln!(
            f,
            r#"{{"role":"assistant","text":"It reattaches resolveTerminalPath."}}"#
        )
        .unwrap();
        let db = dir.join("history.sqlite");
        let mut conn = open(&db).unwrap();
        index_dir(&mut conn, &tx_dir, Some("claude"), "/repo").unwrap();

        let hits = search(&conn, "resolveTerminalPath", None, false, false, 10).unwrap();
        assert_eq!(hits.len(), 1, "prefix fallback ignores the trailing dot");

        let words = search(&conn, "resolve terminal", None, false, false, 10).unwrap();
        assert_eq!(words.len(), 1, "identifiers column supplies split words");
    }

    #[test]
    fn cwd_prefix_matches_both_separators() {
        let dir = temp_dir("cwd-prefix");
        let db = dir.join("history.sqlite");
        let conn = open(&db).unwrap();
        for (id, cwd) in [(1, "C:\\repo"), (2, "C:\\repo\\sub")] {
            conn.execute(
                "INSERT INTO sessions(id,agent,session_id,file_path,title,cwd,resume_command)
                 VALUES(?1,'codex',?2,?3,'t',?4,'codex resume x')",
                rusqlite::params![id, format!("s{id}"), format!("/tmp/s{id}.jsonl"), cwd],
            )
            .unwrap();
        }
        assert_eq!(count(&conn, None, Some("C:\\repo"), None).unwrap(), 2);
        assert_eq!(count(&conn, None, Some("C:\\other"), None).unwrap(), 0);
    }

    #[test]
    fn phrase_falls_back_to_terms() {
        let dir = temp_dir("fallback");
        let tx_dir = dir.join("transcripts");
        fs::create_dir_all(&tx_dir).unwrap();
        let mut f = fs::File::create(tx_dir.join("s1.jsonl")).unwrap();
        writeln!(
            f,
            r#"{{"role":"assistant","text":"blank restore path is handled here"}}"#
        )
        .unwrap();
        let db = dir.join("history.sqlite");
        let mut conn = open(&db).unwrap();
        index_dir(&mut conn, &tx_dir, Some("claude"), "/repo").unwrap();
        let hits = search(&conn, "blank restore", None, true, false, 10).unwrap();
        assert_eq!(hits.len(), 1);
    }

    #[test]
    fn secrets_are_redacted_before_the_index() {
        let dir = temp_dir("redact");
        let tx_dir = dir.join("transcripts").join("codex");
        fs::create_dir_all(&tx_dir).unwrap();
        let mut f = fs::File::create(tx_dir.join("s1.jsonl")).unwrap();
        writeln!(
            f,
            r#"{{"role":"user","text":"key sk-abcdefghijklmnop and SUPABASE_SERVICE_ROLE_KEY=verysecretvalue"}}"#
        )
        .unwrap();
        drop(f);
        let db = dir.join("history.db");
        let mut conn = open(&db).unwrap();
        index_dir(&mut conn, &dir.join("transcripts"), None, "/tmp").unwrap();
        assert!(
            search(&conn, "abcdefghijklmnop", None, false, false, 5)
                .unwrap()
                .is_empty(),
            "raw key must not be searchable"
        );
        assert!(
            search(&conn, "verysecretvalue", None, false, false, 5)
                .unwrap()
                .is_empty(),
            "env secret must not be searchable"
        );
        assert!(
            !search(&conn, "redacted", None, false, false, 5)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            redact("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghij"),
            "Authorization: Bearer [redacted]"
        );
        fs::remove_dir_all(&dir).ok();
    }
}
