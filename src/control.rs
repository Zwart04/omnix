//! Live control between the CLI and the running GUI: a pane registry that the
//! app keeps on disk, an append-only event log, and a loopback socket so the
//! orchestrator can send messages to panes it does not own.
//!
//! The GUI is the only writer of `panes.json`; every command still re-checks
//! the pane against the app's own PTY map. The socket binds 127.0.0.1 with a
//! per-run token stored in a 0600 file, so a process outside the user account
//! cannot reach it.

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader, Write};
#[cfg(any(feature = "gui", test))]
use std::net::TcpListener;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
#[cfg(any(feature = "gui", test))]
use std::sync::Arc;
use std::sync::OnceLock;
#[cfg(any(feature = "gui", test))]
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(test)]
static TEST_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Serializes tests that mutate process-wide environment variables such as
/// `OMNIX_HOME`; tests run in parallel threads in one process.
#[cfg(test)]
pub(crate) fn test_env_lock() -> std::sync::MutexGuard<'static, ()> {
    TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

/// A scratch folder for one test, removed when the test ends (pass or fail)
/// so repeated `cargo test` runs do not pile folders up in /tmp.
#[cfg(test)]
pub(crate) struct TestDir(std::path::PathBuf);

#[cfg(test)]
impl TestDir {
    pub(crate) fn new(prefix: &str) -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "{prefix}-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).expect("create test dir");
        Self(dir)
    }
}

#[cfg(test)]
impl std::ops::Deref for TestDir {
    type Target = std::path::PathBuf;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

#[cfg(test)]
impl AsRef<std::path::Path> for TestDir {
    fn as_ref(&self) -> &std::path::Path {
        &self.0
    }
}

#[cfg(test)]
impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The laptop's timezone, read once. Shelling out avoids a date library for
/// two strings; formatting itself is plain integer maths.
fn zone() -> &'static (i64, String) {
    static ZONE: OnceLock<(i64, String)> = OnceLock::new();
    ZONE.get_or_init(|| {
        let read = |flag: &str| {
            crate::syscmd::command("date")
                .arg(flag)
                .output()
                .ok()
                .and_then(|out| String::from_utf8(out.stdout).ok())
                .map(|s| s.trim().to_string())
                .unwrap_or_default()
        };
        let offset = read("+%z");
        let seconds = parse_offset(&offset);
        let name = read("+%Z");
        (seconds, if name.is_empty() { offset } else { name })
    })
}

fn parse_offset(offset: &str) -> i64 {
    let bytes = offset.as_bytes();
    if bytes.len() < 5 {
        return 0;
    }
    let sign = if bytes[0] == b'-' { -1 } else { 1 };
    let hours: i64 = offset[1..3].parse().unwrap_or(0);
    let minutes: i64 = offset[3..5].parse().unwrap_or(0);
    sign * (hours * 3600 + minutes * 60)
}

/// `2026-11-24 10:30 WIB` in the laptop's zone, never bare UTC.
pub fn local_time(at: u64) -> String {
    let (shift, name) = zone();
    let stamp = at as i64 + shift;
    let days = stamp.div_euclid(86_400);
    let rest = stamp.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02} {name}",
        rest / 3600,
        (rest % 3600) / 60
    )
}

/// Howard Hinnant's civil_from_days, valid for the range we care about.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Per-user state home. `OMNIX_HOME` wins; the desktop app normally runs from
/// `$HOME`, so both resolve to the same `.omnix`.
pub fn home() -> PathBuf {
    std::env::var_os("OMNIX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn events_path() -> PathBuf {
    home().join(".omnix").join("events.jsonl")
}

/// Every reader takes only the recent tail, but reads the whole file to get
/// it (`agent send` re-reads it while it waits). Past this size the log moves
/// to `events.jsonl.1`, replacing the older copy, so disk use stays bounded.
const EVENTS_MAX_BYTES: u64 = 4 << 20;

fn rotate_events(path: &Path) {
    let big = fs::metadata(path)
        .map(|meta| meta.len() > EVENTS_MAX_BYTES)
        .unwrap_or(false);
    if big {
        let mut old = path.as_os_str().to_owned();
        old.push(".1");
        let _ = fs::rename(path, PathBuf::from(old));
    }
}

/// One JSON object per line. Appends are a single write under the OS append
/// flag, so the GUI and worker CLIs can share the file without a lock.
pub fn append_event(path: &Path, kind: &str, fields: Value) -> Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut line = match fields {
        Value::Object(map) => Value::Object(map),
        _ => json!({}),
    };
    if let Value::Object(map) = &mut line {
        let at = map.get("at").and_then(Value::as_u64).unwrap_or_else(epoch);
        map.entry("at".to_string()).or_insert(json!(at));
        map.insert("atLocal".into(), json!(local_time(at)));
        map.insert("kind".into(), json!(kind));
    }
    let mut body = serde_json::to_vec(&line)?;
    body.push(b'\n');
    rotate_events(path);
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .with_context(|| format!("append event {}", path.display()))?;
    file.write_all(&body)?;
    if path == events_path() {
        crate::plugin::dispatch_hooks(kind, &line);
    }
    Ok(())
}

pub fn event(kind: &str, fields: Value) {
    let _ = append_event(&events_path(), kind, fields);
}

/// Optional and off unless `OMNIX_HOLD` or `~/.omnix/hold.txt` names a
/// substring. Used by `agent send` so a broad message cannot silently run a
/// command the owner wanted to review.
pub fn held(text: &str) -> Option<String> {
    let mut patterns: Vec<String> = Vec::new();
    if let Ok(list) = std::env::var("OMNIX_HOLD") {
        patterns.extend(
            list.split(',')
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .map(str::to_string),
        );
    }
    if let Ok(raw) = std::fs::read_to_string(home().join(".omnix").join("hold.txt")) {
        patterns.extend(
            raw.lines()
                .map(str::trim)
                .filter(|line| !line.is_empty() && !line.starts_with('#'))
                .map(str::to_string),
        );
    }
    patterns
        .into_iter()
        .find(|pattern| text.contains(pattern.as_str()))
}

/// Also invoked only: desktop notifications need `OMNIX_NOTIFY_DESKTOP=1`,
/// webhook needs `OMNIX_NOTIFY_WEBHOOK=<url>`. No timer and no daemon.
pub fn notify(title: &str, body: &str) {
    if std::env::var_os("OMNIX_NOTIFY_DESKTOP").is_some() {
        let _ = crate::syscmd::command("notify-send")
            .arg(title)
            .arg(body)
            .spawn();
    }
    notify_webhook(title, body);
}

/// The webhook half of `notify`. The GUI shows its own desktop popups (with
/// focus rules and click-to-open), so it only forwards to the webhook.
pub fn notify_webhook(title: &str, body: &str) {
    if let Ok(url) = std::env::var("OMNIX_NOTIFY_WEBHOOK") {
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return;
        }
        let payload = json!({ "title": title, "text": body, "at": epoch() });
        std::thread::spawn(move || {
            let _ = ureq::post(&url)
                .set("content-type", "application/json")
                .timeout(Duration::from_secs(5))
                .send_string(&payload.to_string());
        });
    }
}

/// Runtime files are per user, not per repository, so a CLI started in any
/// folder sees the same panes. `OMNIX_RUN_DIR` exists for tests.
pub fn runtime_dir() -> PathBuf {
    std::env::var_os("OMNIX_RUN_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".omnix").join("run"))
}

pub fn panes_file(dir: &Path) -> PathBuf {
    dir.join("panes.json")
}

pub fn control_file(dir: &Path) -> PathBuf {
    dir.join("control.json")
}

#[cfg(any(feature = "gui", test))]
pub fn write_panes(dir: &Path, panes: &[Value]) -> Result<()> {
    fs::create_dir_all(dir)?;
    let path = panes_file(dir);
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&json!({ "panes": panes }))?)?;
    fs::rename(tmp, path)?;
    Ok(())
}

pub fn read_panes(dir: &Path) -> Vec<Value> {
    fs::read(panes_file(dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value.get("panes").and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

#[cfg(any(feature = "gui", test))]
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    fs::write(path, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(any(feature = "gui", test))]
/// Machine names shared by the CLI and the GUI. The GUI keeps its short visual
/// names; every exported row uses these.
pub fn machine_state(status: &str, exit_code: Option<i64>) -> &'static str {
    if exit_code.is_some() {
        return "exited";
    }
    match status {
        "working" => "working",
        "approval" => "needs-approval",
        "done" => "turn-done",
        "stalled" => "stalled",
        "queued" => "queued",
        "quota" => "quota",
        "failed" => "exited",
        "idle" => "unknown",
        _ => "unknown",
    }
}

#[cfg(any(feature = "gui", test))]
/// One `OSC 7501` status frame written by an agent TUI (or a harness shim):
/// `ESC ] 7501 ; state=working:app=codex ST`. Unknown fields are ignored so
/// older TUIs keep working. The last frame in a read wins.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSignal {
    pub state: String,
    pub app: String,
}

#[cfg(any(feature = "gui", test))]
pub fn agent_signal(text: &str) -> Option<AgentSignal> {
    const PREFIX: &str = "\x1b]7501;";
    let (mut rest, mut found) = (text, None);
    while let Some(start) = rest.find(PREFIX) {
        rest = &rest[start + PREFIX.len()..];
        let Some(end) = rest.find(['\x07', '\x1b']) else {
            break;
        };
        let (body, end_of_frame) = rest.split_at(end);
        let Some(next) = end_of_frame
            .strip_prefix('\x07')
            .or_else(|| end_of_frame.strip_prefix("\x1b\\"))
        else {
            rest = end_of_frame;
            continue;
        };
        let (mut state, mut app) = ("", "");
        for part in body.split(':') {
            if let Some(value) = part.strip_prefix("state=") {
                state = value.trim();
            } else if let Some(value) = part.strip_prefix("app=") {
                app = value.trim();
            }
        }
        if !state.is_empty() {
            found = Some((state, app));
        }
        rest = next;
    }
    found.map(|(state, app)| AgentSignal {
        state: state.to_owned(),
        app: app.to_owned(),
    })
}

/// True when the visible tail looks like an agent waiting for the next turn.
/// Codex and Claude both draw `? for shortcuts`; the explicit signal is
/// authoritative when present.
#[cfg(any(feature = "gui", test))]
pub fn agent_ready(text: &str) -> bool {
    if let Some(signal) = agent_signal(text) {
        return matches!(signal.state.as_str(), "idle" | "done");
    }
    let visible = visible_words(text);
    visible.contains("Ask Codex to do anything")
        || visible.contains("? for shortcuts")
        || visible.contains("bypass permissions on")
        || visible.contains("accept edits on")
        || visible.contains("Try \"")
        || visible.contains("shift+tab")
}

#[cfg(any(feature = "gui", test))]
/// Remove CSI/OSC sequences so an echo comparison sees text, not the terminal
/// control frames a TUI or harness adds around it.
pub fn strip_terminal_escapes(text: &str) -> String {
    strip_escapes(text, false)
}

#[cfg(any(feature = "gui", test))]
fn strip_escapes(text: &str, escape_is_space: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\x1b' {
            out.push(ch);
            continue;
        }
        if escape_is_space {
            out.push(' ');
        }
        match chars.peek() {
            Some('[') => {
                chars.next();
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            Some(']') => {
                chars.next();
                while let Some(next) = chars.next() {
                    if next == '\x07' {
                        break;
                    }
                    if next == '\x1b' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }
    out
}

/// Canonical-mode PTYs echo input even when the child never reads it. An echo
/// (or a prefix/suffix of it split across reads) is not proof that a turn
/// started; any byte beyond both the visible body and the raw paste wire is.
#[cfg(any(feature = "gui", test))]
pub fn output_beyond_echo(seen: &str, body: &str, wire: &str) -> bool {
    !seen.is_empty() && seen != body && seen != wire && !body.contains(seen) && !wire.contains(seen)
}

#[cfg(any(feature = "gui", test))]
/// A folder-trust modal swallows a bracketed paste. Answer the default once,
/// then wait for the composer before typing the brief.
pub fn needs_trust_answer(text: &str) -> bool {
    const MARKERS: [&str; 6] = [
        "Trust this folder",
        "trust the folder",
        "Do you trust the files in this folder",
        "Is this a project you trust",
        "trust this workspace",
        "Trust and continue",
    ];
    let visible = visible_words(text);
    MARKERS.iter().any(|marker| visible.contains(marker))
}

#[cfg(any(feature = "gui", test))]
/// TUI redraws split one phrase across cursor moves and line breaks. Collapse
/// all whitespace after removing escapes so marker matching sees the screen.
fn visible_words(text: &str) -> String {
    strip_escapes(text, true)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Target matching for `agent send|wait`: a pane key is unique, then the
/// handoff name, then the visible label/title. First match wins.
pub fn find_pane<'a>(panes: &'a [Value], target: &str) -> Option<&'a Value> {
    let target = target.trim();
    if target.is_empty() {
        return None;
    }
    let field = |pane: &'a Value, key: &str| {
        pane.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
    };
    panes
        .iter()
        .find(|pane| field(pane, "paneKey") == target)
        .or_else(|| panes.iter().find(|pane| field(pane, "handoff") == target))
        .or_else(|| {
            panes
                .iter()
                .find(|pane| field(pane, "label") == target || field(pane, "title") == target)
        })
}

#[derive(Debug, Clone)]
pub struct ControlInfo {
    pub port: u16,
    pub token: String,
    /// Version of the running app that wrote the file; `None` for older builds.
    pub version: Option<String>,
}

pub fn read_control(dir: &Path) -> Option<ControlInfo> {
    let value: Value = serde_json::from_slice(&fs::read(control_file(dir)).ok()?).ok()?;
    // A killed or crashed app never runs its cleanup, so the file outlives it.
    // Without this check every CLI would think a GUI is up and route panes,
    // handoffs, and gc decisions to a dead socket.
    if let Some(pid) = value.get("pid").and_then(Value::as_u64) {
        if !crate::procs::alive(pid as u32) {
            return None;
        }
        // A recycled PID (another program now) is not the app either.
        #[cfg(target_os = "linux")]
        if let Some((_, exe)) = crate::procs::identity(pid as u32) {
            let name = Path::new(&exe)
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if !name.contains("omnix") {
                return None;
            }
        }
    }
    Some(ControlInfo {
        port: value.get("port").and_then(Value::as_u64)? as u16,
        token: value.get("token").and_then(Value::as_str)?.to_string(),
        version: value
            .get("version")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// A CLI and a running app of different versions talk over a socket whose
/// protocol may have moved on. Returns the app version when they differ.
pub fn version_mismatch(cli: &str, app: Option<&str>) -> Option<String> {
    app.filter(|a| *a != cli).map(str::to_string)
}

#[cfg(any(feature = "gui", test))]
/// One request/response per connection, newline-delimited JSON. The handler
/// runs on the GUI event loop, so every answer reflects the live PTY map.
pub struct Server {
    dir: PathBuf,
    token: String,
    pub port: u16,
    stop: Arc<AtomicBool>,
}

#[cfg(any(feature = "gui", test))]
impl Drop for Server {
    fn drop(&mut self) {
        // One wake connection, not a poll: the accept loop checks `stop` after
        // each accept and exits, which closes the listener port.
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(info) = read_control(&self.dir) {
            if info.token == self.token {
                let _ = fs::remove_file(control_file(&self.dir));
            }
        }
    }
}

#[cfg(any(feature = "gui", test))]
pub fn start<F>(dir: &Path, root: &Path, handler: F) -> Result<Server>
where
    F: Fn(Value) -> Value + Send + Sync + 'static,
{
    fs::create_dir_all(dir)?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).context("bind control socket")?;
    let port = listener.local_addr()?.port();
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes)
        .map_err(|err| anyhow::anyhow!("generate control token: {err}"))?;
    let token = bytes.iter().fold(String::with_capacity(64), |mut s, byte| {
        use std::fmt::Write;
        write!(s, "{byte:02x}").unwrap();
        s
    });
    let info = json!({
        "port": port,
        "token": token,
        "pid": std::process::id(),
        "root": root.to_string_lossy(),
        "version": env!("CARGO_PKG_VERSION"),
    });
    write_private(
        &control_file(dir),
        serde_json::to_vec_pretty(&info)?.as_slice(),
    )?;

    let handler = Arc::new(handler);
    let expected = token.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = Arc::clone(&stop);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if stop_thread.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = stream else { continue };
            let handler = Arc::clone(&handler);
            let expected = expected.clone();
            std::thread::spawn(move || {
                let _ = serve_one(stream, &expected, &*handler);
            });
        }
    });

    Ok(Server {
        dir: dir.to_path_buf(),
        token,
        port,
        stop,
    })
}

#[cfg(any(feature = "gui", test))]
fn serve_one<F>(mut stream: TcpStream, expected: &str, handler: &F) -> Result<()>
where
    F: Fn(Value) -> Value,
{
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    use std::io::Read;
    const MAX_REQUEST: u64 = 2 * 1024 * 1024;
    let mut reader = BufReader::new(stream.try_clone()?.take(MAX_REQUEST + 1));
    let mut line = String::new();
    reader.read_line(&mut line)?;
    if line.len() as u64 > MAX_REQUEST {
        bail!("control request is too large");
    }
    let request: Value = serde_json::from_str(line.trim()).unwrap_or(Value::Null);
    let token = request.get("token").and_then(Value::as_str).unwrap_or("");
    let reply = if token != expected {
        json!({ "ok": false, "error": "bad control token" })
    } else {
        handler(request)
    };
    let mut body = serde_json::to_vec(&reply)?;
    body.push(b'\n');
    stream.write_all(&body)?;
    stream.flush()?;
    Ok(())
}

/// CLI side. A missing or stale control file becomes one readable error so the
/// orchestrator can tell "app not running" from "pane rejected".
pub fn request(dir: &Path, mut payload: Value) -> Result<Value> {
    let info = read_control(dir).with_context(|| {
        format!(
            "Omnix app is not running (no control file in {})",
            dir.display()
        )
    })?;
    if let Value::Object(map) = &mut payload {
        map.insert("token".into(), json!(info.token));
    }
    let mut stream = TcpStream::connect(("127.0.0.1", info.port))
        .with_context(|| "Omnix app is not reachable; open the app and retry")?;
    stream.set_read_timeout(Some(Duration::from_secs(60)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut body = serde_json::to_vec(&payload)?;
    body.push(b'\n');
    stream.write_all(&body)?;
    stream.flush()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let reply: Value = serde_json::from_str(line.trim()).context("read control reply")?;
    if reply.get("ok").and_then(Value::as_bool) == Some(false) {
        let error = reply
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("control request failed");
        bail!("{error}");
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "omnix-control-{tag}-{}-{}",
            std::process::id(),
            epoch()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn machine_states_match_the_sidebar_marks() {
        assert_eq!(machine_state("working", None), "working");
        assert_eq!(machine_state("approval", None), "needs-approval");
        assert_eq!(machine_state("done", None), "turn-done");
        assert_eq!(machine_state("failed", Some(3)), "exited");
        assert_eq!(machine_state("done", Some(0)), "exited");
        assert_eq!(machine_state("stalled", None), "stalled");
        assert_eq!(machine_state("queued", None), "queued");
        assert_eq!(machine_state("idle", None), "unknown");
    }

    #[test]
    fn agent_signals_and_readiness_are_parsed_without_regex() {
        let idle = "noise \x1b]7501;state=idle:app=codex\x1b\\ more";
        assert_eq!(
            agent_signal(idle),
            Some(AgentSignal {
                state: "idle".into(),
                app: "codex".into()
            })
        );
        assert!(agent_ready(idle));
        assert!(!agent_ready("\x1b]7501;state=working:app=codex\x07"));
        let last = "\x1b]7501;state=working:app=codex\x1b\\\x1b]7501;state=done:app=claude\x1b\\";
        assert_eq!(agent_signal(last).unwrap().state, "done");
        let mixed = "\x1b]7501;state=idle:app=codex\x1b\\\x1b]7501;state=approval:app=claude\x07";
        let signal = agent_signal(mixed).unwrap();
        assert_eq!(
            (signal.state.as_str(), signal.app.as_str()),
            ("approval", "claude")
        );
        assert!(agent_signal("\x1b]7501;state=working:app=codex").is_none());
        assert_eq!(
            agent_signal(&format!("{idle}\x1b]7501;state=working"))
                .unwrap()
                .state,
            "idle"
        );
        assert!(needs_trust_answer(
            "Folder access\nTrust this folder?\n> 1. Trust"
        ));
        assert!(!needs_trust_answer("? for shortcuts"));
        assert!(agent_ready("> Ask Codex to do anything"));
        assert!(agent_ready("bypass permissions on (shift+tab to cycle)"));
        assert!(agent_ready("> Try \"create a util logging.py that...\""));
        assert!(agent_ready(
            "\x1b[2mTry \x1b[1m\"fix typecheck errors\"\x1b[0m"
        ));
        assert!(agent_ready("Try\r\n\x1b[2m\"fix typecheck errors\""));
        assert!(agent_ready("Try\x1b[2m\"how do I log an error?\""));
        assert!(needs_trust_answer("Trust \x1b[1mthis\r\nfolder?\x1b[0m"));
        assert!(needs_trust_answer("Trust\x1b[1mthis folder?"));
    }

    #[test]
    fn echo_alone_is_never_proof_of_an_accepted_turn() {
        assert!(!output_beyond_echo("halo", "halo", "halo"));
        assert!(!output_beyond_echo(
            "dua",
            "baris satu\nbaris dua",
            "\x1b[200~baris satu\nbaris dua\x1b[201~"
        ));
        assert!(output_beyond_echo(
            "MOCK-ACCEPTED",
            "baris satu",
            "\x1b[200~baris satu\x1b[201~"
        ));
        assert_eq!(
            strip_terminal_escapes("\x1b]7501;state=done:app=codex\x1b\\ok\x1b[31m!\x1b[0m"),
            "ok!"
        );
    }

    #[test]
    fn panes_roundtrip_and_targets_resolve() {
        let dir = temp_dir("panes");
        let panes = vec![
            json!({"paneKey":"tab:1","handoff":"tugas-a","label":"codex","status":"working"}),
            json!({"paneKey":"tab:2","handoff":"tugas-b","label":"claude","status":"turn-done"}),
        ];
        write_panes(&dir, &panes).unwrap();
        let read = read_panes(&dir);
        let key = |target: &str| {
            find_pane(&read, target)
                .and_then(|pane| pane.get("paneKey"))
                .and_then(Value::as_str)
        };
        assert_eq!(read.len(), 2);
        assert_eq!(key("tab:2"), Some("tab:2"));
        assert_eq!(key("tugas-a"), Some("tab:1"));
        assert_eq!(key("claude"), Some("tab:2"));
        assert_eq!(key("missing"), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn events_append_one_json_object_per_line() {
        let dir = temp_dir("events");
        let path = dir.join("events.jsonl");
        append_event(&path, "handoff-created", json!({"name": "a"})).unwrap();
        append_event(&path, "agent-exited", json!({"code": 2})).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        let rows: Vec<Value> = raw
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["kind"], "handoff-created");
        assert_eq!(rows[1]["code"], 2);
        assert!(rows[0]["at"].as_u64().unwrap() > 0);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_full_event_log_moves_aside_instead_of_growing_forever() {
        let dir = temp_dir("events-rotate");
        let path = dir.join("events.jsonl");
        fs::write(&path, vec![b'x'; (EVENTS_MAX_BYTES + 1) as usize]).unwrap();
        append_event(&path, "agent-exited", json!({"code": 0})).unwrap();
        let fresh = fs::read_to_string(&path).unwrap();
        assert_eq!(fresh.lines().count(), 1, "new events start a fresh file");
        let old = fs::metadata(dir.join("events.jsonl.1")).unwrap().len();
        assert_eq!(old, EVENTS_MAX_BYTES + 1, "the full log is kept once as .1");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn loopback_roundtrip_requires_the_token() {
        let dir = temp_dir("socket");
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&hits);
        let server = start(&dir, &dir, move |req| {
            counter.fetch_add(1, Ordering::SeqCst);
            json!({"ok": true, "echo": req.get("cmd").cloned().unwrap_or(Value::Null)})
        })
        .unwrap();
        let reply = request(&dir, json!({"cmd": "ping"})).unwrap();
        assert_eq!(reply["echo"], "ping");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        let port = server.port;
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        client
            .write_all(b"{\"cmd\":\"ping\",\"token\":\"wrong\"}\n")
            .unwrap();
        let mut reply = String::new();
        BufReader::new(client).read_line(&mut reply).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&reply).unwrap()["ok"], false);
        assert!(request(&dir, json!({"cmd": "x".repeat(2 * 1024 * 1024)})).is_err());
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        drop(server);
        assert!(
            read_control(&dir).is_none(),
            "drop removes the control file"
        );
        // Shutdown is refuse-only after the wake connection; give the accept
        // thread a bounded moment to close the listener.
        let closed = (0..100).any(|_| {
            if TcpStream::connect(("127.0.0.1", port)).is_err() {
                true
            } else {
                std::thread::sleep(Duration::from_millis(10));
                false
            }
        });
        assert!(closed, "listener must close after drop");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_control_file_from_a_dead_app_is_ignored() {
        let dir = TestDir::new("omnix-control-stale");
        let write = |pid: Option<u32>| {
            let mut info = json!({"port": 1, "token": "t", "version": "0.0.0"});
            if let Some(pid) = pid {
                info["pid"] = json!(pid);
            }
            fs::write(control_file(&dir), info.to_string()).unwrap();
        };
        let mut child = crate::syscmd::command("true").spawn().unwrap();
        let dead = child.id();
        child.wait().unwrap();
        write(Some(dead));
        assert!(
            read_control(&dir).is_none(),
            "a killed app must not look live"
        );
        write(Some(std::process::id()));
        assert!(read_control(&dir).is_some(), "a running app is live");
        write(None);
        assert!(
            read_control(&dir).is_some(),
            "files from older apps carry no pid"
        );
    }

    #[test]
    fn version_mismatch_only_reports_a_different_running_app() {
        assert_eq!(
            version_mismatch("0.9.0", Some("0.8.0")),
            Some("0.8.0".into())
        );
        assert_eq!(version_mismatch("0.9.0", Some("0.9.0")), None);
        assert_eq!(version_mismatch("0.9.0", None), None);
    }
}
