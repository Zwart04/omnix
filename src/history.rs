use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const SCHEMA_VERSION: i64 = 5;
/// Bump when transcript usage extraction changes. Old sessions keep their FTS
/// entries while the next available scan refreshes just their usage columns.
pub(crate) const USAGE_VERSION: i64 = 2;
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
  model TEXT,
  cost_usd REAL,
  usage_version INTEGER NOT NULL DEFAULT 0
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

fn schema_version(conn: &Connection) -> Result<i64> {
    let has_meta: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta')",
        [],
        |r| r.get(0),
    )?;
    if !has_meta {
        return Ok(0);
    }
    Ok(conn
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM meta WHERE key='schema_version'",
            [],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

/// Normal panel reads neither initialize the schema nor compete for the writer lock.
/// Keep first-run and upgrade behavior, but only use the writer for that setup.
#[cfg(any(feature = "gui", test))]
pub fn open_reader(db_path: &Path) -> Result<Connection> {
    let read_only =
        || Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY);
    if db_path.try_exists()? {
        let conn = read_only()?;
        if schema_version(&conn)? >= SCHEMA_VERSION {
            return Ok(conn);
        }
    }
    drop(open(db_path)?);
    Ok(read_only()?)
}

pub fn open(db_path: &Path) -> Result<Connection> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut conn = Connection::open(db_path)?;
    // Switching journal mode needs an exclusive lock and does not retry, so a
    // concurrent writer must not turn "open" into a hard failure.
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    // Panel reads and a background rescan can overlap; wait instead of failing.
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    if schema_version(&conn)? >= SCHEMA_VERSION {
        return Ok(conn);
    }
    // A first read can initialize/upgrade concurrently with a scan. Check again
    // under the writer lock so only one opener ever copies or swaps FTS tables.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let prior = schema_version(&tx)?;
    if prior >= SCHEMA_VERSION {
        tx.commit()?;
        return Ok(conn);
    }
    tx.execute_batch(SCHEMA)?;
    ensure_session_columns(&tx)?;
    let rebuilt = prior < 2 && migrate_fts(&tx)?;
    migrate_credential_messages(&tx)?;
    migrate_titles(&tx)?;
    // Unknown roles in old manual imports had empty message columns but
    // still contributed private text to the searchable identifiers column.
    tx.execute(
        "DELETE FROM messages_fts WHERE rowid IN
        (SELECT id FROM messages WHERE role NOT IN ('user','assistant','tool'))",
        [],
    )?;
    // The old Claude parser let sidechain records overwrite cwd/session ID.
    // Reparse these sources once when available, even if mtime is unchanged.
    tx.execute(
        "UPDATE sessions SET usage_version=-1 WHERE agent='claude' OR agent GLOB 'claude:*'",
        [],
    )?;
    tx.execute(
        "INSERT INTO meta(key,value) VALUES('schema_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value <> excluded.value",
        params![SCHEMA_VERSION.to_string()],
    )?;
    tx.commit()?;
    if rebuilt {
        conn.execute_batch("VACUUM")?;
    }
    Ok(conn)
}

// Repair the old scanner's two documented but missed forms without a source
// rescan. Drive iteration from messages (not the FTS table being updated).
fn migrate_credential_messages(conn: &Connection) -> Result<()> {
    let mut select = conn.prepare("SELECT m.id,m.role,
        CASE m.role WHEN 'user' THEN f.user_text WHEN 'assistant' THEN f.assistant_text ELSE f.tool_text END AS body
        FROM messages m CROSS JOIN messages_fts f ON f.rowid=m.id
        WHERE m.role IN ('user','assistant','tool') AND
        (instr(body, char(34)) OR instr(body, char(39)) OR body LIKE '%bearer%') ORDER BY m.id")?;
    let mut update = conn.prepare(
        "UPDATE messages_fts SET user_text=?1, assistant_text=?2,
        tool_text=?3, identifiers=?4 WHERE rowid=?5",
    )?;
    let mut rows = select.query([])?;
    while let Some(row) = rows.next()? {
        let text: String = row.get(2)?;
        let safe = redact(&text);
        if safe != text {
            let role: String = row.get(1)?;
            let body = |name| if role == name { safe.as_str() } else { "" };
            update.execute(params![
                body("user"),
                body("assistant"),
                body("tool"),
                identifiers(&safe),
                row.get::<_, i64>(0)?
            ])?;
        }
    }
    Ok(())
}

// Old generated titles were clipped *before* redaction. A clipped key may be
// too short to recognize on its own. Recover the prefix from the redacted
// first user message; leave unrelated custom titles alone.
fn migrate_titles(conn: &Connection) -> Result<()> {
    let mut titles = conn.prepare(
        "SELECT s.id, s.title, CASE WHEN length(s.title)=80 THEN
        (SELECT f.user_text FROM messages m JOIN messages_fts f ON f.rowid=m.id
         WHERE m.session_row_id=s.id AND m.role='user' ORDER BY m.id LIMIT 1) END
        FROM sessions s ORDER BY s.id",
    )?;
    let mut rows = titles.query([])?;
    let mut update = conn.prepare("UPDATE sessions SET title=?1 WHERE id=?2")?;
    while let Some(row) = rows.next()? {
        let title: String = row.get(1)?;
        let first: Option<String> = row.get(2)?;
        let mut fixed = redact(&title);
        if let Some(first) = first.as_deref() {
            let safe = collapse(first, 80 + "[redacted]".len());
            // A clipped credential is no longer recognizable on its own. Match
            // the safe prefix up to the divergent marker, including when an
            // earlier credential in the same title was already scrubbed.
            for (at, _) in safe.match_indices("[redacted]") {
                if fixed
                    .strip_prefix(&safe[..at])
                    .is_some_and(|tail| !tail.is_empty() && !tail.starts_with("[redacted]"))
                {
                    fixed = format!("{}[redacted]", &safe[..at]);
                    break;
                }
            }
        }
        if fixed != title {
            update.execute(params![fixed, row.get::<_, i64>(0)?])?;
        }
    }
    Ok(())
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
        ("cost_usd", "REAL"),
        ("usage_version", "INTEGER NOT NULL DEFAULT 0"),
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

/// `detail=full` stores a position for every token; `detail=column` keeps
/// enough positions for snippets and phrase queries at a fraction of the
/// index size. Rebuild once, copying content before the swap so a failed
/// migration never loses transcript text.
fn migrate_fts(conn: &Connection) -> Result<bool> {
    let sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='messages_fts'",
            [],
            |r| r.get(0),
        )
        .ok();
    let Some(sql) = sql else {
        return Ok(false);
    };
    if !sql.to_ascii_lowercase().contains("detail=full") {
        return Ok(false);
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
        DROP TABLE messages_fts;
        ALTER TABLE messages_fts_v2 RENAME TO messages_fts;
        "#,
    )?;
    Ok(true)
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

/// Best-effort scrubbing of known credential shapes, not a general secret detector:
/// bearer keys, GitHub/OpenAI tokens, JWTs, and `KEY=value` pairs whose name
/// says it holds a credential. No regex dependency, no backtracking.
pub fn redact(text: &str) -> String {
    fn take_while(text: &str, f: impl Fn(char) -> bool) -> usize {
        text.char_indices()
            .find(|(_, c)| !f(*c))
            .map(|(i, _)| i)
            .unwrap_or(text.len())
    }
    fn secret_at(rest: &str, word_start: bool) -> Option<usize> {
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
            if rest
                .get(..prefix.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
            {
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
        if !word_start {
            return None;
        }
        let word_len = take_while(rest, |c| c.is_ascii_alphanumeric() || c == '_');
        if word_len >= 4 {
            let word = rest[..word_len].to_ascii_lowercase();
            let credential = word.contains("secret")
                || word.contains("password")
                || word.contains("passwd")
                || word.contains("api_key")
                || word.contains("apikey")
                || word.ends_with("token")
                || word.ends_with("_key")
                || word.ends_with("authorization");
            if word == "bearer" && rest[word_len..].starts_with([' ', '\t']) {
                let value = rest[word_len..].trim_start_matches([' ', '\t']);
                let len = take_while(value, |c| {
                    c.is_ascii_alphanumeric()
                        || matches!(c, '-' | '.' | '_' | '~' | '+' | '/' | '=')
                });
                if len >= 8 {
                    return Some(rest.len() - value.len() + len);
                }
            }
            if credential {
                let after = &rest[word_len..];
                let trimmed = after
                    .trim_start_matches(['"', '\''])
                    .trim_start_matches([' ', '\t']);
                if let Some(pair) = trimmed
                    .strip_prefix('=')
                    .or_else(|| trimmed.strip_prefix(':'))
                {
                    let value = pair.trim_start_matches([' ', '\t']);
                    let (spaced, value_len) = if let Some(q @ ('"' | '\'')) = value.chars().next() {
                        let inner = &value[1..];
                        let mut escaped = false;
                        let end = inner
                            .char_indices()
                            .find_map(|(i, c)| {
                                if !escaped && c == q {
                                    return Some(i + 1);
                                }
                                escaped = !escaped && c == '\\';
                                None
                            })
                            .unwrap_or(inner.len());
                        (inner, end)
                    } else {
                        (
                            value,
                            take_while(value, |c| {
                                !c.is_whitespace()
                                    && !matches!(c, '"' | '\'' | ',' | ')' | ']' | '}')
                            }),
                        )
                    };
                    if value_len >= 8 && &spaced[..value_len] != "[redacted" {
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
        let word_start = index == 0
            || !matches!(text.as_bytes()[index - 1], b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_');
        match secret_at(rest, word_start) {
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

#[cfg(any(feature = "gui", test))]
#[derive(Debug)]
pub struct SessionRow {
    pub row_id: i64,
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
#[cfg(any(feature = "gui", test))]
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
        // Unix paths are case-sensitive and a backslash is a filename byte.
        // Windows accepts either separator and uses case-insensitive drive/UNC paths.
        let windows = cfg!(windows)
            || prefix.starts_with(r"\\")
            || (prefix.as_bytes().get(1) == Some(&b':')
                && matches!(prefix.as_bytes().get(2), Some(b'/' | b'\\')));
        let (column, prefix) = if windows {
            let normalized = prefix.replace('\\', "/").to_ascii_lowercase();
            // Verbatim paths are common from Windows canonicalize(). Treat
            // only leading //?/ and //?/UNC/ as namespace prefixes.
            let cwd = "lower(replace(s.cwd, '\\', '/'))";
            let column = format!(
                "(CASE WHEN substr({cwd},1,8)='//?/unc/' THEN '//' || substr({cwd},9)
                WHEN substr({cwd},1,4)='//?/' THEN substr({cwd},5) ELSE {cwd} END)"
            );
            let prefix = if let Some(unc) = normalized.strip_prefix("//?/unc/") {
                format!("//{unc}")
            } else {
                normalized
                    .strip_prefix("//?/")
                    .unwrap_or(&normalized)
                    .to_owned()
            };
            (column, prefix)
        } else {
            ("s.cwd".to_owned(), prefix.to_owned())
        };
        let base = prefix.trim_end_matches('/');
        sql.push_str(&format!(" AND ({column} = ? OR instr({column}, ?) = 1)"));
        params.push(Box::new(
            if base.is_empty() { "/" } else { base }.to_owned(),
        ));
        params.push(Box::new(format!("{base}/")));
    }
    if let Some(query) = query.filter(|q| !q.trim().is_empty()) {
        sql.push_str(" AND (s.title LIKE ? ESCAPE '!' OR s.session_id LIKE ? ESCAPE '!' OR s.cwd LIKE ? ESCAPE '!')");
        let literal = query
            .trim()
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_");
        let like = format!("%{literal}%");
        params.push(Box::new(like.clone()));
        params.push(Box::new(like.clone()));
        params.push(Box::new(like));
    }
}

/// Session browser for the right-hand history panel.
#[cfg(any(feature = "gui", test))]
pub fn list(
    conn: &Connection,
    agent: Option<&str>,
    cwd_prefix: Option<&str>,
    query: Option<&str>,
    limit: usize,
    offset: i64,
    oldest_first: bool,
) -> Result<Vec<SessionRow>> {
    let mut sql = String::from(
        "SELECT s.agent, s.session_id, substr(s.title, 1, 240), s.cwd, s.updated_at, s.message_count,
                s.resume_command, s.file_path, s.model,
                COALESCE((SELECT substr(f.user_text, 1, 220) FROM messages m
                          JOIN messages_fts f ON f.rowid = m.id
                          WHERE m.session_row_id = s.id AND m.role = 'user'
                          ORDER BY m.id DESC LIMIT 1), ''), s.id
         FROM sessions s WHERE 1=1",
    );
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    push_filters(&mut sql, &mut params, agent, cwd_prefix, query);
    sql.push_str(if oldest_first {
        " ORDER BY s.updated_at ASC, s.id ASC LIMIT ? OFFSET ?"
    } else {
        " ORDER BY s.updated_at DESC, s.id DESC LIMIT ? OFFSET ?"
    });
    params.push(Box::new(limit.clamp(1, 500) as i64));
    params.push(Box::new(offset.max(0)));

    let mut stmt = conn.prepare(&sql)?;
    let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok(SessionRow {
            row_id: row.get(10)?,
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
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Total sessions matching the panel filters, so the summary reflects the
/// active search and scope instead of the global scan totals.
#[cfg(any(feature = "gui", test))]
pub fn count(
    conn: &Connection,
    agent: Option<&str>,
    cwd_prefix: Option<&str>,
    query: Option<&str>,
) -> Result<i64> {
    let mut sql = String::from("SELECT COUNT(*) FROM sessions s WHERE 1=1");
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    push_filters(&mut sql, &mut params, agent, cwd_prefix, query);
    if params.is_empty() {
        // Bare count can use SQLite's B-tree count instead of scanning each row.
        return Ok(conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))?);
    }
    let mut stmt = conn.prepare(&sql)?;
    let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    Ok(stmt.query_row(refs.as_slice(), |row| row.get(0))?)
}

/// Remove one session from the local index. The agent transcript on disk is
/// left untouched; a later rescan can index it again.
pub fn remove_session(conn: &Connection, row_id: i64) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let removed = delete_session(&tx, row_id)?;
    tx.commit()?;
    Ok(removed)
}

fn delete_session(tx: &rusqlite::Transaction<'_>, row_id: i64) -> Result<bool> {
    tx.execute(
        "DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE session_row_id = ?1)",
        params![row_id],
    )?;
    tx.execute(
        "DELETE FROM messages WHERE session_row_id = ?1",
        params![row_id],
    )?;
    Ok(tx.execute("DELETE FROM sessions WHERE id = ?1", params![row_id])? != 0)
}

/// Drop indexed sessions that the source database no longer has, including
/// child sessions and rows removed from OpenCode itself.
pub fn prune_opencode(conn: &Connection, agent: &str, keep: &HashSet<String>) -> Result<usize> {
    let prefix = format!("{agent}://");
    let mut stale = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, file_path FROM sessions WHERE agent = ?1")?;
        let rows = stmt.query_map([agent], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (id, path) = row?;
            if path
                .strip_prefix(prefix.as_str())
                .is_some_and(|key| !keep.contains(key))
            {
                stale.push(id);
            }
        }
    }
    let mut removed = 0;
    for id in stale {
        removed += usize::from(remove_session(conn, id)?);
    }
    Ok(removed)
}

#[cfg(feature = "gui")]
#[derive(Debug)]
pub struct ProjectRow {
    pub path: String,
    pub sessions: i64,
    pub messages: i64,
    pub updated_at: Option<i64>,
    pub agents: String,
}

/// Distinct working directories, the way the left project tree groups sessions.
#[cfg(feature = "gui")]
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

/// Group whole indexed sessions by UTC day of last update and last known model.
/// These are not per-turn dates/models. Cost is the sum of complete recorded USD
/// estimates only; `pricedSessions` distinguishes partial coverage from zero cost.
#[cfg(feature = "gui")]
pub fn usage_analytics(conn: &Connection, days: u64) -> Result<serde_json::Value> {
    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_secs();
    usage_analytics_at(conn, days, i64::try_from(now)?)
}

#[cfg(any(feature = "gui", test))]
fn usage_analytics_at(conn: &Connection, days: u64, as_of: i64) -> Result<serde_json::Value> {
    anyhow::ensure!(
        matches!(days, 1 | 7 | 30 | 90),
        "expected 1, 7, 30 or 90 days"
    );
    let mut stmt = conn.prepare(
        "SELECT date(updated_at, 'unixepoch'), agent, coalesce(nullif(trim(model), ''), 'unknown'),
                count(*), sum(input_tokens), sum(cache_read_tokens), sum(cache_write_tokens),
                sum(output_tokens), sum(cost_usd), count(cost_usd)
         FROM sessions WHERE updated_at BETWEEN ?1 AND ?2
         GROUP BY 1, 2, 3 ORDER BY 1, 2, 3",
    )?;
    let rows = stmt
        .query_map(params![as_of - days as i64 * 86_400, as_of], |r| {
            Ok(serde_json::json!({
                "day": r.get::<_, String>(0)?, "agent": r.get::<_, String>(1)?,
                "model": r.get::<_, String>(2)?, "sessions": r.get::<_, i64>(3)?,
                "input": r.get::<_, i64>(4)?, "cacheRead": r.get::<_, i64>(5)?,
                "cacheWrite": r.get::<_, i64>(6)?, "output": r.get::<_, i64>(7)?,
                "cost": r.get::<_, Option<f64>>(8)?, "pricedSessions": r.get::<_, i64>(9)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(serde_json::json!({"rows": rows, "asOf": as_of}))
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
    pub cost_usd: Option<f64>,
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
        .map(|l| collapse(&redact(&l.text), 80))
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
        r#"INSERT INTO sessions(agent,session_id,file_path,title,cwd,updated_at,message_count,resume_command,content_hash,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,model,cost_usd,usage_version)
           VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
           ON CONFLICT(file_path) DO UPDATE SET
             agent=excluded.agent, session_id=excluded.session_id, title=excluded.title,
             cwd=excluded.cwd, updated_at=excluded.updated_at,
             message_count=excluded.message_count, resume_command=excluded.resume_command,
             content_hash=excluded.content_hash, input_tokens=excluded.input_tokens,
             cache_read_tokens=excluded.cache_read_tokens,
             cache_write_tokens=excluded.cache_write_tokens,
             output_tokens=excluded.output_tokens, model=excluded.model,
             cost_usd=excluded.cost_usd, usage_version=excluded.usage_version"#,
        params![
            entry.agent,
            entry.session_id,
            entry.key,
            redact(entry.title),
            entry.cwd,
            entry.updated_at,
            entry.lines.len() as i64,
            entry.resume_command,
            entry.hash,
            entry.usage.input,
            entry.usage.cache_read,
            entry.usage.cache_write,
            entry.usage.output,
            entry.usage.model,
            entry.usage.cost_usd,
            USAGE_VERSION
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
        let terms = if user.is_empty() && assistant.is_empty() && tool.is_empty() {
            String::new()
        } else {
            identifiers(&text)
        };
        insert_fts.execute(params![id, user, assistant, tool, terms])?;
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
        // Rank only IDs; fetch text and compute snippets only for winning matches.
        let sql = format!(
            r#"SELECT s.id, m.id, bm25(messages_fts, 1.0, 1.0, 0.35, 0.5) AS rank
               FROM messages_fts f
               JOIN messages m ON m.id = f.rowid
               JOIN sessions s ON s.id = m.session_row_id
               WHERE messages_fts MATCH ?1 AND m.role IN ('user','assistant')
                 AND (?2 IS NULL OR s.agent = ?2)
               ORDER BY {}"#,
            if newest_first {
                "s.updated_at DESC, rank, m.id"
            } else {
                "rank ASC, m.id"
            }
        );
        let mut stmt = match conn.prepare(&sql) {
            Ok(stmt) => stmt,
            Err(e) => {
                last_error = Some(e);
                continue;
            }
        };
        let rows = stmt.query(params![scoped, agent]);
        let mut hits = Vec::new();
        let mut seen = HashSet::new();
        match rows {
            Ok(mut rows) => {
                let mut details = conn.prepare(
                    "SELECT s.agent, s.session_id, s.title, s.cwd, s.updated_at, s.resume_command,
                            snippet(messages_fts, -1, '[', ']', '…', 12)
                     FROM messages_fts f
                     JOIN messages m ON m.id = f.rowid
                     JOIN sessions s ON s.id = m.session_row_id
                     WHERE messages_fts MATCH ?1 AND f.rowid = ?2",
                )?;
                while let Some(row) = rows.next()? {
                    if !seen.insert(row.get::<_, i64>(0)?) {
                        continue;
                    }
                    let message_id: i64 = row.get(1)?;
                    let score: f64 = -row.get::<_, f64>(2)?;
                    hits.push(details.query_row(params![scoped, message_id], |row| {
                        Ok(Hit {
                            agent: row.get(0)?,
                            session_id: row.get(1)?,
                            title: row.get(2)?,
                            cwd: row.get(3)?,
                            updated_at: row.get(4)?,
                            resume_command: row.get(5)?,
                            snippet: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
                            score,
                        })
                    })?);
                    if hits.len() == limit {
                        break;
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

#[cfg(any(feature = "gui", test))]
#[derive(Debug)]
pub struct Transcript {
    pub title: String,
    pub cwd: Option<String>,
    pub messages: usize,
    pub text: String,
}

/// Rebuild a session transcript from the index for agent-to-agent handoff.
/// `focused` keeps only the tail (the stopping point), `full` keeps everything.
#[cfg(any(feature = "gui", test))]
pub fn transcript(
    conn: &Connection,
    agent: &str,
    session_id: &str,
    row_id: Option<i64>,
    focused: bool,
) -> Result<Transcript> {
    let session = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
    let (row_id, title, cwd): (i64, String, Option<String>) = if let Some(id) = row_id {
        conn.query_row(
            "SELECT id, title, cwd FROM sessions WHERE id = ?1 AND agent = ?2 AND session_id = ?3",
            params![id, agent, session_id],
            session,
        )
    } else {
        conn.query_row(
            "SELECT id, title, cwd FROM sessions WHERE agent = ?1 AND session_id = ?2
             ORDER BY updated_at DESC, id DESC LIMIT 1",
            params![agent, session_id],
            session,
        )
    }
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

/// Drop absent transcript files only from roots opened by this scan.
pub fn prune_missing(
    conn: &mut Connection,
    roots: &[(&str, &Path)],
    keep: &HashSet<String>,
) -> Result<usize> {
    let mut stale = Vec::new();
    for &(agent, root) in roots {
        let mut stmt = conn.prepare("SELECT id, file_path FROM sessions WHERE agent=?1")?;
        let rows = stmt.query_map([agent], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (id, key) = row?;
            let path = Path::new(&key);
            if !keep.contains(&key)
                && path.strip_prefix(root).is_ok_and(|relative| {
                    !relative
                        .components()
                        .any(|part| part == std::path::Component::ParentDir)
                })
                && fs::symlink_metadata(path)
                    .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
            {
                stale.push(id);
            }
        }
    }
    if stale.is_empty() {
        return Ok(0);
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut removed = 0;
    for id in stale {
        removed += usize::from(delete_session(&tx, id)?);
    }
    tx.commit()?;
    Ok(removed)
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

    fn temp_dir(tag: &str) -> crate::control::TestDir {
        crate::control::TestDir::new(&format!("omnix-test-{tag}"))
    }

    #[test]
    fn reader_sees_committed_history_while_writer_holds_lock() {
        let dir = temp_dir("history-reader");
        let db = dir.join("history.sqlite");
        // First panel read also works before any scan.
        assert_eq!(
            count(&open_reader(&db).unwrap(), None, None, None).unwrap(),
            0
        );
        let writer = open(&db).unwrap();
        writer
            .execute_batch(
                "INSERT INTO sessions(agent,session_id,file_path,title,cwd,updated_at,resume_command)
                 VALUES('codex','s1','/log','committed','/repo',1,'resume');
                 BEGIN IMMEDIATE; UPDATE sessions SET title='pending';",
            )
            .unwrap();
        let start = std::time::Instant::now();
        let reader = open_reader(&db).unwrap();
        let rows = list(&reader, None, None, None, 10, 0, false).unwrap();
        let elapsed = start.elapsed();
        eprintln!("read committed history under write lock: {elapsed:?}");
        assert_eq!(rows[0].title, "committed");
        assert!(elapsed < std::time::Duration::from_secs(2));
        writer.execute_batch("COMMIT").unwrap();
        assert_eq!(
            list(&reader, None, None, None, 10, 0, false).unwrap()[0].title,
            "pending"
        );
        assert!(reader.execute("DELETE FROM sessions", []).is_err());
    }

    #[test]
    fn usage_analytics_groups_utc_updates_within_rolling_window() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        // Jan 3 12:00 UTC; the 24-hour window spans two UTC dates.
        let now = 216_000;
        for (id, updated, agent, model, cost) in [
            (1, now - 86_401, "codex", None, None),
            (2, now - 86_400, "codex", None, None),
            (3, now, "omp", Some("m"), Some(0.25)),
            (4, now - 1, "omp", Some("m"), None),
            (5, now, "omp:work", Some("m"), Some(0.0)),
            (6, now + 1, "future", None, None),
        ] {
            conn.execute("INSERT INTO sessions(session_id,file_path,title,resume_command,agent,model,
                          updated_at,cost_usd,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens)
                          VALUES('private id',?1,'private title','private command',?2,?3,?4,?5,1,2,3,4)",
                         params![format!("/private/{id}"), agent, model, updated, cost]).unwrap();
        }
        let value = usage_analytics_at(&conn, 1, now).unwrap();
        let rows = value["rows"].as_array().unwrap();
        assert_eq!(value["asOf"], now);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["day"], "1970-01-02");
        assert_eq!(rows[0]["sessions"], 1);
        assert_eq!(rows[0]["model"], "unknown");
        assert!(rows[0]["cost"].is_null());
        assert_eq!(
            rows[1],
            serde_json::json!({"day":"1970-01-03", "agent":"omp", "model":"m",
            "sessions":2, "input":2, "cacheRead":4, "cacheWrite":6, "output":8,
            "cost":0.25, "pricedSessions":1})
        );
        assert_eq!(rows[2]["cost"], 0.0);
        assert_eq!(rows[2]["pricedSessions"], 1);
        assert!(!value.to_string().contains("private"));
        assert!(usage_analytics_at(&conn, u64::MAX, now).is_err());
    }

    #[test]
    fn migrates_full_fts_to_column_and_keeps_search() {
        let dir = temp_dir("fts-migrate");
        let db = dir.join("history.db");
        {
            let conn = Connection::open(&db).unwrap();
            let old_schema = SCHEMA.replace("detail=column", "detail=full");
            conn.execute_batch(&old_schema).unwrap();
            conn.execute_batch(
                "ALTER TABLE sessions DROP COLUMN cost_usd;
                                ALTER TABLE sessions DROP COLUMN usage_version;",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO meta(key,value) VALUES('schema_version','1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions(id,agent,session_id,file_path,title,resume_command)
                 VALUES(1,'codex','s1','/tmp/transcript.jsonl','key sk-abcdefghijklmnop','codex resume s1')",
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
                 VALUES(1,'','blank restore needle. Authorization: Bearer legacyCredential','','needle legacyCredential')",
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
        assert_eq!(
            hits[0].title, "key [redacted]",
            "legacy titles repaired on open"
        );
        assert!(hits[0].snippet.contains("blank"));
        assert!(
            search(&conn, "legacyCredential", None, false, false, 5)
                .unwrap()
                .is_empty()
        );
        assert!(
            !transcript(&conn, "codex", "s1", None, true)
                .unwrap()
                .text
                .contains("legacyCredential")
        );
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
        writeln!(f, r#"{{"role":"system","text":"internalIdentifier"}}"#).unwrap();

        let db = dir.join("history.sqlite");
        let mut conn = open(&db).unwrap();
        let report = index_dir(&mut conn, &dir.join("transcripts"), None, "/repo").unwrap();
        assert_eq!(report.files, 1);
        assert_eq!(report.messages, 4);

        assert_eq!(count(&conn, None, None, None).unwrap(), 1);
        assert_eq!(count(&conn, Some("codex"), None, None).unwrap(), 1);
        assert_eq!(count(&conn, Some("claude"), None, None).unwrap(), 0);
        assert_eq!(count(&conn, None, Some("/repo"), None).unwrap(), 1);
        assert_eq!(count(&conn, None, None, Some("resolve")).unwrap(), 1);
        assert_eq!(count(&conn, None, None, Some("nothing")).unwrap(), 0);
        assert!(
            search(&conn, "internalIdentifier", None, false, false, 5)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH 'internalIdentifier'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );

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
    fn search_limits_sessions_after_ranking_messages() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "INSERT INTO sessions(id,agent,session_id,file_path,title,updated_at,resume_command)
             VALUES(1,'codex','duplicate','/older','older',1,''),
                   (2,'codex','duplicate','/newer','newer',2,''),
                   (3,'claude','other','/other','other',3,'');
             WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 40)
             INSERT INTO messages(id,session_row_id,role) SELECT i,1,'user' FROM ids;
             INSERT INTO messages(id,session_row_id,role) VALUES (41,2,'assistant'),(42,3,'user');
             INSERT INTO messages_fts(rowid,user_text) SELECT id,'needle' FROM messages WHERE id <= 40;
             INSERT INTO messages_fts(rowid,assistant_text) VALUES (41,'lower score needle here');
             INSERT INTO messages_fts(rowid,user_text) VALUES (42,'needle');",
        )
        .unwrap();

        for (newest, expected) in [(false, ["older", "newer"]), (true, ["newer", "older"])] {
            let hits = search(&conn, "needle", Some("codex"), true, newest, 2).unwrap();
            assert_eq!(
                hits.iter()
                    .map(|hit| hit.title.as_str())
                    .collect::<Vec<_>>(),
                expected
            );
            assert!(hits.iter().all(|hit| hit.snippet.contains("[needle]")));
        }
    }

    #[test]
    fn transcript_and_delete_use_selected_row_among_duplicate_session_ids() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "INSERT INTO sessions(id,agent,session_id,file_path,title,updated_at,resume_command,
                                  cwd,message_count,model)
             VALUES(1,'codex','daily','/older','older',1,'resume old','/old',1,'first'),
                   (2,'codex','daily','/newer','newer',2,'resume new','/new',1,'second');
             INSERT INTO messages(id,session_row_id,role) VALUES (1,1,'user'),(2,2,'user');
             INSERT INTO messages_fts(rowid,user_text) VALUES (1,'oldmessage'),(2,'newmessage');",
        )
        .unwrap();
        let rows = list(&conn, None, None, None, 2, 0, false).unwrap();
        let (newer, older) = (rows[0].row_id, rows[1].row_id);
        assert_eq!(rows[1].agent, "codex");
        assert_eq!(rows[1].cwd.as_deref(), Some("/old"));
        assert_eq!(rows[1].updated_at, Some(1));
        assert_eq!(rows[1].message_count, 1);
        assert_eq!(rows[1].resume_command, "resume old");
        assert_eq!(rows[1].model.as_deref(), Some("first"));
        let exact = transcript(&conn, "codex", "daily", Some(older), false).unwrap();
        assert_eq!(exact.title, "older");
        assert!(exact.text.contains("oldmessage"));
        assert_eq!(
            transcript(&conn, "codex", "daily", None, false)
                .unwrap()
                .title,
            "newer"
        );
        assert!(transcript(&conn, "codex", "different", Some(older), false).is_err());

        assert!(remove_session(&conn, newer).unwrap());
        assert!(!remove_session(&conn, newer).unwrap());
        assert!(transcript(&conn, "codex", "daily", Some(newer), false).is_err());
        assert!(
            transcript(&conn, "codex", "daily", Some(older), false)
                .unwrap()
                .text
                .contains("oldmessage")
        );
        assert!(
            search(&conn, "newmessage", None, false, false, 1)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn file_prune_keeps_manual_imports_and_requires_confirmed_absence() {
        let dir = temp_dir("file-prune");
        let scanned = dir.join("sessions");
        let manual = dir.join("sessions-imports");
        let blocked = scanned.join("blocked");
        for folder in [&scanned, &manual, &blocked] {
            fs::create_dir(folder).unwrap();
        }
        let records = r#"{"role":"user","text":"searchable transcript"}"#;
        let missing = scanned.join("missing.jsonl");
        let outside = manual.join("outside.jsonl");
        for path in [
            missing.clone(),
            outside.clone(),
            scanned.join("present.jsonl"),
            manual.join("manual.jsonl"),
            blocked.join("unconfirmed.jsonl"),
        ] {
            fs::write(path, records).unwrap();
        }
        let mut conn = open(&dir.join("history.db")).unwrap();
        for folder in [&scanned, &manual] {
            index_dir(&mut conn, folder, Some("codex"), "/repo").unwrap();
        }
        fs::remove_file(missing).unwrap();
        fs::remove_file(outside).unwrap();
        fs::remove_dir_all(&blocked).unwrap();
        fs::write(&blocked, "not a directory").unwrap();

        let keep = HashSet::new();
        assert_eq!(prune_missing(&mut conn, &[], &keep).unwrap(), 0);
        assert_eq!(
            prune_missing(&mut conn, &[("codex", &scanned)], &keep).unwrap(),
            1
        );
        let mut ids: Vec<_> = search(&conn, "searchable", None, true, false, 10)
            .unwrap()
            .into_iter()
            .map(|hit| hit.session_id)
            .collect();
        ids.sort_unstable();
        assert_eq!(ids, ["manual", "outside", "present", "unconfirmed"]);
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

        let focused = transcript(&conn, "codex", "s1", None, true).unwrap();
        assert_eq!(focused.title, "fix tabs");
        assert_eq!(focused.cwd.as_deref(), Some("/repo"));
        assert_eq!(focused.messages, 40, "focused keeps the last 40 messages");
        assert!(focused.text.contains("msg-45"), "newest message survives");
        assert!(!focused.text.contains("msg-1\n"), "focused drops the start");

        let full = transcript(&conn, "codex", "s1", None, false).unwrap();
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
        for (id, cwd) in [(1, r"\\?\C:\repo"), (2, "c:/REPO/sub")] {
            conn.execute(
                "INSERT INTO sessions(id,agent,session_id,file_path,title,cwd,resume_command)
                 VALUES(?1,'codex',?2,?3,'t',?4,'codex resume x')",
                rusqlite::params![id, format!("s{id}"), format!("/tmp/s{id}.jsonl"), cwd],
            )
            .unwrap();
        }
        assert_eq!(count(&conn, None, Some("C:\\repo"), None).unwrap(), 2);
        assert_eq!(count(&conn, None, Some("C:\\other"), None).unwrap(), 0);
        drop(conn);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn bounded_pages_reach_tied_and_undated_sessions_in_both_orders() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<505)
            INSERT INTO sessions(agent,session_id,file_path,title,cwd,updated_at,resume_command)
            SELECT 'codex', CAST(i AS TEXT), CAST(i AS TEXT), 'literal %_!', '/a_%/child',
                   CASE WHEN i>1 THEN 42 END, '' FROM n;
            INSERT INTO sessions(agent,session_id,file_path,title,cwd,resume_command)
            VALUES ('codex','other','other','unrelated','/abc/child','');",
        )
        .unwrap();
        let scope = Some("/a_%/");
        let query = Some("%_!");
        assert_eq!(count(&conn, None, scope, None).unwrap(), 505);
        assert_eq!(count(&conn, None, None, query).unwrap(), 505);
        #[cfg(not(windows))]
        {
            assert_eq!(count(&conn, None, Some("/A_%"), None).unwrap(), 0);
            assert_eq!(count(&conn, None, Some("/"), None).unwrap(), 506);
        }
        for asc in [false, true] {
            let page = |offset| list(&conn, None, scope, query, usize::MAX, offset, asc).unwrap();
            let first = page(0);
            assert_eq!(first.len(), 500);
            let ids: Vec<_> = first
                .into_iter()
                .chain(page(500))
                .map(|r| r.session_id.parse::<usize>().unwrap())
                .collect();
            let mut expected: Vec<_> = (1..=505).collect();
            if !asc {
                expected.reverse();
            }
            assert_eq!(ids, expected);
        }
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
        let row = list(&conn, None, None, None, 1, 0, false)
            .unwrap()
            .remove(0);
        assert_eq!(row.title, "key [redacted] and [redacted]");
        assert_eq!(row.preview, row.title);
        assert_eq!(
            count(&conn, None, None, Some("verysecretvalue")).unwrap(),
            0
        );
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
            "Authorization: [redacted]"
        );
        assert!(!redact(r#"{"api_key": "opaque credential value"}"#).contains("credential"));
        assert_eq!(
            redact("Authorization: Bearer opaque+sample=="),
            "Authorization: [redacted]"
        );
        fs::remove_dir_all(&dir).ok();
    }
}
