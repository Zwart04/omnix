use crate::{browser, history, procs, projects, pty, sources, update, usage, workspace};
use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};
use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{ResizeDirection, Window, WindowBuilder};
use wry::dpi::{LogicalPosition as WryPos, LogicalSize as WrySize};
use wry::{Rect, WebView, WebViewBuilder};

const INDEX_HTML: &str = include_str!("../app/index.html");
const APP_CSS: &str = include_str!("../app/style.css");
const APP_JS: &str = include_str!("../app/app.js");
const XTERM_JS: &str = include_str!("../app/vendor/xterm.js");
const XTERM_CSS: &str = include_str!("../app/vendor/xterm.css");
const ADDON_FIT_JS: &str = include_str!("../app/vendor/addon-fit.js");
const ADDON_WEBGL_JS: &str = include_str!("../app/vendor/addon-webgl.js");
const TUTORIAL: &str = include_str!("../tutorial/index.html");
const AGENT_AMP: &[u8] = include_bytes!("../app/agents/amp.svg");
const AGENT_AIDER: &[u8] = include_bytes!("../app/agents/aider.svg");
const AGENT_CONTINUE: &[u8] = include_bytes!("../app/agents/continue.svg");
const AGENT_DROID: &[u8] = include_bytes!("../app/agents/droid.svg");
const AGENT_FORGE: &[u8] = include_bytes!("../app/agents/forge.svg");
const AGENT_GOOSE: &[u8] = include_bytes!("../app/agents/goose.svg");
const AGENT_JUNIE: &[u8] = include_bytes!("../app/agents/junie.svg");
const AGENT_OPENHANDS: &[u8] = include_bytes!("../app/agents/openhands.svg");
const AGENT_VIBE: &[u8] = include_bytes!("../app/agents/vibe.svg");
const LOGO_PNG: &[u8] = include_bytes!("../app/logo.png");
const LOGO_RGBA: &[u8] = include_bytes!("../app/logo.rgba");
const TAKO_PNG: &[u8] = include_bytes!("../app/tako.png");
const LOGO_SIDE: u32 = 128;

pub enum UserEvent {
    Wake,
}

enum Msg {
    Ui(String),
    BrowserChanged,
    Control(Value, Sender<Value>),
    PromptDue(String),
    PromptEnter {
        key: String,
        token: String,
    },
    Tick,
    QueueChanged(String, Arc<crate::handoff::Handoff>),
    Probe(String),
    StartTest,
    Finish(bool),
    Reply(u64, Result<Value>),
    DeepCheck,
    PtyData {
        key: String,
        data: Vec<u8>,
        reader_id: u64,
    },
    PtyExit {
        key: String,
        reader_id: u64,
    },
    PtyReaped {
        key: String,
        reader_id: u64,
        code: i64,
    },
    /// The user clicked a desktop notification for this pane.
    FocusPane(String),
    /// A session id found on disk for a pane that started without one.
    SessionFound {
        key: String,
        reader_id: u64,
        id: Option<String>,
    },
}

// FIFO workers bound simultaneous database opens. A long scan never queues ahead of
// a panel read; idle workers hold no SQLite connection or read transaction.
type HistoryOp = fn(&Path, &Value) -> Result<Value>;
type HistoryRequest = (u64, HistoryOp, Value);
type HistoryQueue = std::sync::mpsc::SyncSender<HistoryRequest>;

fn history_worker(
    root: PathBuf,
    tx: Sender<Msg>,
    proxy: EventLoopProxy<UserEvent>,
) -> HistoryQueue {
    let (jobs, requests) = std::sync::mpsc::sync_channel::<HistoryRequest>(32);
    std::thread::spawn(move || {
        for (id, run, args) in requests {
            if tx.send(Msg::Reply(id, run(&root, &args))).is_err() {
                break;
            }
            let _ = proxy.send_event(UserEvent::Wake);
        }
    });
    jobs
}

fn enqueue_history(queue: &HistoryQueue, ui: &WebView, id: u64, run: HistoryOp, args: Value) {
    if let Err(e) = queue.try_send((id, run, args)) {
        reply(ui, id, Err(anyhow!("history request not queued: {e}")));
    }
}

struct PaneProc {
    pid: u32,
    label: String,
    cwd: String,
}

/// The pane registry the CLI sees. The GUI owns it; every write goes through
/// `persist_panes` so a crashed read still finds a complete JSON file.
#[derive(Clone, Default)]
struct PaneMeta {
    label: String,
    title: String,
    cwd: String,
    agent: String,
    handoff: String,
    parent: String,
    session_id: String,
    status: String,
    exit_code: Option<i64>,
    orchestrator: bool,
    read_only: bool,
    /// True once a turn has actually begun. A TUI that is merely idle at
    /// startup must not look like a finished turn.
    turn_started: bool,
    last_output_at: u64,
    started_at: u64,
    updated_at: u64,
    /// The agent reports its own state through hooks (Claude).
    hooked: bool,
}

/// A message written but not yet proved accepted. `entered_at` stays zero
/// until Enter is a separate write, so composer echo before submission never
/// counts as a started turn.
#[derive(Clone)]
struct PendingSend {
    token: String,
    handoff: String,
    kind: &'static str,
    entered_at: u64,
    bytes: usize,
    wire: String,
    body: String,
    seen: String,
}

impl PaneMeta {
    fn json(&self, key: &str) -> Value {
        let status = if self.status.is_empty() {
            "idle"
        } else {
            &self.status
        };
        json!({
            "paneKey": key,
            "label": self.label,
            "title": self.title,
            "cwd": self.cwd,
            "agent": self.agent,
            "handoff": self.handoff,
            "parent": self.parent,
            "sessionId": self.session_id,
            "status": status,
            "state": crate::control::machine_state(status, self.exit_code),
            "exitCode": self.exit_code,
            "orchestrator": self.orchestrator,
            "readOnly": self.read_only,
            "turnStarted": self.turn_started,
            "hooked": self.hooked,
            "lastOutputAt": self.last_output_at,
            "startedAt": self.started_at,
            "updatedAt": self.updated_at,
            "updatedAtLocal": crate::control::local_time(self.updated_at),
        })
    }
}

/// Two agents in one folder edit the same files; two workers on one account
/// burn the same quota. Both are advisory: the banner explains the risk and
/// offers a one-click move, but nothing is blocked.
fn pane_conflicts(app: &App) -> Value {
    let mut folders: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut accounts: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for (key, meta) in &app.panes {
        if !app.ptys.contains_key(key) {
            continue;
        }
        if meta.agent.trim().is_empty() || meta.status == "exited" {
            continue;
        }
        let row = json!({
            "paneKey": key,
            "agent": meta.agent,
            "title": meta.title,
            "cwd": meta.cwd,
            "sessionId": meta.session_id,
        });
        if !meta.cwd.trim().is_empty() {
            folders
                .entry(meta.cwd.clone())
                .or_default()
                .push(row.clone());
        }
        let account = match crate::agent::split_agent(&meta.agent) {
            Some((base, Some(profile))) => format!("{base}:{profile}"),
            Some((base, None)) => base.to_string(),
            None => meta.agent.clone(),
        };
        accounts.entry(account).or_default().push(row);
    }
    let mut out = Vec::new();
    for (cwd, panes) in folders {
        if panes.len() > 1 {
            out.push(json!({
                "kind": "folder",
                "value": cwd,
                "message": format!("{} agents are running in this folder: {cwd}", panes.len()),
                "panes": panes,
            }));
        }
    }
    for (account, panes) in accounts {
        if panes.len() > 1 {
            out.push(json!({
                "kind": "profile",
                "value": account,
                "message": format!("{} workers use the same account/profile: {account}", panes.len()),
                "panes": panes,
            }));
        }
    }
    Value::Array(out)
}

struct App {
    content: Option<WebView>,
    browser_ctx: Option<wry::WebContext>,
    #[cfg(target_os = "linux")]
    browser_slot: gtk::Box,
    browser_state: Option<(String, bool, bool)>,
    ui: WebView,
    window: Window,
    root: PathBuf,
    history_reads: HistoryQueue,
    history_writes: HistoryQueue,
    size: (f64, f64),
    content_rect: (f64, f64, f64, f64),
    content_visible: bool,
    ptys: HashMap<String, pty::Pty>,
    stopping_ptys: Vec<std::thread::JoinHandle<()>>,
    pty_readers: HashMap<String, u64>,
    pane_procs: HashMap<String, PaneProc>,
    panes: BTreeMap<String, PaneMeta>,
    pane_tails: HashMap<String, String>,
    pane_quota_reported: HashSet<String>,
    pending_prompts: HashMap<String, String>,
    handoff_repos: HashMap<String, PathBuf>,
    prompt_trust_answered: HashSet<String>,
    prompt_ready_since: HashMap<String, u64>,
    pending_sends: HashMap<String, PendingSend>,
    waiting_handoffs: HashMap<String, Arc<crate::handoff::Handoff>>,
    signal_buf: HashMap<String, String>,
    last_signal: HashMap<String, String>,
    /// Panes whose session id lookup is running, and when each last ran.
    session_lookups: HashMap<String, (u64, bool)>,
    /// Last modification seen per pane status file (agent hooks).
    hook_seen: HashMap<String, std::time::SystemTime>,
    notifier: crate::desktop_notify::Notifier,
    keep_awake: crate::keep_awake::KeepAwake,
    ctrl: Option<crate::control::Server>,
    quit: bool,
}

fn px_rect(w: u32, h: u32) -> Rect {
    Rect {
        position: wry::dpi::PhysicalPosition::new(0, 0).into(),
        size: wry::dpi::PhysicalSize::new(w, h).into(),
    }
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
    Rect {
        position: WryPos::new(x, y).into(),
        size: WrySize::new(w.max(1.0), h.max(1.0)).into(),
    }
}

fn asset(path: &str) -> Option<(&'static [u8], &'static str)> {
    Some(match path {
        "/" | "/index.html" => (INDEX_HTML.as_bytes(), "text/html; charset=utf-8"),
        "/style.css" => (APP_CSS.as_bytes(), "text/css; charset=utf-8"),
        "/app.js" => (APP_JS.as_bytes(), "text/javascript; charset=utf-8"),
        "/vendor/xterm.js" => (XTERM_JS.as_bytes(), "text/javascript; charset=utf-8"),
        "/vendor/xterm.css" => (XTERM_CSS.as_bytes(), "text/css; charset=utf-8"),
        "/vendor/addon-fit.js" => (ADDON_FIT_JS.as_bytes(), "text/javascript; charset=utf-8"),
        "/vendor/addon-webgl.js" => (ADDON_WEBGL_JS.as_bytes(), "text/javascript; charset=utf-8"),
        "/tutorial.html" => (TUTORIAL.as_bytes(), "text/html; charset=utf-8"),
        "/agents/amp.svg" => (AGENT_AMP, "image/svg+xml"),
        "/agents/aider.svg" => (AGENT_AIDER, "image/svg+xml"),
        "/agents/continue.svg" => (AGENT_CONTINUE, "image/svg+xml"),
        "/agents/droid.svg" => (AGENT_DROID, "image/svg+xml"),
        "/agents/forge.svg" => (AGENT_FORGE, "image/svg+xml"),
        "/agents/goose.svg" => (AGENT_GOOSE, "image/svg+xml"),
        "/agents/junie.svg" => (AGENT_JUNIE, "image/svg+xml"),
        "/agents/openhands.svg" => (AGENT_OPENHANDS, "image/svg+xml"),
        "/agents/vibe.svg" => (AGENT_VIBE, "image/svg+xml"),
        "/logo.png" => (LOGO_PNG, "image/png"),
        "/tako.png" => (TAKO_PNG, "image/png"),
        _ => return None,
    })
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = text.get(index + 1..index + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn serve_plugin_panel(path: &str) -> Option<wry::http::Response<std::borrow::Cow<'static, [u8]>>> {
    let rest = path.strip_prefix("/plugin-panel/")?;
    let (plugin, rel) = rest.split_once('/')?;
    let plugin = percent_decode(plugin)?;
    let rel = percent_decode(rel)?;
    let (file, kind) = crate::plugin::panel_file(&plugin, &rel).ok()?;
    let body = std::fs::read(file).ok()?;
    wry::http::Response::builder()
            .header("Content-Type", kind)
            .header("Cache-Control", "no-store")
            .header(
                "Content-Security-Policy",
                "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
            )
            .header("X-Content-Type-Options", "nosniff")
            .body(std::borrow::Cow::Owned(body))
            .ok()
}

fn serve(req: wry::http::Request<Vec<u8>>) -> wry::http::Response<std::borrow::Cow<'static, [u8]>> {
    let path = req.uri().path().to_string();
    if let Some(response) = serve_plugin_panel(&path) {
        return response;
    }
    match asset(&path) {
        Some((body, kind)) => wry::http::Response::builder()
            .header("Content-Type", kind)
            .header("Cache-Control", "no-store")
            .body(std::borrow::Cow::Borrowed(body))
            .unwrap(),
        None => wry::http::Response::builder()
            .status(404)
            .body(std::borrow::Cow::Owned(b"not found".to_vec()))
            .unwrap(),
    }
}

fn js_escape(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

fn emit(ui: &WebView, event: &str, payload: &Value) {
    let body = payload.to_string();
    let js = format!(
        "window.__omnix&&window.__omnix.emit({},{});",
        js_escape(event),
        js_escape(&body)
    );
    let _ = ui.evaluate_script(&js);
}

fn emit_opt(ui: Option<&WebView>, event: &str, payload: &Value) {
    if let Some(ui) = ui {
        emit(ui, event, payload);
    }
}

fn reply(ui: &WebView, id: u64, result: Result<Value>) {
    let (ok, payload) = match result {
        Ok(value) => (true, value.to_string()),
        Err(err) => (
            false,
            json!({"code": "internal", "message": format!("{err:#}")}).to_string(),
        ),
    };
    let js = format!(
        "window.__omnix&&window.__omnix.reply({id},{ok},{});",
        js_escape(&payload)
    );
    if ui.evaluate_script(&js).is_err() {
        eprintln!("omnix: could not deliver reply {id}");
    }
}

fn reply_later<F>(id: u64, tx: Sender<Msg>, proxy: EventLoopProxy<UserEvent>, job: F)
where
    F: FnOnce() -> Result<Value> + Send + 'static,
{
    std::thread::spawn(move || {
        let result = job();
        let _ = tx.send(Msg::Reply(id, result));
        let _ = proxy.send_event(UserEvent::Wake);
    });
}

pub(crate) fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

fn sync_browser(app: &mut App) {
    let Some(view) = app.content.as_ref().filter(|_| app.content_visible) else {
        return;
    };
    let (Ok(url), Ok(back), Ok(forward)) = (view.url(), view.can_go_back(), view.can_go_forward())
    else {
        return;
    };
    let state = (url, back, forward);
    if app.browser_state.as_ref() == Some(&state) || browser::check_url(&state.0).is_err() {
        return;
    }
    emit(
        &app.ui,
        "browserState",
        &json!({"url": state.0, "back": back, "forward": forward}),
    );
    app.browser_state = Some(state);
}

fn place_browser(app: &mut App, args: &Value) -> Result<()> {
    let Some(view) = app.content.as_ref() else {
        bail!("browser is closed");
    };
    let (x, y, w, h) = read_rect(args);
    let visible = args.get("visible").and_then(Value::as_bool).unwrap_or(true);
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::WidgetExt;
        app.browser_slot.set_margin_start(x as i32);
        app.browser_slot.set_margin_top(y as i32);
        app.browser_slot.set_size_request(w as i32, h as i32);
        app.browser_slot.set_visible(visible);
    }
    #[cfg(not(target_os = "linux"))]
    view.set_bounds(rect(x, y, w, h))?;
    app.content_rect = (x, y, w, h);
    if visible != app.content_visible {
        view.set_visible(visible)?;
        app.content_visible = visible;
        if visible {
            sync_browser(app);
        } else {
            app.ui.focus()?;
        }
    }
    Ok(())
}

fn history_db(root: &Path) -> PathBuf {
    root.join(".omnix").join("history.sqlite")
}

/// Current branch of a working directory, shown on history cards. A missing
/// repo or a detached HEAD is simply left blank.
fn git_branch(dir: &str) -> Option<String> {
    let output = crate::syscmd::command("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if name.is_empty() || name == "HEAD" {
        None
    } else {
        Some(name)
    }
}

fn as_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn as_bool(args: &Value, key: &str) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Native folder chooser. Linux asks GTK for a `FileChooserNative`, which the
/// desktop portal renders with the system look; Windows and macOS shell out to
/// their own dialogs. Cancelling is `None`, not an error.
#[cfg(target_os = "linux")]
fn native_pick_folder(app: &App, start: Option<PathBuf>) -> Result<Option<String>> {
    use gtk::prelude::*;
    use tao::platform::unix::WindowExtUnix;

    let dialog = gtk::FileChooserNative::new(
        Some("Add project folder"),
        Some(app.window.gtk_window()),
        gtk::FileChooserAction::SelectFolder,
        Some("Add project"),
        Some("Cancel"),
    );
    if let Some(dir) = start {
        dialog.set_current_folder(dir);
    }
    let accepted = dialog.run() == gtk::ResponseType::Accept;
    let picked = dialog.file().and_then(|file| file.path());
    dialog.destroy();
    Ok(if accepted {
        picked.map(|path| path.to_string_lossy().into_owned())
    } else {
        None
    })
}

#[cfg(target_os = "windows")]
fn native_pick_folder(_app: &App, start: Option<PathBuf>) -> Result<Option<String>> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut script = String::from(
        "Add-Type -AssemblyName System.Windows.Forms; \
         $d = New-Object System.Windows.Forms.FolderBrowserDialog; \
         $d.Description = 'Add project folder';",
    );
    if let Some(dir) = start {
        let dir = dir.to_string_lossy().replace('\'', "''");
        script.push_str(&format!(" $d.SelectedPath = '{dir}';"));
    }
    script.push_str(
        " if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) \
         { Write-Output $d.SelectedPath }",
    );

    let out = crate::syscmd::command("powershell.exe")
        .args(["-NoProfile", "-STA", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("open the Windows folder picker")?;
    if !out.status.success() {
        return Ok(None);
    }
    let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok(if picked.is_empty() {
        None
    } else {
        Some(picked)
    })
}

#[cfg(target_os = "macos")]
fn native_pick_folder(_app: &App, start: Option<PathBuf>) -> Result<Option<String>> {
    let mut script =
        String::from("POSIX path of (choose folder with prompt \"Add project folder\"");
    if let Some(dir) = start {
        let dir = dir
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        script.push_str(&format!(" default location POSIX file \"{dir}\""));
    }
    script.push(')');

    let out = crate::syscmd::command("osascript")
        .args(["-e", &script])
        .output()
        .context("open the macOS folder picker")?;
    if !out.status.success() {
        let error = String::from_utf8_lossy(&out.stderr);
        if error.contains("(-128)") {
            return Ok(None);
        }
        bail!("macOS folder picker: {}", error.trim());
    }
    let picked = String::from_utf8_lossy(&out.stdout)
        .trim_end_matches(['\r', '\n'])
        .to_string();
    Ok(if picked.is_empty() {
        None
    } else {
        Some(picked)
    })
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn native_pick_folder(_app: &App, _start: Option<PathBuf>) -> Result<Option<String>> {
    Ok(None)
}

fn persist_panes_map(panes: &BTreeMap<String, PaneMeta>) {
    let rows: Vec<Value> = panes.iter().map(|(key, meta)| meta.json(key)).collect();
    let _ = crate::control::write_panes(&crate::control::runtime_dir(), &rows);
}

fn persist_panes(app: &App) {
    persist_panes_map(&app.panes);
}

fn find_pane_key(app: &App, target: &str) -> Option<String> {
    let target = target.trim();
    if target.is_empty() {
        return None;
    }
    app.panes
        .iter()
        .find(|(key, _)| key.as_str() == target)
        .or_else(|| app.panes.iter().find(|(_, meta)| meta.handoff == target))
        .or_else(|| {
            app.panes
                .iter()
                .find(|(_, meta)| meta.label == target || meta.title == target)
        })
        .map(|(key, _)| key.clone())
}

static SEND_SEQ: AtomicU64 = AtomicU64::new(1);

fn send_token() -> String {
    format!(
        "{}-{}",
        crate::control::epoch(),
        SEND_SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

struct DeliveryState<'a> {
    ptys: &'a mut HashMap<String, pty::Pty>,
    panes: &'a mut BTreeMap<String, PaneMeta>,
    pane_tails: &'a mut HashMap<String, String>,
    pane_quota_reported: &'a mut HashSet<String>,
    pending_prompts: &'a mut HashMap<String, String>,
    handoff_repos: &'a mut HashMap<String, PathBuf>,
    prompt_trust_answered: &'a mut HashSet<String>,
    prompt_ready_since: &'a mut HashMap<String, u64>,
    pending_sends: &'a mut HashMap<String, PendingSend>,
    signal_buf: &'a mut HashMap<String, String>,
    last_signal: &'a mut HashMap<String, String>,
    ui: Option<&'a WebView>,
    scheduler: Option<(&'a Sender<Msg>, &'a EventLoopProxy<UserEvent>)>,
}

impl App {
    fn delivery<'a>(
        &'a mut self,
        tx: &'a Sender<Msg>,
        proxy: &'a EventLoopProxy<UserEvent>,
    ) -> DeliveryState<'a> {
        DeliveryState {
            ptys: &mut self.ptys,
            panes: &mut self.panes,
            pane_tails: &mut self.pane_tails,
            pane_quota_reported: &mut self.pane_quota_reported,
            pending_prompts: &mut self.pending_prompts,
            handoff_repos: &mut self.handoff_repos,
            prompt_trust_answered: &mut self.prompt_trust_answered,
            prompt_ready_since: &mut self.prompt_ready_since,
            pending_sends: &mut self.pending_sends,
            signal_buf: &mut self.signal_buf,
            last_signal: &mut self.last_signal,
            ui: Some(&self.ui),
            scheduler: Some((tx, proxy)),
        }
    }
}

fn clear_pane_delivery_state(app: &mut App, key: &str) {
    app.pty_readers.remove(key);
    app.session_lookups.remove(key);
    app.pane_procs.remove(key);
    app.pane_tails.remove(key);
    app.pane_quota_reported.remove(key);
    app.pending_prompts.remove(key);
    app.handoff_repos.remove(key);
    app.prompt_trust_answered.remove(key);
    app.pending_sends.remove(key);
    if let Some(record) = app.waiting_handoffs.remove(key) {
        if let Err(err) = crate::handoff::mark_cancelled(&record) {
            eprintln!("omnix: cancel {key}: {err:#}");
        }
    }
    app.prompt_ready_since.remove(key);
    app.signal_buf.remove(key);
    app.last_signal.remove(key);
    app.hook_seen.remove(key);
    let _ = std::fs::remove_file(crate::status_hooks::status_file(
        &crate::control::runtime_dir(),
        key,
    ));
}

fn publish_status_state(
    state: &DeliveryState<'_>,
    key: &str,
    meta: &PaneMeta,
    old: &str,
    new: &str,
) {
    if old == new {
        return;
    }
    log_state_map(state.ptys, key, meta, old, new);
    emit_opt(state.ui, "paneState", &meta.json(key));
    persist_panes_map(state.panes);
}

fn publish_status(app: &App, key: &str, meta: &PaneMeta, old: &str, new: &str) {
    if old == new {
        return;
    }
    log_state(app, key, meta, old, new);
    emit(&app.ui, "paneState", &meta.json(key));
    persist_panes(app);
}

fn schedule_enter(key: &str, token: String, tx: &Sender<Msg>, proxy: &EventLoopProxy<UserEvent>) {
    let key = key.to_owned();
    let tx = tx.clone();
    let proxy = proxy.clone();
    std::thread::spawn(move || {
        // Long bracketed pastes need a beat before CR means "submit".
        std::thread::sleep(Duration::from_millis(500));
        let _ = tx.send(Msg::PromptEnter { key, token });
        let _ = proxy.send_event(UserEvent::Wake);
    });
}

/// Write the paste (and only the paste), then press Enter in a second write.
/// A strict TUI treats a paste terminator followed by CR in one read as paste
/// content and leaves the brief in its composer.
fn write_agent_input_state(
    state: &mut DeliveryState<'_>,
    key: &str,
    text: &str,
    kind: &'static str,
    token: String,
) -> Result<()> {
    if state.pending_sends.contains_key(key) {
        bail!("pane '{key}' is still accepting the previous message");
    }
    let handoff = state
        .panes
        .get(key)
        .map(|meta| meta.handoff.clone())
        .unwrap_or_default();
    let session = state
        .ptys
        .get_mut(key)
        .ok_or_else(|| anyhow!("pane '{key}' has no live process"))?;
    use std::io::Write;
    let paste = if text.contains('\n') {
        format!("\x1b[200~{}\x1b[201~", text.trim_end())
    } else {
        text.to_string()
    };
    session.writer.write_all(paste.as_bytes())?;
    session.writer.flush()?;
    if let Some((tx, proxy)) = state.scheduler {
        schedule_enter(key, token.clone(), tx, proxy);
    }
    state.pending_sends.insert(
        key.to_string(),
        PendingSend {
            token,
            handoff,
            kind,
            entered_at: 0,
            bytes: text.len(),
            wire: paste,
            body: text.trim_end().to_string(),
            seen: String::new(),
        },
    );
    Ok(())
}

fn write_agent_input(
    app: &mut App,
    key: &str,
    text: &str,
    kind: &'static str,
    token: String,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) -> Result<()> {
    let mut state = app.delivery(tx, proxy);
    write_agent_input_state(&mut state, key, text, kind, token)
}

fn send_pending_enter_state(state: &mut DeliveryState<'_>, key: &str, now: u64) -> bool {
    let mut failed = false;
    let mut entered = false;
    if let Some(pending) = state.pending_sends.get_mut(key) {
        if pending.entered_at == 0 {
            if let Some(session) = state.ptys.get_mut(key) {
                use std::io::Write;
                if session.writer.write_all(b"\r").is_ok() && session.writer.flush().is_ok() {
                    pending.entered_at = now;
                    entered = true;
                } else {
                    failed = true;
                }
            } else {
                failed = true;
            }
        }
    }
    if failed {
        state.pending_sends.remove(key);
    }
    entered
}

fn expire_pending_sends_state(state: &mut DeliveryState<'_>, now: u64) {
    let expired: Vec<String> = state
        .pending_sends
        .iter()
        .filter(|(_, pending)| {
            pending.entered_at > 0 && now.saturating_sub(pending.entered_at) >= 4
        })
        .map(|(key, _)| key.clone())
        .collect();
    for key in expired {
        if let Some(pending) = state.pending_sends.remove(&key) {
            let kind = if pending.kind == "handoff-prompt" {
                "handoff-prompt-not-accepted"
            } else {
                "agent-message-not-accepted"
            };
            crate::control::event(
                kind,
                json!({
                    "pane": key,
                    "handoff": pending.handoff,
                    "sendId": pending.token,
                    "accepted": false,
                    "reason": "no output after Enter within 4s",
                }),
            );
            emit_opt(
                state.ui,
                "toast",
                &json!({
                    "level": "warn",
                    "message": "Message not accepted by the agent (no output after Enter)"
                }),
            );
        }
    }
}

fn plain_echo(text: &str) -> String {
    crate::control::strip_terminal_escapes(&text.replace('\r', ""))
        .trim()
        .to_string()
}

/// A PTY in canonical mode echoes the paste back even when the child never
/// reads stdin (`sleep 60`). Echo alone is not a started turn: require output
/// that goes beyond both the visible body and the raw paste wire.
fn maybe_accept_pending_send_state(
    state: &mut DeliveryState<'_>,
    key: &str,
    text: &str,
    signal_present: bool,
    working_signal: bool,
    now: u64,
) {
    let proven = if let Some(pending) = state.pending_sends.get_mut(key) {
        if pending.entered_at == 0 {
            false
        } else {
            pending.seen.push_str(text);
            let seen = plain_echo(&pending.seen);
            let body = plain_echo(&pending.body);
            let wire = plain_echo(&pending.wire);
            working_signal || crate::control::output_beyond_echo(&seen, &body, &wire)
        }
    } else {
        false
    };
    if proven {
        accept_pending_send_state(state, key, signal_present, now);
    }
}

fn confirm_handoff_delivery(handoff_name: &str, repo: Option<&Path>, pane_key: &str) {
    if handoff_name.is_empty() {
        return;
    }
    let found = crate::handoff::find_any(handoff_name)
        .or_else(|| repo.and_then(|root| crate::handoff::find_in(root, handoff_name)));
    if let Some(mut record) = found {
        let _ = crate::handoff::mark_delivered(&mut record, pane_key);
    }
}

fn accept_pending_send_state(
    state: &mut DeliveryState<'_>,
    key: &str,
    keep_signal_status: bool,
    now: u64,
) {
    let Some(pending) = state.pending_sends.remove(key) else {
        return;
    };
    let old = state
        .panes
        .get(key)
        .map(|meta| meta.status.clone())
        .unwrap_or_default();
    if !keep_signal_status {
        let was_quota = state
            .panes
            .get(key)
            .is_some_and(|meta| meta.status == "quota");
        if was_quota {
            // The old quota text stays in the tail and would mark the pane
            // again on the next redraw. Drop it with the wall.
            state.pane_quota_reported.remove(key);
            state.pane_tails.remove(key);
        }
        if let Some(meta) = state.panes.get_mut(key) {
            if !matches!(meta.status.as_str(), "approval" | "failed") {
                meta.status = "working".into();
                meta.turn_started = true;
                meta.last_output_at = now;
                meta.updated_at = now;
            }
        }
    }
    if let Some(meta) = state.panes.get(key).cloned() {
        publish_status_state(state, key, &meta, &old, &meta.status);
    }
    let kind = if pending.kind == "handoff-prompt" {
        "handoff-prompt-sent"
    } else {
        "agent-message-sent"
    };
    crate::control::event(
        kind,
        json!({
            "pane": key,
            "handoff": pending.handoff,
            "bytes": pending.bytes,
            "sendId": pending.token,
            "accepted": true,
        }),
    );
    if pending.kind == "handoff-prompt" {
        let repo = state.handoff_repos.get(key).map(PathBuf::as_path);
        confirm_handoff_delivery(&pending.handoff, repo, key);
    }
    emit_opt(
        state.ui,
        "toast",
        &json!({
            "level": "ok",
            "message": if pending.kind == "handoff-prompt" {
                "Handoff prompt accepted"
            } else {
                "Message accepted"
            }
        }),
    );
}

/// A quota error is a wall, not a transient status: an agent that keeps
/// retrying and redrawing `working`/`done` must stay `quota` until the user
/// sends a new prompt. Otherwise the sidebar and popup flip every few seconds.
fn signal_status(current: &str, signal: &str, turn_started: bool) -> Option<&'static str> {
    if current == "quota" {
        return Some("quota");
    }
    match signal {
        "idle" | "done" => Some(if turn_started { "done" } else { "idle" }),
        "working" => Some("working"),
        "approval" | "needs-approval" => Some("approval"),
        "stalled" => Some("stalled"),
        "quota" => Some("quota"),
        _ => None,
    }
}

fn push_rolling_window(buf: &mut String, text: &str) {
    buf.push_str(text);
    if buf.len() > 8192 {
        let mut drop_to = buf.len() - 4096;
        while !buf.is_char_boundary(drop_to) {
            drop_to += 1;
        }
        // Don't turn a clipped OSC title into visible text at the start of the tail.
        if let Some(start) = buf[..drop_to].rfind("\x1b]") {
            let prefix = &buf[start..drop_to];
            if !prefix.contains(['\x07', '\u{9c}']) && !prefix.contains("\x1b\\") {
                if start >= buf.len() - 8192 {
                    drop_to = start;
                } else {
                    let end = buf[drop_to..].find(['\x07', '\u{9c}', '\x1b']);
                    drop_to += end.unwrap_or(buf.len() - drop_to);
                }
            }
        }
        buf.drain(..drop_to);
    }
}

/// Env that lets the agent's own hooks report its state for this pane. A
/// stale file from an earlier pane with the same key is dropped first.
fn status_env(key: &str) -> Vec<(String, String)> {
    let file = crate::status_hooks::status_file(&crate::control::runtime_dir(), key);
    let _ = std::fs::remove_file(&file);
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    vec![
        (crate::status_hooks::ENV_PANE.to_string(), key.to_string()),
        (
            crate::status_hooks::ENV_FILE.to_string(),
            file.to_string_lossy().into_owned(),
        ),
    ]
}

/// Feed hook-reported states into the same path as an OSC 7501 frame, so the
/// pane registry, the CLI, events, and the UI all see one truth.
fn read_hook_states(app: &mut App, tx: &Sender<Msg>, proxy: &EventLoopProxy<UserEvent>) {
    let run = crate::control::runtime_dir();
    let keys: Vec<String> = app
        .panes
        .iter()
        .filter(|(key, meta)| app.ptys.contains_key(*key) && !meta.agent.is_empty())
        .map(|(key, _)| key.clone())
        .collect();
    for key in keys {
        let file = crate::status_hooks::status_file(&run, &key);
        let Ok(modified) = std::fs::metadata(&file).and_then(|m| m.modified()) else {
            continue;
        };
        if app.hook_seen.get(&key) == Some(&modified) {
            continue;
        }
        app.hook_seen.insert(key.clone(), modified);
        let Some(state) = crate::status_hooks::read_state(&file) else {
            continue;
        };
        let Some(meta) = app.panes.get_mut(&key) else {
            continue;
        };
        // Claude reports every transition, so its pane stops guessing from
        // output; Codex only reports "turn done" and keeps the heuristics.
        if crate::agent::base_agent(&meta.agent) == "claude" && !meta.hooked {
            meta.hooked = true;
            let snapshot = meta.clone();
            emit(&app.ui, "paneState", &snapshot.json(&key));
        }
        let current = app
            .panes
            .get(&key)
            .map(|m| m.status.clone())
            .unwrap_or_default();
        let same = current == state || (state == "idle" && current == "done");
        if same {
            continue;
        }
        // The UI may have moved the pane (Enter, a quiet spell) since the last
        // hook, so the hook's word is always fresh news here.
        app.last_signal.remove(&key);
        // A hook saying "working" is a real new turn (prompt submitted, tool
        // running): the quota wall is behind it. Output guesses never clear it.
        if current == "quota" && state == "working" {
            app.pane_quota_reported.remove(&key);
            app.pane_tails.remove(&key);
            if let Some(meta) = app.panes.get_mut(&key) {
                meta.status = "idle".into();
            }
        }
        let frame = format!("\x1b]7501;state={state}:app=hook\x1b\\");
        process_agent_chunk(app, &key, &frame, tx, proxy);
    }
}

/// Seconds between lookups for one pane: quick at first (the CLI writes its
/// session soon after it starts, or with the first prompt), slower later.
fn session_lookup_gap(age: u64) -> u64 {
    if age < 120 {
        3
    } else if age < 1800 {
        15
    } else {
        60
    }
}

/// Codex, OpenCode, OMP, and Antigravity choose their own session id and never
/// print it. Read it from the CLI's own store off the UI thread, so a pane can
/// be handed off, resumed, and tracked like a Claude pane.
fn start_session_lookups(
    app: &mut App,
    now: u64,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let mut due = Vec::new();
    for (key, meta) in &app.panes {
        let Some(&reader_id) = app.pty_readers.get(key) else {
            continue;
        };
        if !meta.session_id.is_empty()
            || meta.read_only
            || meta.cwd.is_empty()
            || !crate::discover::needs_lookup(&meta.agent)
            || key.starts_with("login:")
        {
            continue;
        }
        let age = now.saturating_sub(meta.started_at);
        if age < 2 {
            continue;
        }
        let (last, running) = app.session_lookups.get(key).copied().unwrap_or((0, false));
        if running || now.saturating_sub(last) < session_lookup_gap(age) {
            continue;
        }
        due.push((
            key.clone(),
            meta.agent.clone(),
            reader_id,
            meta.cwd.clone(),
            meta.started_at,
        ));
    }
    if due.is_empty() {
        return;
    }
    let taken = std::sync::Arc::new(
        app.panes
            .values()
            .filter(|meta| !meta.session_id.is_empty())
            .map(|meta| meta.session_id.clone())
            .collect::<HashSet<_>>(),
    );
    for (key, agent, reader_id, cwd, since) in due {
        app.session_lookups.insert(key.clone(), (now, true));
        let root = app.root.clone();
        let taken = taken.clone();
        let tx = tx.clone();
        let proxy = proxy.clone();
        std::thread::spawn(move || {
            let id = crate::discover::find(&root, &agent, &cwd, since, &taken);
            let _ = tx.send(Msg::SessionFound { key, reader_id, id });
            let _ = proxy.send_event(UserEvent::Wake);
        });
    }
}

/// Record a looked-up id once: the pane registry, the resume list, and the UI.
fn adopt_session_id(app: &mut App, key: &str, id: &str) {
    if app
        .panes
        .iter()
        .any(|(other, meta)| other != key && meta.session_id == id)
    {
        return;
    }
    let Some(meta) = app.panes.get_mut(key) else {
        return;
    };
    if !meta.session_id.is_empty() {
        return;
    }
    meta.session_id = id.to_string();
    meta.updated_at = crate::control::epoch();
    let (agent, cwd) = (meta.agent.clone(), meta.cwd.clone());
    app.session_lookups.remove(key);
    let cwd_path = PathBuf::from(&cwd);
    let tracked = workspace::track(&app.root, &cwd_path, &agent, id, &cwd_path, key).ok();
    persist_panes(app);
    emit(
        &app.ui,
        "paneSession",
        &json!({ "paneKey": key, "sessionId": id, "trackedSession": tracked }),
    );
}

/// Update session id and prompt-readiness tail for every agent pane (including
/// `--orchestrator` panes so their initial brief prompt settles on time).
fn record_agent_tail(
    panes: &mut BTreeMap<String, PaneMeta>,
    pane_tails: &mut HashMap<String, String>,
    key: &str,
    text: &str,
) -> (bool, bool) {
    let mut is_agent = false;
    let mut session_updated = false;
    if let Some(meta) = panes.get_mut(key) {
        is_agent = !meta.agent.trim().is_empty();
        if is_agent && meta.session_id.is_empty() {
            if let Some(sid) = crate::agent::extract_session_id(text) {
                meta.session_id = sid;
                session_updated = true;
            }
        }
    }
    if is_agent {
        let tail = match pane_tails.get_mut(key) {
            Some(tail) => tail,
            None => pane_tails.entry(key.to_owned()).or_default(),
        };
        push_rolling_window(tail, text);
    }
    (is_agent, session_updated)
}

// Retain only an incomplete escape sequence across reads. Rescanning previous
// frames for every PTY chunk can starve the UI during concurrent output.
fn next_agent_signal(buf: &mut String, text: &str) -> Option<crate::control::AgentSignal> {
    if buf.is_empty() && !text.contains('\x1b') {
        return None;
    }
    buf.push_str(text);
    let signal = crate::control::agent_signal(buf);
    let start = buf.rfind("\x1b]").filter(|&i| {
        let suffix = &buf[i..];
        suffix.len() <= 8192 && !suffix.contains('\x07') && !suffix.contains("\x1b\\")
    });
    let keep_from = start.unwrap_or_else(|| buf.len() - usize::from(buf.ends_with('\x1b')));
    buf.drain(..keep_from);
    signal
}

/// Readiness, trust, and acceptance are driven by PTY bytes. The fixed timer
/// remains only as a fallback for TUIs that never draw a composer marker.
fn process_agent_chunk_state(state: &mut DeliveryState<'_>, key: &str, text: &str, now: u64) {
    let buf = match state.signal_buf.get_mut(key) {
        Some(buf) => buf,
        None => state.signal_buf.entry(key.to_owned()).or_default(),
    };
    let parsed = next_agent_signal(buf, text);
    let fresh_signal = parsed.and_then(|signal| {
        if state.last_signal.get(key) == Some(&signal.state) {
            None
        } else {
            Some(signal.state)
        }
    });
    if let Some(next_state) = fresh_signal.clone() {
        state.last_signal.insert(key.to_string(), next_state);
    }
    let signal_present = fresh_signal.is_some();
    let working_signal = fresh_signal.as_deref() == Some("working");
    let mut transition = None;
    if let Some(meta) = state.panes.get_mut(key) {
        meta.last_output_at = now;
        meta.updated_at = now;
        let old = meta.status.clone();
        if let Some(next_signal) = fresh_signal {
            if next_signal == "working" && old != "quota" {
                meta.turn_started = true;
            }
            if let Some(next) = signal_status(&old, &next_signal, meta.turn_started) {
                meta.status = next.to_string();
            }
        } else if old == "stalled" {
            meta.status = "working".into();
        }
        if old != meta.status {
            transition = Some((meta.clone(), old));
        }
    }
    if let Some((meta, old)) = transition {
        publish_status_state(state, key, &meta, &old, &meta.status);
    }
    maybe_accept_pending_send_state(state, key, text, signal_present, working_signal, now);

    deliver_pending_prompt_state(state, key, now);
}

fn process_agent_chunk(
    app: &mut App,
    key: &str,
    text: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let mut state = app.delivery(tx, proxy);
    process_agent_chunk_state(&mut state, key, text, crate::control::epoch());
}

/// Seconds a pane must look ready before a queued brief is typed.
const PROMPT_SETTLE_SECS: u64 = 5;

/// Judged from the moment the pane first looked ready, not from its last
/// output: a silent agent settles on the clock alone.
fn prompt_settled(ready_since: u64, now: u64) -> bool {
    now.saturating_sub(ready_since) >= PROMPT_SETTLE_SECS
}

/// Types a queued handoff brief once the pane has looked ready for 5 s.
/// Runs on every output chunk and on the 1 s tick, so an agent that draws
/// its prompt once and then stays silent still receives the brief.
fn deliver_pending_prompt_state(state: &mut DeliveryState<'_>, key: &str, now: u64) {
    if !state.pending_prompts.contains_key(key) {
        return;
    }
    let tail = state
        .pane_tails
        .get(key)
        .map(String::as_str)
        .unwrap_or_default();
    if !state.prompt_trust_answered.contains(key) && crate::control::needs_trust_answer(tail) {
        state.prompt_trust_answered.insert(key.to_string());
        state.prompt_ready_since.remove(key);
        if let Some(session) = state.ptys.get_mut(key) {
            use std::io::Write;
            let _ = session.writer.write_all(b"\r");
            let _ = session.writer.flush();
        }
        return;
    }
    if crate::control::agent_ready(tail) {
        let since = *state
            .prompt_ready_since
            .entry(key.to_string())
            .or_insert(now);
        // Codex can draw an empty composer before its trust modal and needs
        // a few seconds after the modal closes before it accepts a paste.
        if prompt_settled(since, now) {
            state.prompt_ready_since.remove(key);
            if let Some(prompt) = state.pending_prompts.remove(key) {
                let token = send_token();
                if let Err(err) =
                    write_agent_input_state(state, key, &prompt, "handoff-prompt", token)
                {
                    emit_opt(
                        state.ui,
                        "toast",
                        &json!({"level": "error", "message": format!("Prompt not written: {err}")}),
                    );
                }
            }
        }
    } else {
        state.prompt_ready_since.remove(key);
    }
}

fn deliver_pending_prompt(
    app: &mut App,
    key: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let mut state = app.delivery(tx, proxy);
    deliver_pending_prompt_state(&mut state, key, crate::control::epoch());
}

fn attach_reader(
    app: &mut App,
    mut reader: Box<dyn Read + Send>,
    key: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    static NEXT_READER: AtomicU64 = AtomicU64::new(1);
    let reader_id = NEXT_READER.fetch_add(1, Ordering::Relaxed);
    app.pty_readers.insert(key.to_owned(), reader_id);
    let tx = tx.clone();
    let proxy = proxy.clone();
    let key = key.to_owned();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx
                        .send(Msg::PtyData {
                            key: key.clone(),
                            reader_id,
                            data: buf[..n].to_vec(),
                        })
                        .is_err()
                    {
                        return;
                    }
                    let _ = proxy.send_event(UserEvent::Wake);
                }
            }
        }
        let _ = tx.send(Msg::PtyExit { key, reader_id });
        let _ = proxy.send_event(UserEvent::Wake);
    });
}

fn schedule_prompt_fallback(
    key: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
    delay_ms: u64,
) {
    let timer_key = key.to_string();
    let timer_tx = tx.clone();
    let timer_proxy = proxy.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(delay_ms));
        let _ = timer_tx.send(Msg::PromptDue(timer_key));
        let _ = timer_proxy.send_event(UserEvent::Wake);
    });
}

fn start_handoff_agent(
    app: &mut App,
    record: &crate::handoff::Handoff,
    key: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
    open: bool,
) -> Result<u32> {
    let cwd = PathBuf::from(&record.worktree);
    if !cwd.is_dir() {
        bail!("worktree is missing: {}", cwd.display());
    }
    let agent = record.agent.as_str();
    let options = crate::agent::LaunchOptions {
        model: record.model.clone(),
        effort: record.effort.clone(),
        mode: matches!(crate::agent::base_agent(agent), "antigravity" | "claude")
            .then(|| record.mode.clone())
            .flatten(),
        prompt: None,
    };
    let mut extra = crate::agent::extra_args(agent, &options)?;
    let generated_session = if crate::agent::base_agent(agent) == "claude" {
        let sid = crate::agent::new_session_id();
        extra.extend(crate::agent::new_session_args(agent, &sid));
        Some(sid)
    } else {
        None
    };
    if let Some(sid) = &generated_session {
        if let Some(mut rec) = crate::handoff::find_any(&record.name) {
            rec.session_id = Some(sid.clone());
            let _ = crate::handoff::save(&rec);
        }
    }
    let mut extra_env = crate::agent::model_env(agent, options.model.as_deref());
    extra_env.extend(status_env(key));
    let spawned = pty::spawn_agent_with(&app.root, agent, None, &cwd, &extra, &extra_env)?;
    let pid = spawned.pid;
    let reader = spawned.reader;
    app.ptys.insert(key.to_string(), spawned.pty);
    app.pane_procs.insert(
        key.to_string(),
        PaneProc {
            pid,
            label: record.name.clone(),
            cwd: cwd.to_string_lossy().into_owned(),
        },
    );
    let now = crate::control::epoch();
    let meta = PaneMeta {
        label: record.name.clone(),
        title: record.name.clone(),
        cwd: cwd.to_string_lossy().into_owned(),
        agent: agent.to_string(),
        handoff: record.name.clone(),
        parent: record.parent.clone().unwrap_or_default(),
        session_id: generated_session
            .clone()
            .or_else(|| record.session_id.clone())
            .unwrap_or_default(),
        status: "working".into(),
        exit_code: None,
        orchestrator: record.orchestrator,
        read_only: false,
        turn_started: false,
        last_output_at: now,
        started_at: now,
        updated_at: now,
        hooked: false,
    };
    app.panes.insert(key.to_string(), meta.clone());
    app.handoff_repos
        .insert(key.to_string(), PathBuf::from(&record.repo));
    if let Ok(text) = std::fs::read_to_string(&record.brief) {
        if text.len() <= 256 * 1024 {
            app.pending_prompts.insert(key.to_string(), text);
        }
    }
    schedule_prompt_fallback(key, tx, proxy, 8000);
    if open {
        emit(&app.ui, "paneOpen", &meta.json(key));
    }
    // Start reading only after a new tab exists, so the first TUI frame is not
    // dropped between the spawn and paneOpen.
    attach_reader(app, reader, key, tx, proxy);
    crate::control::event(
        "agent-started",
        json!({ "pane": key, "handoff": record.name, "agent": agent, "root": "control" }),
    );
    persist_panes(app);
    Ok(pid)
}

fn queued_record(
    snapshot: &crate::handoff::Handoff,
    path: &Path,
) -> Option<crate::handoff::Handoff> {
    let fresh: crate::handoff::Handoff = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    (!fresh.closed && fresh.id == snapshot.id && fresh.outcome == "queued").then_some(fresh)
}

fn spawn_handoff_waiting(
    app: &mut App,
    mut record: crate::handoff::Handoff,
    key: &str,
    reason: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) -> Result<Value> {
    let cwd = PathBuf::from(&record.worktree);
    if !cwd.is_dir() {
        bail!("worktree is missing: {}", cwd.display());
    }
    let now = crate::control::epoch();
    let meta = PaneMeta {
        label: record.name.clone(),
        title: record.name.clone(),
        cwd: cwd.to_string_lossy().into_owned(),
        agent: record.agent.clone(),
        handoff: record.name.clone(),
        parent: record.parent.clone().unwrap_or_default(),
        session_id: record.session_id.clone().unwrap_or_default(),
        status: "queued".into(),
        exit_code: None,
        orchestrator: record.orchestrator,
        read_only: false,
        turn_started: false,
        last_output_at: now,
        started_at: now,
        updated_at: now,
        hooked: false,
    };
    record.pane_key = Some(key.to_string());
    crate::handoff::mark_queued(&mut record, reason)?;
    let record_path = crate::handoff::record_path(&record);
    let message = crate::handoff::queue_display(&record);
    app.panes.insert(key.to_string(), meta.clone());
    let queued = Arc::new(record);
    watch_queue(key, &queued, record_path, tx, proxy);
    app.waiting_handoffs.insert(key.to_string(), queued);
    let mut payload = meta.json(key);
    payload["queueReason"] = json!(reason);
    emit(&app.ui, "paneOpen", &payload);
    persist_panes(app);

    Ok(json!({
        "paneKey": key,
        "waiting": true,
        "reason": reason,
        "message": message,
        "queueSaved": true,
    }))
}

fn watch_queue(
    key: &str,
    queued: &Arc<crate::handoff::Handoff>,
    record_path: PathBuf,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let watch = Arc::downgrade(queued);
    let key_thread = key.to_string();
    let tx = tx.clone();
    let proxy = proxy.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some(queued) = watch.upgrade() else {
                return;
            };
            if let Some(fresh) = queued_record(&queued, &record_path) {
                if crate::handoff::queue_wait_reason(&fresh).is_some() {
                    continue;
                }
            }
            let _ = tx.send(Msg::QueueChanged(key_thread, queued));
            let _ = proxy.send_event(UserEvent::Wake);
            break;
        }
    });
}

fn log_state_map(
    ptys: &HashMap<String, pty::Pty>,
    key: &str,
    meta: &PaneMeta,
    old: &str,
    new: &str,
) {
    if old == new {
        return;
    }
    let kind = match new {
        "done" => "agent-turn-done",
        "approval" => "agent-needs-approval",
        "failed" => "agent-exited",
        "working" => "agent-working",
        "stalled" => "agent-stalled",
        _ => return,
    };
    let pane = ptys.contains_key(key);
    crate::control::event(
        kind,
        json!({
            "pane": key,
            "handoff": meta.handoff,
            "agent": meta.agent,
            "title": meta.title,
            "previous": old,
            "live": pane,
        }),
    );
    // A plain shell going quiet after `ls` is not news worth a desktop popup.
    if (new == "done" || new == "approval") && !meta.agent.trim().is_empty() {
        let who = if meta.handoff.is_empty() {
            &meta.title
        } else {
            &meta.handoff
        };
        // Desktop popups come from the window (it knows focus and which
        // project is on screen); a webhook still hears every one.
        crate::control::notify_webhook(
            if new == "done" {
                "Worker finished"
            } else {
                "Worker needs approval"
            },
            who,
        );
    }
}

fn log_state(app: &App, key: &str, meta: &PaneMeta, old: &str, new: &str) {
    log_state_map(&app.ptys, key, meta, old, new);
}

fn ai_memory(app: &App) -> Value {
    let table = procs::snapshot();
    let mut rss = 0u64;
    let mut count = 0usize;
    for pane in app.pane_procs.values() {
        let (pane_rss, pane_count) = table.sum_tree(pane.pid);
        if pane_count > 0 {
            rss = rss.saturating_add(pane_rss);
            count += pane_count;
        }
    }
    let limit = std::env::var("OMNIX_AI_RAM_MB")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|mb| *mb > 0)
        .map(|mb| mb.saturating_mul(1024 * 1024))
        .or_else(usage::default_budget);
    json!({
        "rss": rss,
        "processes": count,
        "limitBytes": limit,
        "over": limit.map(|limit| rss > limit).unwrap_or(false),
    })
}

fn pty_spawn(
    app: &mut App,
    args: &Value,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) -> Result<Value> {
    let key = as_str(args, "paneKey").ok_or_else(|| anyhow!("paneKey is required"))?;
    if key.len() > 64
        || !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_'))
    {
        return Err(anyhow!("invalid paneKey"));
    }
    if app.ptys.contains_key(&key) || app.panes.contains_key(&key) {
        bail!("pane key '{key}' is already in use");
    }
    let cwd = as_str(args, "cwd")
        .map(PathBuf::from)
        .unwrap_or_else(|| app.root.clone());
    let shell = as_str(args, "shell");
    let agent = as_str(args, "agent");
    let mut session = as_str(args, "sessionId");
    let command = as_str(args, "command");
    // Orca: a Claude session that was never saved cannot be resumed; start a
    // fresh one under the same id instead of a red "No conversation found".
    let mut fresh = false;
    if let (Some(a), Some(id)) = (agent.as_deref(), session.as_deref()) {
        if crate::agent::base_agent(a) == "claude"
            && !crate::agent::claude_session_saved(&crate::control::home(), &app.root, a, id)
        {
            fresh = true;
        }
    }
    let fresh_id = if fresh { session.take() } else { None };
    let label = as_str(args, "label")
        .or_else(|| agent.clone())
        .or_else(|| {
            command
                .as_deref()
                .and_then(|line| line.split_whitespace().next())
                .map(str::to_string)
        })
        .or_else(|| shell.clone())
        .unwrap_or_else(|| "terminal".into());
    let label: String = label.chars().filter(|c| !c.is_control()).take(48).collect();
    let handoff = as_str(args, "handoff").unwrap_or_default();
    let mut options = crate::agent::LaunchOptions {
        model: as_str(args, "model"),
        effort: as_str(args, "effort"),
        mode: as_str(args, "mode"),
        prompt: as_str(args, "prompt"),
    };
    let mut team_prompt = None;
    let team_record = if key.strip_prefix("team:") == Some(handoff.as_str()) {
        let record =
            crate::handoff::find_any(&handoff).context("team handoff is no longer open")?;
        if agent.as_deref() != Some(record.agent.as_str())
            || cwd != Path::new(&record.worktree)
            || options.model != record.model
            || as_str(args, "parent") != record.parent
            || as_bool(args, "orchestrator") != record.orchestrator
            || options.prompt.is_none()
            || command.is_some()
            || as_bool(args, "login")
        {
            bail!("team launch does not match handoff {handoff}");
        }
        // Only OpenCode accepts the first turn on argv. Other TUIs must settle
        // before a paste; use the same acknowledgement path as CLI handoffs.
        if !matches!(
            crate::agent::base_agent(&record.agent),
            "opencode" | "opencode2"
        ) || options
            .prompt
            .as_ref()
            .is_some_and(|p| p.chars().count() > 20000)
        {
            team_prompt = options.prompt.take();
        }
        Some(record)
    } else {
        None
    };
    let extra = match &agent {
        Some(agent) => crate::agent::extra_args(agent, &options)?,
        None => Vec::new(),
    };
    let mut extra = extra;
    let generated_session = match (&agent, &session) {
        (Some(a), None) if crate::agent::base_agent(a) == "claude" => {
            let sid = fresh_id.unwrap_or_else(crate::agent::new_session_id);
            extra.extend(crate::agent::new_session_args(a, &sid));
            Some(sid)
        }
        _ => None,
    };
    let extra_env = match &agent {
        Some(agent) => {
            let mut env = crate::agent::model_env(agent, options.model.as_deref());
            env.extend(status_env(&key));
            env
        }
        None => Vec::new(),
    };
    let login = args.get("login").and_then(Value::as_bool).unwrap_or(false);
    let (spawned, initial_prompt) = if login {
        let agent = agent
            .as_deref()
            .ok_or_else(|| anyhow!("agent is required for a login tab"))?;
        let (spawned, prompt) = pty::spawn_login(&app.root, agent, &cwd)?;
        (spawned, prompt)
    } else {
        let spawned = match (agent.clone(), session.clone(), command) {
            (_, _, Some(line)) => {
                if line.len() > 240 {
                    return Err(anyhow!("command is too long"));
                }
                pty::spawn_command(&line, &cwd)?
            }
            (Some(a), s, None) => {
                pty::spawn_agent_with(&app.root, &a, s.as_deref(), &cwd, &extra, &extra_env)?
            }
            _ => pty::spawn(shell.as_deref(), &cwd, None)?,
        };
        (spawned, None)
    };
    if let Some(mut record) = team_record {
        record.session_id = generated_session.clone();
        let result = if team_prompt.is_some() {
            crate::handoff::mark_unconfirmed(&mut record, &key)
        } else {
            // The child already received --prompt as a single argument.
            crate::handoff::mark_delivered(&mut record, &key)
        };
        if let Err(err) = result {
            stop_pty(spawned.pty);
            return Err(err.context(format!("record team pane {key}")));
        }
        app.handoff_repos
            .insert(key.clone(), PathBuf::from(record.repo));
    }
    let pid = spawned.pid;
    let reader = spawned.reader;
    app.ptys.insert(key.clone(), spawned.pty);
    app.pane_procs.insert(
        key.clone(),
        PaneProc {
            pid,
            label: label.clone(),
            cwd: cwd.to_string_lossy().into_owned(),
        },
    );
    // Auto track: a resumed session is already named, so sleep/resume
    // can find it later without another CLI call.
    let tracked = agent
        .as_deref()
        .zip(generated_session.as_deref().or(session.as_deref()))
        .and_then(|(agent, sid)| workspace::track(&app.root, &cwd, agent, sid, &cwd, &key).ok());
    let title = as_str(args, "title").unwrap_or_else(|| label.clone());
    let meta = PaneMeta {
        label: label.clone(),
        title: title.chars().filter(|c| !c.is_control()).take(80).collect(),
        cwd: cwd.to_string_lossy().into_owned(),
        agent: as_str(args, "agent").unwrap_or_default(),
        handoff: handoff.clone(),
        parent: as_str(args, "parent").unwrap_or_default(),
        session_id: generated_session
            .clone()
            .or_else(|| as_str(args, "sessionId"))
            .unwrap_or_default(),
        status: "working".into(),
        exit_code: None,
        orchestrator: as_bool(args, "orchestrator"),
        read_only: as_bool(args, "readOnly"),
        turn_started: false,
        last_output_at: crate::control::epoch(),
        started_at: crate::control::epoch(),
        updated_at: crate::control::epoch(),
        hooked: false,
    };
    if !handoff.is_empty() {
        crate::control::event(
            "agent-started",
            json!({ "pane": key.clone(), "handoff": handoff, "agent": meta.agent.clone() }),
        );
    }
    app.panes.insert(key.clone(), meta);
    if let Some(text) = team_prompt.or(initial_prompt) {
        app.pending_prompts.insert(key.clone(), text);
        schedule_prompt_fallback(&key, tx, proxy, if login { 2500 } else { 8000 });
    }
    persist_panes(app);
    attach_reader(app, reader, &key, tx, proxy);
    // The UI needs the id Omnix chose (Claude `--session-id`) for handoff,
    // copy, and resume; it used to learn only the pane key and PID.
    let session_id = app
        .panes
        .get(&key)
        .map(|meta| meta.session_id.clone())
        .unwrap_or_default();
    Ok(json!({
        "paneKey": key, "pid": pid, "sessionId": session_id,
        "fresh": fresh, "trackedSession": tracked.filter(|_| generated_session.is_none()),
    }))
}

fn open_log_pane(
    app: &mut App,
    name: &str,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) -> Result<Value> {
    let record =
        crate::handoff::find_any(name).ok_or_else(|| anyhow!("no handoff named '{name}'"))?;
    let log = record
        .log
        .clone()
        .map(PathBuf::from)
        .ok_or_else(|| anyhow!("handoff '{name}' has no log yet"))?;
    if !log.is_file() {
        return Err(anyhow!("log is missing: {}", log.display()));
    }
    let key = format!("log:{name}");
    if app.ptys.contains_key(&key) {
        let meta = app.panes.get(&key).cloned().unwrap_or_default();
        return Ok(json!({ "paneKey": key, "existing": true, "title": meta.title }));
    }
    let cwd = if Path::new(&record.worktree).is_dir() {
        PathBuf::from(&record.worktree)
    } else {
        PathBuf::from(&record.repo)
    };
    let log_text = log.to_string_lossy().into_owned();
    let spawned = pty::spawn_program("tail", &["-n", "200", "-F", &log_text], &cwd)?;
    let pid = spawned.pid;
    let reader = spawned.reader;
    app.ptys.insert(key.clone(), spawned.pty);
    app.pane_procs.insert(
        key.clone(),
        PaneProc {
            pid,
            label: format!("log:{name}"),
            cwd: cwd.to_string_lossy().into_owned(),
        },
    );
    let now = crate::control::epoch();
    let meta = PaneMeta {
        label: format!("log:{name}"),
        title: format!("log:{name}"),
        cwd: cwd.to_string_lossy().into_owned(),
        agent: String::new(),
        handoff: name.to_string(),
        parent: String::new(),
        session_id: String::new(),
        status: "done".into(),
        exit_code: None,
        orchestrator: false,
        read_only: true,
        turn_started: false,
        last_output_at: now,
        started_at: now,
        updated_at: now,
        hooked: false,
    };
    app.panes.insert(key.clone(), meta.clone());
    emit(&app.ui, "paneOpen", &meta.json(&key));
    attach_reader(app, reader, &key, tx, proxy);
    persist_panes(app);
    Ok(json!({
        "paneKey": key,
        "pid": pid,
        "title": meta.title,
        "log": log_text,
        "readOnly": true,
    }))
}

fn history_projects(root: &Path, args: &Value) -> Result<Value> {
    let conn = history::open_reader(&history_db(root))?;
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(60) as usize;
    let rows = history::projects(&conn, limit)?;
    let projects: Vec<Value> = rows
        .into_iter()
        .map(|p| {
            let name = std::path::Path::new(&p.path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| p.path.clone());
            json!({
                "path": p.path,
                "name": name,
                "sessions": p.sessions,
                "messages": p.messages,
                "updatedAt": p.updated_at,
                "agents": p.agents.split(',').filter(|a| !a.is_empty()).collect::<Vec<_>>(),
            })
        })
        .collect();
    Ok(json!({ "root": root.to_string_lossy(), "projects": projects }))
}

fn history_sessions(root: &Path, args: &Value) -> Result<Value> {
    let mut conn = history::open_reader(&history_db(root))?;
    let scope = as_str(args, "scope").unwrap_or_else(|| "all".into());
    let project = args
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|cwd| !cwd.is_empty());
    let cwd_prefix = match scope.as_str() {
        "workspace" => Some(root.to_string_lossy().to_string()),
        "project" => Some(
            project
                .map(str::to_owned)
                .unwrap_or_else(|| root.to_string_lossy().into_owned()),
        ),
        "all" => None,
        _ => return Err(anyhow!("unknown history scope")),
    };
    let agent = as_str(args, "agent");
    let query = as_str(args, "query");
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(80)
        .clamp(1, 500) as usize;
    let requested = args
        .get("offset")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .max(0);
    let oldest_first = args.get("sort").and_then(Value::as_str) == Some("asc");
    let snapshot = conn.transaction()?;
    let total = history::count(
        &snapshot,
        agent.as_deref(),
        cwd_prefix.as_deref(),
        query.as_deref(),
    )?;
    // Deletions between page requests can remove the entire last page.
    let offset = if requested > 0 && requested >= total {
        (total - 1).max(0) / limit as i64 * limit as i64
    } else {
        requested
    };
    let rows = history::list(
        &snapshot,
        agent.as_deref(),
        cwd_prefix.as_deref(),
        query.as_deref(),
        limit,
        offset,
        oldest_first,
    )?;
    snapshot.commit()?;
    let mut branches: HashMap<String, Option<String>> = HashMap::new();
    let sessions: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let branch = r.cwd.as_deref().and_then(|cwd| {
                branches
                    .entry(cwd.to_string())
                    .or_insert_with(|| git_branch(cwd))
                    .clone()
            });
            json!({
                "rowId": r.row_id,
                "agent": r.agent,
                "sessionId": r.session_id,
                "title": r.title,
                "cwd": r.cwd,
                "updatedAt": r.updated_at,
                "messageCount": r.message_count,
                "resumeCommand": r.resume_command,
                "logPath": r.file_path,
                "model": r.model,
                "branch": branch,
                "preview": r.preview,
            })
        })
        .collect();
    Ok(json!({
        "scope": scope,
        "root": root.to_string_lossy(),
        "total": total,
        "offset": offset,
        "sessions": sessions,
    }))
}

fn history_search(root: &Path, args: &Value) -> Result<Value> {
    let query = as_str(args, "query").ok_or_else(|| anyhow!("query is required"))?;
    let conn = history::open_reader(&history_db(root))?;
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
    let hits = history::search(
        &conn,
        &query,
        as_str(args, "agent").as_deref(),
        as_bool(args, "conversation"),
        as_bool(args, "newest"),
        limit,
    )?;
    let hits: Vec<Value> = hits
        .into_iter()
        .map(|h| {
            json!({
                "agent": h.agent,
                "sessionId": h.session_id,
                "title": h.title,
                "cwd": h.cwd,
                "updatedAt": h.updated_at,
                "score": h.score,
                "snippet": h.snippet,
                "resumeCommand": h.resume_command,
            })
        })
        .collect();
    Ok(json!({ "hits": hits }))
}

fn usage_analytics(root: &Path, args: &Value) -> Result<Value> {
    let days = args
        .get("days")
        .and_then(Value::as_u64)
        .filter(|d| matches!(d, 1 | 7 | 30 | 90))
        .context("expected 1, 7, 30 or 90 days")?;
    history::usage_analytics(&history::open_reader(&history_db(root))?, days)
}

fn history_index(root: &Path, args: &Value) -> Result<Value> {
    let dir = as_str(args, "dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join(".omnix").join("transcripts"));
    let agent = as_str(args, "agent");
    let db = history_db(root);
    let mut conn = history::open(&db)?;
    let report = history::index_dir(&mut conn, &dir, agent.as_deref(), &root.to_string_lossy())?;
    Ok(json!({
        "files": report.files,
        "messages": report.messages,
        "skippedLines": report.skipped_lines,
        "db": db.to_string_lossy(),
    }))
}

fn history_scan(root: &Path, _args: &Value) -> Result<Value> {
    let probe_on = std::env::var_os("OMNIX_GUI_PROBE").is_some();
    if probe_on {
        eprintln!("scan thread start");
    }
    let start = std::time::Instant::now();
    let result = (|| -> Result<Value> {
        let db = history_db(root);
        if probe_on {
            eprintln!("scan: opening {}", db.display());
        }
        let mut conn = history::open(&db)?;
        if probe_on {
            eprintln!("scan: opened, walking sources");
        }
        let report = sources::scan(&mut conn, root)?;
        if probe_on {
            eprintln!("scan: walked {} files", report.files);
        }
        let counts = history::agent_counts(&conn)?;
        Ok(json!({
            "files": report.files,
            "messages": report.messages,
            "skipped": report.skipped,
            "unchanged": report.unchanged,
            "pruned": report.pruned,
            "db": db.to_string_lossy(),
            "agents": counts
                .iter()
                .map(|c| json!({"agent": c.agent, "sessions": c.sessions, "messages": c.messages}))
                .collect::<Vec<_>>(),
            "roots": sources::roots(root)
                .iter()
                .map(|(agent, path)| json!({"agent": agent, "path": path.to_string_lossy()}))
                .collect::<Vec<_>>(),
        }))
    })();
    println!(
        "scan thread done in {}ms ok={}",
        start.elapsed().as_millis(),
        result.is_ok()
    );
    result
}

fn history_delete(root: &Path, args: &Value) -> Result<Value> {
    let row_id = args
        .get("rowId")
        .and_then(Value::as_i64)
        .context("rowId is required")?;
    let conn = history::open(&history_db(root))?;
    let removed = history::remove_session(&conn, row_id)?;
    Ok(json!({ "removed": removed }))
}

fn history_handoff(root: &Path, args: &Value) -> Result<Value> {
    let agent = as_str(args, "agent").ok_or_else(|| anyhow!("agent is required"))?;
    if crate::agent::launch_cmd(&agent).is_none() {
        return Err(anyhow!("unknown agent '{agent}'"));
    }
    let source_agent = as_str(args, "sourceAgent").unwrap_or_default();
    let session = as_str(args, "sessionId").unwrap_or_default();
    let row_id = args.get("rowId").and_then(Value::as_i64);
    let focused = as_str(args, "context").as_deref() != Some("full");
    let cwd = as_str(args, "cwd")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.to_path_buf());
    let mut model = as_str(args, "model").unwrap_or_default();
    if let Some(root) = crate::team::find_root(&cwd) {
        let team = crate::team::load_at(&root)?;
        if let Some(member) = crate::team::resolve(&team, &agent, &model)? {
            model = member.model.clone();
        }
    }

    let (body, title, messages, source_cwd) = if source_agent.is_empty() || session.is_empty() {
        (
            String::from("_(no source session selected)_"),
            String::new(),
            0,
            None,
        )
    } else {
        let conn = history::open_reader(&history_db(root))?;
        let t = history::transcript(&conn, &source_agent, &session, row_id, focused)?;
        (t.text, t.title, t.messages, t.cwd)
    };

    let dir = cwd.join(".omnix").join("handoffs");
    std::fs::create_dir_all(&dir)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let brief = dir.join(format!(
        "{}-{}-to-{agent}.md",
        std::process::id(),
        send_token()
    ));
    let text = format!(
        "# Handoff to {agent}\n\n- From: {source_agent} {session}\n- Cwd: {}\n- Context: {}\n- Messages: {messages}\n- Created: {stamp}\n\n## Stopping point\n\n{body}",
        cwd.display(),
        if focused { "focused" } else { "full" },
    );
    std::fs::write(&brief, &text)?;
    Ok(json!({
        "agent": agent,
        "cwd": cwd.to_string_lossy(),
        "brief": brief.to_string_lossy(),
        "title": title,
        "messages": messages,
        "sourceCwd": source_cwd,
        "model": model,
        "preview": text.chars().take(1400).collect::<String>(),
        "prompt": text,
    }))
}

fn history_gc(root: &Path, args: &Value) -> Result<Value> {
    let dry = args.get("dryRun").and_then(Value::as_bool).unwrap_or(true);
    crate::gc::run(root, dry)
}

// Only publish control.json once the WebView has installed its event handlers.
// Otherwise a fast CLI can spawn a live PTY whose paneOpen event is lost.
fn start_control(app: &mut App, tx: &Sender<Msg>, proxy: &EventLoopProxy<UserEvent>) {
    let control_tx = tx.clone();
    let control_proxy = std::sync::Mutex::new(proxy.clone());
    match crate::control::start(&crate::control::runtime_dir(), &app.root, move |request| {
        let (reply_tx, reply_rx) = channel::<Value>();
        if control_tx.send(Msg::Control(request, reply_tx)).is_err() {
            return json!({ "ok": false, "error": "window is closing" });
        }
        if let Ok(proxy) = control_proxy.lock() {
            let _ = proxy.send_event(UserEvent::Wake);
        }
        reply_rx
            .recv_timeout(Duration::from_secs(60))
            .unwrap_or_else(|_| json!({ "ok": false, "error": "control timed out" }))
    }) {
        Ok(server) => app.ctrl = Some(server),
        Err(err) => eprintln!("omnix: control socket disabled: {err}"),
    }
}

fn handle(app: &mut App, raw: &str, tx: &Sender<Msg>, proxy: &EventLoopProxy<UserEvent>) {
    let parsed: Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(e) => {
            emit(
                &app.ui,
                "toast",
                &json!({"level": "error", "message": format!("bad request: {e}")}),
            );
            return;
        }
    };
    let id = parsed.get("id").and_then(Value::as_u64).unwrap_or(0);
    let cmd = parsed.get("cmd").and_then(Value::as_str).unwrap_or("");
    let args = parsed.get("args").cloned().unwrap_or_else(|| json!({}));

    let result = match cmd {
        "appInfo" => Ok({
            if app.ctrl.is_none() {
                start_control(app, tx, proxy);
            }
            let saved = crate::agent::load_settings(&app.root);
            let engine_version = browser::version();
            let mut agents = crate::agent::AGENTS
                .iter()
                .map(|a| {
                    json!({
                        "name": a,
                        "bin": crate::agent::launch_cmd(a),
                        "available": crate::agent::available(a),
                        "enabled": saved.get(*a).map(|c| c.enabled).unwrap_or(true),
                    })
                })
                .collect::<Vec<_>>();
            agents.extend(crate::agent::profile_rows(&app.root));
            agents.extend(crate::plugin::agent_rows());
            json!({
                "version": env!("CARGO_PKG_VERSION"),
                "root": app.root.to_string_lossy(),
                "engine": {
                    "lightpanda": engine_version.is_some(),
                    "version": engine_version,
                },
                "platform": std::env::consts::OS,
                "softwareRendering": cfg!(target_os = "linux") && (std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").as_deref() == Ok("1") || std::env::var("LIBGL_ALWAYS_SOFTWARE").as_deref() == Ok("1")),
                "traceUi": std::env::var_os("OMNIX_TRACE_UI").is_some(),
                "agents": agents,
                "pluginCommands": crate::plugin::command_names(),
                "pluginPanels": crate::plugin::panel_list(),
                "devBuilds": crate::dev::builds().len(),
                "setup": crate::setup::payload(&app.root),
            })
        }),
        "setupComplete" => (|| {
            crate::setup::complete(&app.root)?;
            Ok(json!({ "ok": true, "setup": crate::setup::payload(&app.root) }))
        })(),
        "setupReset" => (|| {
            crate::setup::reset(&app.root)?;
            Ok(json!({ "ok": true, "setup": crate::setup::payload(&app.root) }))
        })(),
        "supportOpen" => (|| {
            crate::setup::open_support()?;
            Ok(json!({ "ok": true, "url": crate::setup::SUPPORT_URL }))
        })(),
        "windowMinimize" => {
            app.window.set_minimized(true);
            Ok(json!({ "ok": true }))
        }
        "windowMaximize" => {
            let maximized = !app.window.is_maximized();
            app.window.set_maximized(maximized);
            Ok(json!({ "maximized": maximized }))
        }
        "windowClose" => {
            app.quit = true;
            Ok(json!({ "ok": true }))
        }
        "windowDrag" => (|| {
            app.window
                .drag_window()
                .map_err(|err| anyhow!("drag window: {err}"))?;
            Ok(json!({ "ok": true }))
        })(),
        "windowResize" => (|| {
            let dir = as_str(&args, "dir").unwrap_or_default();
            let dir = match dir.as_str() {
                "n" => ResizeDirection::North,
                "s" => ResizeDirection::South,
                "e" => ResizeDirection::East,
                "w" => ResizeDirection::West,
                "ne" => ResizeDirection::NorthEast,
                "nw" => ResizeDirection::NorthWest,
                "se" => ResizeDirection::SouthEast,
                "sw" => ResizeDirection::SouthWest,
                _ => return Err(anyhow!("unknown resize direction")),
            };
            app.window
                .drag_resize_window(dir)
                .map_err(|err| anyhow!("resize window: {err}"))?;
            Ok(json!({ "ok": true }))
        })(),
        // File explorer. Each read runs off the UI thread: git and the
        // searches are bounded, but a big repo still takes a moment.
        "fsList" | "fsStatus" | "fsSearch" | "fsOpen" | "fsPreview" => {
            let root = as_str(&args, "root").map(PathBuf::from);
            let tx = tx.clone();
            let proxy = proxy.clone();
            let cmd = cmd.to_string();
            std::thread::spawn(move || {
                let result = (|| {
                    let root = root
                        .filter(|r| r.is_absolute() && r.is_dir())
                        .ok_or_else(|| anyhow!("open a project folder first"))?;
                    let path = as_str(&args, "path").unwrap_or_default();
                    match cmd.as_str() {
                        "fsList" => crate::files::list(&root, &path),
                        "fsPreview" => crate::files::preview(&root, &path),
                        "fsStatus" => Ok(crate::files::status(&root)),
                        "fsSearch" => {
                            let query = as_str(&args, "query").unwrap_or_default();
                            if as_str(&args, "mode").as_deref() == Some("contents") {
                                crate::files::search_contents(&root, &query)
                            } else {
                                crate::files::search_names(&root, &query)
                            }
                        }
                        _ => {
                            let target = crate::files::inside(&root, &path)?;
                            crate::setup::open_path(&target)?;
                            Ok(json!({ "path": path }))
                        }
                    }
                })();
                let _ = tx.send(Msg::Reply(id, result));
                let _ = proxy.send_event(UserEvent::Wake);
            });
            return;
        }
        "updateCheck" => {
            let tx = tx.clone();
            let proxy = proxy.clone();
            std::thread::spawn(move || {
                let result = update::check_payload();
                let _ = tx.send(Msg::Reply(id, result));
                let _ = proxy.send_event(UserEvent::Wake);
            });
            return;
        }
        "updateInstall" => {
            let tx = tx.clone();
            let proxy = proxy.clone();
            std::thread::spawn(move || {
                let result = update::install(true);
                let _ = tx.send(Msg::Reply(id, result));
                let _ = proxy.send_event(UserEvent::Wake);
            });
            return;
        }
        "projects" => projects::load(&app.root).map(|list| {
            json!({
                "projects": projects::rows(&list),
                "path": projects::store_path(&app.root).to_string_lossy(),
            })
        }),
        "projectAdd" => (|| {
            let path = as_str(&args, "path").ok_or_else(|| anyhow!("path is required"))?;
            if path.len() > 4096 {
                return Err(anyhow!("project path is too long"));
            }
            let (path, list) = if as_str(&args, "kind").as_deref() == Some("folder") {
                projects::add_folder(&app.root, &path)?
            } else {
                projects::add(&app.root, &path)?
            };
            Ok(json!({ "path": path, "projects": projects::rows(&list) }))
        })(),
        "projectRemove" => (|| {
            let path = as_str(&args, "path").ok_or_else(|| anyhow!("path is required"))?;
            Ok(json!({ "projects": projects::rows(&projects::remove(&app.root, &path)?) }))
        })(),
        "projectAttach" | "projectDetach" => (|| {
            let path = as_str(&args, "path").context("project folder is required")?;
            let checkout = as_str(&args, "checkout").context("checkout is required")?;
            let list =
                projects::set_attachment(&app.root, &path, &checkout, cmd == "projectAttach")?;
            Ok(json!({ "projects": projects::rows(&list) }))
        })(),
        "pickFolder" => (|| {
            // Native folder chooser: GTK portal on Linux, the system dialog on
            // Windows and macOS. The UI never draws its own file browser.
            let start = as_str(&args, "path")
                .map(PathBuf::from)
                .filter(|path| path.is_dir());
            Ok(json!({ "path": native_pick_folder(app, start)? }))
        })(),
        "usageAnalytics" => {
            return enqueue_history(&app.history_reads, &app.ui, id, usage_analytics, args);
        }
        "usage" => {
            let root = app.root.clone();
            let local = as_bool(&args, "local");
            reply_later(id, tx.clone(), proxy.clone(), move || {
                let home = crate::control::home();
                Ok(if local {
                    usage::snapshot_local_for(&root, &home)
                } else {
                    usage::snapshot_live_for(&root, &home)
                })
            });
            return;
        }
        "agentSettings" => {
            let saved = crate::agent::load_settings(&app.root);
            let defaults = crate::agent::load_defaults(&app.root);
            Ok(json!({
                "path": crate::agent::settings_path(&app.root).to_string_lossy(),
                "defaults": { "fullAccess": defaults.full_access },
                "profiles": crate::agent::profile_rows(&app.root),
                "agents": crate::agent::AGENTS
                    .iter()
                    .map(|name| {
                        let cfg = saved.get(*name);
                        json!({
                            "name": name,
                            "bin": crate::agent::launch_cmd(name),
                            "available": crate::agent::available(name),
                            "enabled": cfg.map(|c| c.enabled).unwrap_or(true),
                            "args": cfg.map(|c| c.args.clone()).unwrap_or_default(),
                            "env": cfg.map(|c| c.env.clone()).unwrap_or_default(),
                            "fullAccessFlag": crate::agent::full_access_flag(name),
                        })
                    })
                    .chain(crate::plugin::agent_rows())
                    .collect::<Vec<_>>(),
            }))
        }
        "agentSettingsSave" => (|| {
            let name = as_str(&args, "agent").ok_or_else(|| anyhow!("agent is required"))?;
            if crate::agent::split_agent(&name).is_none() {
                return Err(anyhow!("unknown agent '{name}'"));
            }
            let extra_args = as_str(&args, "args").unwrap_or_default();
            let env = as_str(&args, "env").unwrap_or_default();
            if extra_args.len() > 400 || env.len() > 400 {
                return Err(anyhow!("agent settings are too long"));
            }
            let is_profile = crate::agent::profile_of(&name).is_some();
            let label = as_str(&args, "label").unwrap_or_default();
            let config_dir = as_str(&args, "configDir").unwrap_or_default();
            if label.len() > 80 || config_dir.len() > 500 {
                return Err(anyhow!("profile settings are too long"));
            }
            if label.chars().any(char::is_control) || config_dir.chars().any(char::is_control) {
                return Err(anyhow!("profile settings contain control characters"));
            }
            let mut saved = crate::agent::load_settings(&app.root);
            if args.get("createOnly").and_then(Value::as_bool) == Some(true)
                && saved.contains_key(&name)
            {
                return Err(anyhow!("profile '{name}' already exists"));
            }
            let mut cfg = saved.remove(&name).unwrap_or_default();
            cfg.args = extra_args;
            cfg.env = env;
            if is_profile {
                cfg.label = label.trim().to_string();
                cfg.config_dir = config_dir.trim().to_string();
                if let Some(share) = args.get("shareProjects").and_then(Value::as_bool) {
                    cfg.share_projects = share;
                }
            }
            let custom = is_profile
                || !cfg.args.trim().is_empty()
                || !cfg.env.trim().is_empty()
                || !cfg.label.trim().is_empty()
                || !cfg.config_dir.trim().is_empty()
                || cfg.share_projects
                || !cfg.enabled;
            if custom {
                saved.insert(name.clone(), cfg);
            }
            crate::agent::save_settings(&app.root, &saved)?;
            Ok(json!({ "ok": true }))
        })(),
        "agentProfileDelete" => (|| {
            let name = as_str(&args, "agent").ok_or_else(|| anyhow!("agent is required"))?;
            if crate::agent::profile_of(&name).is_none() {
                return Err(anyhow!("'{name}' is not a profile"));
            }
            let mut saved = crate::agent::load_settings(&app.root);
            saved.remove(&name);
            crate::agent::save_settings(&app.root, &saved)?;
            Ok(json!({ "ok": true }))
        })(),
        "agentEnable" => (|| {
            let name = as_str(&args, "agent").ok_or_else(|| anyhow!("agent is required"))?;
            if crate::agent::split_agent(&name).is_none() {
                return Err(anyhow!("unknown agent '{name}'"));
            }
            let enabled = args
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or_else(|| anyhow!("enabled must be a boolean"))?;
            let mut saved = crate::agent::load_settings(&app.root);
            let mut cfg = saved.remove(&name).unwrap_or_default();
            cfg.enabled = enabled;
            if crate::agent::profile_of(&name).is_none()
                && cfg.args.trim().is_empty()
                && cfg.env.trim().is_empty()
                && enabled
            {
                // enabled is the default; keep the store empty
            } else {
                saved.insert(name.clone(), cfg);
            }
            crate::agent::save_settings(&app.root, &saved)?;
            Ok(json!({ "ok": true, "enabled": enabled }))
        })(),
        "plugins" => Ok(json!({
            "plugins": crate::plugin::list(),
            "agents": crate::plugin::agent_rows(),
            "catalog": std::env::var("OMNIX_PLUGIN_CATALOG").unwrap_or_else(|_| "public GitHub index".into()),
            "path": crate::plugin::plugins_dir().to_string_lossy(),
        })),
        "pluginAction" => {
            let action = as_str(&args, "action").unwrap_or_default();
            let name = as_str(&args, "name").unwrap_or_default();
            let names = args
                .get("names")
                .and_then(Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            if matches!(action.as_str(), "install" | "update" | "search" | "doctor") {
                let tx = tx.clone();
                let proxy = proxy.clone();
                reply_later(id, tx, proxy, move || match action.as_str() {
                    "install" => crate::plugin::install(&name),
                    "update" => crate::plugin::update(&names),
                    "search" => crate::plugin::search(&name),
                    _ => Ok(crate::plugin::doctor()),
                });
                return;
            }
            match action.as_str() {
                "remove" => crate::plugin::remove(&name),
                "enable" => crate::plugin::set_enabled(&name, true),
                "disable" => crate::plugin::set_enabled(&name, false),
                "revoke" => crate::plugin::revoke(&name, &names),
                "grant" => crate::plugin::grant(&name, &names),
                "list" => Ok(json!({ "plugins": crate::plugin::list() })),
                _ => Err(anyhow!("unknown plugin action '{action}'")),
            }
        }
        "pluginRun" => {
            let name = match as_str(&args, "name") {
                Some(name) => name,
                None => {
                    reply(&app.ui, id, Err(anyhow!("plugin name is required")));
                    return;
                }
            };
            let command = as_str(&args, "command").unwrap_or_default();
            let forwarded = args
                .get("args")
                .and_then(Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let tx = tx.clone();
            let proxy = proxy.clone();
            reply_later(id, tx, proxy, move || {
                crate::plugin::invoke(
                    &name,
                    "command",
                    json!({"plugin": name, "command": command, "args": forwarded}),
                )
            });
            return;
        }
        "pluginPanel" => (|| {
            let name = as_str(&args, "name").ok_or_else(|| anyhow!("plugin name is required"))?;
            crate::plugin::panel_info(&name, as_str(&args, "panel").as_deref())
        })(),
        "pluginPanelCall" => {
            let name = match as_str(&args, "name") {
                Some(name) => name,
                None => {
                    reply(&app.ui, id, Err(anyhow!("plugin name is required")));
                    return;
                }
            };
            let method = as_str(&args, "method").unwrap_or_else(|| "panel".into());
            let params = args.get("params").cloned().unwrap_or_else(|| json!({}));
            let tx = tx.clone();
            let proxy = proxy.clone();
            reply_later(id, tx, proxy, move || {
                crate::plugin::invoke(&name, &method, params)
            });
            return;
        }
        "devStatus" => Ok(crate::dev::status()),
        "devTaskInfo" => (|| {
            let name = as_str(&args, "name").ok_or_else(|| anyhow!("task name is required"))?;
            let record = crate::handoff::list_all()
                .into_iter()
                .find(|record| record.name == name)
                .ok_or_else(|| anyhow!("task '{name}' not found"))?;
            let brief = std::fs::read_to_string(&record.brief).unwrap_or_default();
            Ok(json!({ "record": record, "brief": brief }))
        })(),
        "devTaskDelivered" => (|| {
            let name = as_str(&args, "name").ok_or_else(|| anyhow!("task name is required"))?;
            let pane = as_str(&args, "paneKey").ok_or_else(|| anyhow!("paneKey is required"))?;
            let mut record = crate::handoff::list_all()
                .into_iter()
                .find(|record| record.name == name)
                .ok_or_else(|| anyhow!("task '{name}' not found"))?;
            if as_bool(&args, "queued") {
                crate::handoff::mark_unconfirmed(&mut record, &pane)?;
            } else {
                crate::handoff::mark_delivered(&mut record, &pane)?;
            }
            Ok(json!({ "ok": true, "name": name, "paneKey": pane }))
        })(),
        "devTask" => (|| {
            let brief = as_str(&args, "brief").ok_or_else(|| anyhow!("brief is required"))?;
            if brief.len() > 512 * 1024 {
                return Err(anyhow!("brief is too large"));
            }
            let agent = as_str(&args, "agent").unwrap_or_else(|| "codex".into());
            let name = as_str(&args, "name");
            let dir = crate::dev::dev_home().join("briefs");
            std::fs::create_dir_all(&dir)?;
            let path = dir.join(format!("{}.md", crate::control::epoch()));
            std::fs::write(&path, brief)?;
            let (record, receipt) = crate::dev::task(crate::dev::TaskOptions {
                prompt_file: path,
                agent,
                name,
                repo: None,
                run: false,
            })?;
            let brief = std::fs::read_to_string(&record.brief).unwrap_or_default();
            Ok(json!({
                "record": record,
                "path": receipt.to_string_lossy(),
                "brief": brief,
            }))
        })(),
        "devBuild" => {
            let tx = tx.clone();
            let proxy = proxy.clone();
            let workspace = as_str(&args, "workspace").map(PathBuf::from);
            reply_later(id, tx, proxy, move || {
                let build = crate::dev::build(workspace, true)?;
                Ok(serde_json::to_value(build)?)
            });
            return;
        }
        "devTest" => {
            let tx = tx.clone();
            let proxy = proxy.clone();
            let workspace = as_str(&args, "workspace").map(PathBuf::from);
            reply_later(id, tx, proxy, move || crate::dev::test(workspace, true));
            return;
        }
        "devRun" => {
            let build = as_str(&args, "build");
            crate::dev::run(build.as_deref())
        }
        "devInstall" => {
            let build = as_str(&args, "build");
            crate::dev::install(build.as_deref(), false)
        }
        "devRestore" => crate::dev::restore(false),
        "agentDefaultsSave" => (|| {
            let full_access = args
                .get("fullAccess")
                .and_then(Value::as_bool)
                .ok_or_else(|| anyhow!("fullAccess must be a boolean"))?;
            crate::agent::save_defaults(&app.root, &crate::agent::AgentDefaults { full_access })?;
            Ok(json!({ "ok": true, "defaults": { "fullAccess": full_access } }))
        })(),
        "uiTrace" => {
            if std::env::var_os("OMNIX_TRACE_UI").is_some() {
                if let Some(line) = args.get("line").and_then(Value::as_str) {
                    eprintln!("omnix-ui: {line}");
                }
            }
            Ok(json!({ "ok": true }))
        }
        "status" => (|| {
            let mut workspaces = workspace::list(&app.root)?;
            // A Claude id that never got a first message has nothing to resume.
            let home = crate::control::home();
            for ws in &mut workspaces {
                ws.sessions.retain(|s| {
                    crate::agent::base_agent(&s.agent) != "claude"
                        || crate::agent::claude_session_saved(
                            &home,
                            &app.root,
                            &s.agent,
                            &s.session_id,
                        )
                });
            }
            Ok(json!({
                "root": app.root.to_string_lossy(),
                "workspaces": workspaces,
                "conflicts": pane_conflicts(app),
            }))
        })(),
        "historyIndex" => {
            return enqueue_history(&app.history_writes, &app.ui, id, history_index, args);
        }
        "historyScan" => {
            return enqueue_history(&app.history_writes, &app.ui, id, history_scan, args);
        }
        "historyProjects" => {
            return enqueue_history(&app.history_reads, &app.ui, id, history_projects, args);
        }
        "historySessions" => {
            return enqueue_history(&app.history_reads, &app.ui, id, history_sessions, args);
        }
        "historyDeleteSession" => {
            return enqueue_history(&app.history_writes, &app.ui, id, history_delete, args);
        }
        "openPath" => (|| {
            let path = as_str(&args, "path").ok_or_else(|| anyhow!("path is required"))?;
            let mut target = PathBuf::from(&path);
            if as_bool(&args, "folder") {
                if let Some(parent) = target.parent() {
                    target = parent.to_path_buf();
                }
            }
            if !target.exists() {
                return Err(anyhow!("path does not exist: {}", target.display()));
            }
            crate::setup::open_path(&target)?;
            Ok(json!({ "path": target.to_string_lossy() }))
        })(),
        "resumeWorktree" => (|| {
            let cwd = as_str(&args, "cwd").ok_or_else(|| anyhow!("cwd is required"))?;
            let agent = as_str(&args, "agent").unwrap_or_else(|| "agent".into());
            let session = as_str(&args, "sessionId").unwrap_or_default();
            let title = as_str(&args, "title").unwrap_or_else(|| "session".into());
            let key = format!("hist:{agent}:{session}");
            let moved = crate::handoff::worktree_for_pane(
                std::path::Path::new(&cwd),
                &key,
                &format!("{agent} {title}"),
            )?;
            Ok(json!({
                "name": moved.name,
                "worktree": moved.worktree.to_string_lossy(),
                "branch": moved.branch,
            }))
        })(),
        "historySearch" => {
            return enqueue_history(&app.history_reads, &app.ui, id, history_search, args);
        }
        "ptySpawn" => pty_spawn(app, &args, tx, proxy),
        "ptyWrite" => (|| {
            let key = as_str(&args, "paneKey").ok_or_else(|| anyhow!("paneKey is required"))?;
            let data = args.get("data").and_then(Value::as_str).unwrap_or("");
            if app.panes.get(&key).is_some_and(|meta| meta.read_only) {
                bail!("pane '{key}' is read-only");
            }
            let session = app
                .ptys
                .get_mut(&key)
                .ok_or_else(|| anyhow!("unknown pty"))?;
            use std::io::Write;
            session.writer.write_all(data.as_bytes())?;
            session.writer.flush()?;
            Ok(json!({ "ok": true }))
        })(),
        "ptyResize" => (|| {
            let key = as_str(&args, "paneKey").ok_or_else(|| anyhow!("paneKey is required"))?;
            let cols = args
                .get("cols")
                .and_then(Value::as_u64)
                .unwrap_or(80)
                .clamp(1, 500) as u16;
            let rows = args
                .get("rows")
                .and_then(Value::as_u64)
                .unwrap_or(24)
                .clamp(1, 300) as u16;
            let session = app
                .ptys
                .get_mut(&key)
                .ok_or_else(|| anyhow!("unknown pty"))?;
            session.master.resize(portable_pty::PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })?;
            Ok(json!({ "ok": true }))
        })(),
        "ptyKill" => {
            let Some(key) = as_str(&args, "paneKey") else {
                return reply(&app.ui, id, Err(anyhow!("paneKey is required")));
            };
            let session = app.ptys.remove(&key);
            let meta = app.panes.remove(&key);
            clear_pane_delivery_state(app, &key);
            persist_panes(app);
            let (root, tx, proxy) = (app.root.clone(), tx.clone(), proxy.clone());
            app.stopping_ptys.push(std::thread::spawn(move || {
                if let Some(session) = session {
                    stop_pty(session);
                }
                let tracked = meta.and_then(|meta| {
                    if crate::agent::base_agent(&meta.agent) != "claude"
                        || meta.session_id.is_empty()
                        || !crate::agent::claude_session_saved(
                            &crate::control::home(),
                            &root,
                            &meta.agent,
                            &meta.session_id,
                        )
                    {
                        return None;
                    }
                    let cwd = Path::new(&meta.cwd);
                    workspace::track(&root, cwd, &meta.agent, &meta.session_id, cwd, &key).ok()
                });
                let _ = tx.send(Msg::Reply(
                    id,
                    Ok(json!({ "ok": true, "trackedSession": tracked })),
                ));
                let _ = proxy.send_event(UserEvent::Wake);
            }));
            return;
        }
        "paneState" => (|| {
            let key = as_str(&args, "paneKey").ok_or_else(|| anyhow!("paneKey is required"))?;
            if app.waiting_handoffs.contains_key(&key) {
                bail!("pane '{key}' is still queued");
            }
            // The user typed past a quota wall: forget it, so the old text in
            // the tail cannot re-mark the pane and a new wall is seen again.
            let leaving_quota = app.panes.get(&key).is_some_and(|m| m.status == "quota")
                && as_str(&args, "status").is_some_and(|s| s != "quota");
            if leaving_quota {
                app.pane_quota_reported.remove(&key);
                app.pane_tails.remove(&key);
            }
            let (old, new) = {
                let meta = app.panes.get_mut(&key).context("unknown pane")?;
                let old = meta.status.clone();
                if let Some(value) = as_str(&args, "status") {
                    if value == "working" && !old.is_empty() && old != "working" {
                        meta.turn_started = true;
                    }
                    meta.status = value;
                }
                if let Some(value) = as_str(&args, "title") {
                    meta.title = value.chars().filter(|c| !c.is_control()).take(80).collect();
                }
                if let Some(value) = args.get("orchestrator").and_then(Value::as_bool) {
                    meta.orchestrator = value;
                }
                meta.updated_at = crate::control::epoch();
                (old, meta.status.clone())
            };
            if let Some(meta) = app.panes.get(&key) {
                if !meta.read_only {
                    log_state(app, &key, meta, &old, &new);
                }
            }
            let exit = app.panes.get(&key).and_then(|meta| meta.exit_code);
            persist_panes(app);
            Ok(
                json!({ "ok": true, "paneKey": key, "state": crate::control::machine_state(&new, exit) }),
            )
        })(),
        "paneMoveWorktree" => (|| {
            let key = as_str(&args, "paneKey").ok_or_else(|| anyhow!("paneKey is required"))?;
            let meta = app
                .panes
                .get(&key)
                .cloned()
                .ok_or_else(|| anyhow!("unknown pane '{key}'"))?;
            if meta.agent.trim().is_empty() {
                return Err(anyhow!("only agent panes can move to a worktree"));
            }
            if !app.ptys.contains_key(&key) {
                return Err(anyhow!("pane '{key}' is not running"));
            }
            let cwd = PathBuf::from(&meta.cwd);
            let repo = crate::handoff::main_repo(&cwd)?;
            let moved = crate::handoff::worktree_for_pane(&repo, &key, &meta.label)?;
            Ok(json!({
                "paneKey": key,
                "repo": repo.to_string_lossy(),
                "name": moved.name,
                "branch": moved.branch,
                "worktree": moved.worktree.to_string_lossy(),
                "agent": meta.agent,
                "sessionId": meta.session_id,
                "label": meta.label,
                "title": meta.title,
                "handoff": meta.handoff,
                "parent": meta.parent,
                "orchestrator": meta.orchestrator,
            }))
        })(),
        "agentSend" => (|| {
            let reply = control_request(
                app,
                &json!({
                    "cmd": "send",
                    "target": as_str(&args, "target").unwrap_or_default(),
                    "text": as_str(&args, "text").unwrap_or_default(),
                    "force": as_bool(&args, "force"),
                }),
                tx,
                proxy,
            );
            if reply.get("ok").and_then(Value::as_bool) == Some(false) {
                let message = reply
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("send failed");
                return Err(anyhow!("{message}"));
            }
            Ok(reply)
        })(),
        "handoffList" => Ok(json!({ "handoffs": crate::handoff::ui_list() })),
        "openExternal" => (|| {
            let url = as_str(&args, "url").ok_or_else(|| anyhow!("url is required"))?;
            crate::setup::open_url(&url)?;
            Ok(json!({ "url": url }))
        })(),
        "forgetSavedSession" => (|| {
            let agent = as_str(&args, "agent").context("missing agent")?;
            let id = as_str(&args, "sessionId").context("missing session")?;
            let cwd = args["cwd"]
                .as_str()
                .filter(|c| !c.is_empty())
                .context("missing cwd")?;
            workspace::forget(&app.root, &agent, &id, cwd)?;
            Ok(json!({ "ok": true }))
        })(),
        "workspaceWake" => (|| {
            let path = as_str(&args, "path").ok_or_else(|| anyhow!("path is required"))?;
            let ws = workspace::wake(&app.root, Path::new(&path), false)?;
            Ok(json!({ "path": ws.path, "sleeping": ws.sleeping }))
        })(),
        // Orca asks before closing a terminal only when something runs in it:
        // the pane's shell has a child process (a command, a server, an agent).
        "paneBusy" => {
            let key = as_str(&args, "paneKey").unwrap_or_default();
            let pid = app.pane_procs.get(&key).map(|pane| pane.pid);
            reply_later(id, tx.clone(), proxy.clone(), move || {
                Ok(json!({ "busy": pid.is_some_and(|pid| procs::snapshot().sum_tree(pid).1 > 1) }))
            });
            return;
        }
        "keepAwake" => (|| {
            if let Some(text) = as_str(&args, "mode") {
                let mode = crate::keep_awake::Mode::parse(&text)
                    .ok_or_else(|| anyhow!("mode must be on, agent, or off"))?;
                let working = agent_working(app);
                app.keep_awake.set_mode(mode, working);
            }
            Ok(app.keep_awake.status())
        })(),
        "playNotificationSound" => {
            let preset = as_str(&args, "sound").unwrap_or_default();
            let tx = tx.clone();
            let proxy = proxy.clone();
            std::thread::spawn(move || {
                let result =
                    crate::notification_sound::play(&preset).map(|()| json!({ "ok": true }));
                let _ = tx.send(Msg::Reply(id, result));
                let _ = proxy.send_event(UserEvent::Wake);
            });
            return;
        }
        "notifyDesktop" => {
            let title = as_str(&args, "title").unwrap_or_default();
            let body = as_str(&args, "body").unwrap_or_default();
            let key = as_str(&args, "paneKey").unwrap_or_default();
            let clip = |text: &str, max: usize| text.chars().take(max).collect::<String>();
            if !title.trim().is_empty() {
                app.notifier
                    .show(&clip(&title, 120), &clip(&body, 180), &key);
            }
            Ok(json!({ "ok": true }))
        }
        "handoffClose" => (|| {
            let name = as_str(&args, "name").ok_or_else(|| anyhow!("name is required"))?;
            let force = as_bool(&args, "force");
            let found = crate::handoff::close_precheck(None, &name, force)?;
            // Its pane runs inside the worktree that is about to go away.
            let team_key = format!("team:{}", found.name);
            let key = if found.pane_key.as_deref() == Some(team_key.as_str()) {
                team_key
            } else {
                format!("ho:{}", found.name)
            };
            if app.ptys.contains_key(&key) || app.panes.contains_key(&key) {
                close_pane_key(app, &key);
            }
            let record = crate::handoff::close_found(found, force)?;
            Ok(json!({ "name": record.name, "worktree": record.worktree }))
        })(),
        "gc" => return enqueue_history(&app.history_writes, &app.ui, id, history_gc, args),
        "memory" => {
            let details = as_bool(&args, "details");
            let pane_procs: Vec<_> = app
                .pane_procs
                .iter()
                .map(|(key, pane)| {
                    (
                        pane.pid,
                        details.then(|| (key.clone(), pane.label.clone(), pane.cwd.clone())),
                    )
                })
                .collect();
            let conflicts = pane_conflicts(app);
            reply_later(id, tx.clone(), proxy.clone(), move || {
                let table = procs::snapshot();
                let pid = std::process::id();
                let (app_rss, app_count) = table.sum_tree(pid);
                let mut rows = Vec::new();
                let mut ai_rss = 0u64;
                let mut ai_count = 0usize;
                for (pane_pid, detail) in pane_procs {
                    let (rss, count) = table.sum_tree(pane_pid);
                    if count == 0 {
                        continue;
                    }
                    ai_rss = ai_rss.saturating_add(rss);
                    ai_count += count;
                    if let Some((key, label, cwd)) = detail {
                        rows.push((
                            rss,
                            json!({
                                "key": key,
                                "label": label,
                                "cwd": cwd,
                                "pid": pane_pid,
                                "rss": rss,
                                "processes": count,
                                "top": table.top_names(pane_pid, 3),
                            }),
                        ));
                    }
                }
                let panes = details.then(|| {
                    rows.sort_by_key(|row| std::cmp::Reverse(row.0));
                    rows.into_iter().map(|(_, row)| row).collect::<Vec<_>>()
                });
                let limit = std::env::var("OMNIX_AI_RAM_MB")
                    .ok()
                    .and_then(|value| value.parse::<u64>().ok())
                    .filter(|mb| *mb > 0)
                    .map(|mb| mb.saturating_mul(1024 * 1024))
                    .or_else(usage::default_budget);
                Ok(json!({
                    "available": !table.is_empty(),
                    "pid": pid,
                    "app": { "rss": app_rss, "processes": app_count },
                    "ai": { "rss": ai_rss, "processes": ai_count },
                    "other": {
                        "rss": app_rss.saturating_sub(ai_rss),
                        "processes": app_count.saturating_sub(ai_count),
                    },
                    "budget": {
                        "limitBytes": limit,
                        "over": limit.map(|limit| ai_rss > limit).unwrap_or(false),
                    },
                    "panes": panes,
                    "headless": crate::handoff::headless_rows(),
                    "conflicts": conflicts,
                    "ram": usage::ram(),
                }))
            });
            return;
        }
        "browserOpen" => (|| {
            let url = as_str(&args, "url").ok_or_else(|| anyhow!("url is required"))?;
            if browser::check_url(&url).is_err() {
                return Ok(
                    json!({"ok": false, "code": "blocked_scheme", "message": "only http and https"}),
                );
            }
            let (x, y, w, h) = read_rect(&args);
            match app.content.as_mut() {
                Some(view) => view.load_url(&url)?,
                None => {
                    let data_dir = browser::native_data_dir();
                    let _ = std::fs::create_dir_all(&data_dir);
                    let context = app
                        .browser_ctx
                        .get_or_insert_with(|| wry::WebContext::new(Some(data_dir)));
                    let tx = tx.clone();
                    let proxy = proxy.clone();
                    let changed = move || {
                        let _ = tx.send(Msg::BrowserChanged);
                        let _ = proxy.send_event(UserEvent::Wake);
                    };
                    // This is untrusted content: no UI protocol or IPC handler.
                    let builder = WebViewBuilder::new_with_web_context(context)
                        .with_bounds(rect(x, y, w, h))
                        .with_visible(false)
                        .with_focused(false)
                        .with_url(&url)
                        .with_devtools(false)
                        .with_navigation_handler(|target| browser::check_url(&target).is_ok())
                        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny);
                    #[cfg(target_os = "linux")]
                    let view = {
                        use webkit2gtk::WebViewExt;
                        use wry::{WebViewBuilderExtUnix, WebViewExtUnix};
                        let loaded = changed.clone();
                        let view = builder
                            .with_on_page_load_handler(move |_, _| loaded())
                            .build_gtk(&app.browser_slot)?;
                        view.webview().connect_uri_notify(move |_| changed());
                        view
                    };
                    #[cfg(not(target_os = "linux"))]
                    let view = builder
                        .with_on_page_load_handler(move |_, _| changed())
                        .build_as_child(&app.window)?;
                    app.content = Some(view);
                }
            }
            app.browser_state = None;
            place_browser(app, &args)?;
            Ok(json!({ "url": url }))
        })(),
        "browserBounds" => place_browser(app, &args).map(|_| json!({ "ok": true })),
        "browserNavigate" => (|| {
            let view = app.content.as_ref().context("browser is closed")?;
            match args.get("action").and_then(Value::as_str) {
                Some("back") => view.go_back()?,
                Some("forward") => view.go_forward()?,
                Some("reload") => view.reload()?,
                _ => bail!("expected back, forward or reload"),
            }
            Ok(json!({ "ok": true }))
        })(),
        "browserClose" => {
            #[cfg(target_os = "linux")]
            gtk::prelude::WidgetExt::hide(&app.browser_slot);
            app.content = None;
            if app.content_visible {
                let _ = app.ui.focus();
            }
            app.content_visible = false;
            app.browser_state = None;
            Ok(json!({ "ok": true }))
        }
        "browserStop" => {
            reply_later(id, tx.clone(), proxy.clone(), || browser::stop(None, false));
            return;
        }
        "browserFetch" => {
            let Some(url) = as_str(&args, "url") else {
                return reply(&app.ui, id, Err(anyhow!("url is required")));
            };
            let dump = as_str(&args, "dump").unwrap_or_else(|| "markdown".into());
            reply_later(id, tx.clone(), proxy.clone(), move || {
                Ok(json!({ "text": browser::fetch_text(&url, &dump)? }))
            });
            return;
        }
        "handoffAgent" => {
            return enqueue_history(&app.history_reads, &app.ui, id, history_handoff, args);
        }
        "fallbackShow" => {
            let agent = as_str(&args, "agent").unwrap_or_default();
            Ok(json!({
                "configured": crate::fallback::get(&app.root, &agent),
                "candidates": crate::fallback::candidates(&app.root, &agent),
            }))
        }
        "fallbackSet" => (|| {
            let agent = as_str(&args, "agent").ok_or_else(|| anyhow!("agent is required"))?;
            let target = as_str(&args, "target").unwrap_or_default();
            let command = as_str(&args, "command");
            if target.is_empty() && command.is_none() {
                return Err(anyhow!("pick a fallback agent or type a command"));
            }
            let entry = crate::fallback::Fallback {
                agent: target,
                command,
                auto: args.get("auto").and_then(Value::as_bool).unwrap_or(false),
                enabled: true,
            };
            crate::fallback::set(&app.root, &agent, entry.clone())?;
            Ok(json!({ "ok": true, "fallback": entry }))
        })(),
        "fallbackRemove" => (|| {
            let agent = as_str(&args, "agent").ok_or_else(|| anyhow!("agent is required"))?;
            crate::fallback::remove(&app.root, &agent)?;
            Ok(json!({ "ok": true }))
        })(),
        "teamGet" => (|| {
            let project = as_str(&args, "project").ok_or_else(|| anyhow!("project is required"))?;
            let root = crate::team::find_root(Path::new(&project))
                .unwrap_or_else(|| PathBuf::from(&project));
            let team = crate::team::load_at(&root)?;
            Ok(json!({
                "project": root.to_string_lossy(),
                "team": team,
            }))
        })(),
        "teamSave" => (|| {
            let project = as_str(&args, "project").ok_or_else(|| anyhow!("project is required"))?;
            let root = crate::team::find_root(Path::new(&project))
                .unwrap_or_else(|| PathBuf::from(&project));
            let raw = args
                .get("team")
                .cloned()
                .ok_or_else(|| anyhow!("team is required"))?;
            let team: crate::team::Team = serde_json::from_value(raw)?;
            let saved = crate::team::save_at(&root, team)?;
            Ok(json!({
                "project": root.to_string_lossy(),
                "team": saved,
            }))
        })(),
        "teamStart" => {
            let root = app.root.clone();
            let control_ready = app.ctrl.is_some();
            // Worktree creation can take seconds; keep rendering existing PTYs.
            reply_later(id, tx.clone(), proxy.clone(), move || {
                if !control_ready {
                    bail!("Omnix control is unavailable; the orchestrator cannot contact workers");
                }
                let project = as_str(&args, "project").context("project is required")?;
                let project =
                    crate::team::find_root(Path::new(&project)).context("project not found")?;
                let team = crate::team::load_at(&project)?;
                if args.get("team").is_some_and(|saved| saved != &json!(team)) {
                    bail!("team changed before launch; reopen the team to review it");
                }
                for member in &team.members {
                    if !crate::agent::config_for(&root, &member.agent).enabled {
                        bail!("agent '{}' is disabled in Settings / Agents", member.agent);
                    }
                    if !crate::agent::available(&member.agent) {
                        bail!("agent '{}' was not found on PATH", member.agent);
                    }
                }
                let task = as_str(&args, "task").unwrap_or_default();
                crate::team::start(&root, project, &team, &task)
            });
            return;
        }
        "openLog" => (|| {
            let name = as_str(&args, "name").ok_or_else(|| anyhow!("name is required"))?;
            open_log_pane(app, &name, tx, proxy)
        })(),
        "selftest" => {
            if std::env::var_os("OMNIX_SELFTEST").is_none() {
                return reply(&app.ui, id, Err(anyhow!("selftest is disabled")));
            }
            let step = as_str(&args, "step").unwrap_or_else(|| "?".into());
            let ok = as_bool(&args, "ok");
            let detail = args.get("detail").cloned().unwrap_or(Value::Null);
            println!(
                "selftest {step}: {} {}",
                if ok { "ok" } else { "FAIL" },
                detail_text(&detail)
            );
            if step == "done" {
                let _ = tx.send(Msg::Finish(ok));
                let _ = proxy.send_event(UserEvent::Wake);
            }
            Ok(json!({ "ok": true }))
        }
        "" => Err(anyhow!("missing cmd")),
        other => Err(anyhow!("unknown cmd '{other}'")),
    };

    reply(&app.ui, id, result);
}

/// End-to-end UI check: clicks a real session card, opens a browser tab, then
/// reports what the DOM actually did. Only runs with `OMNIX_GUI_PROBE=deep`.
const DEEP_JS: &str = r#"(function(){
  var out = {steps: [], ok: false};
  function say(name, pass, info) { out.steps.push({name: name, pass: !!pass, info: info == null ? null : String(info).slice(0, 120)}); }
  function waitFor(test, limit) {
    return new Promise(function (resolve) {
      var started = Date.now();
      (function poll() {
        var value = null;
        try { value = test(); } catch (err) { value = null; }
        if (value) return resolve(value);
        if (Date.now() - started > limit) return resolve(null);
        setTimeout(poll, 150);
      })();
    });
  }
  var cards = function () { return document.querySelectorAll('#history-list .hist-sessions > .sess'); };
  (async function () {
    var list = await waitFor(function () { return cards().length > 0 ? cards() : null; }, 30000);
    say('history list', !!list, list ? list.length + ' cards' : 'no cards');
    if (!list) { out.ok = false; window.__omnixDeep = out; return; }

    // The WebGL renderer paints to a canvas, so xterm rows hold no text.
    // Count PTY bytes at the bridge instead; that works for every renderer.
    var ptyChunks = 0;
    var bridge = window.__omnix;
    var originalEmit = bridge.emit;
    bridge.emit = function (event, payload) {
      if (event === 'ptyData') ptyChunks++;
      return originalEmit.apply(this, arguments);
    };

    var before = document.querySelectorAll('#tabstrip-tabs > *').length;
    // The whole card resumes the session; its only button opens the menu.
    list[0].click();
    var termPane = await waitFor(function () {
      return document.querySelectorAll('#tabstrip-tabs > *').length > before &&
        document.querySelector('.pane-term') ? document.querySelector('.pane-term') : null;
    }, 15000);
    say('resume opens terminal tab', !!termPane,
      document.querySelectorAll('#tabstrip-tabs > *').length + ' tabs');

    var xterm = await waitFor(function () { return document.querySelector('.pane-term .term-host .xterm') ? 1 : null; }, 8000);
    say('xterm mounted', !!xterm, xterm ? 'xterm' : 'no xterm');
    var rows = await waitFor(function () { return ptyChunks > 0 ? ptyChunks : null; }, 10000);
    say('pty output arrives', !!rows, ptyChunks + ' chunks');

    var tabsBefore = document.querySelectorAll('#tabstrip-tabs > *').length;
    var add = document.getElementById('tab-new');
    if (add) add.click();
    var menu = await waitFor(function () { return document.getElementById('tab-new-browser') ? 1 : null; }, 3000);
    if (menu) document.getElementById('tab-new-browser').click();
    var browserPane = await waitFor(function () { return document.querySelector('.pane-browser') ? 1 : null; }, 8000);
    say('browser tab opens', !!browserPane, document.querySelectorAll('#tabstrip-tabs > *').length + ' tabs');

    var urlBar = document.getElementById('browser-url');
    say('browser controls present', !!urlBar, urlBar ? urlBar.placeholder : 'missing');

    // Handoff is a modal now, reached from the + menu (or a card's menu).
    if (add) add.click();
    var items = document.querySelectorAll('#tab-new-menu .menu-item');
    var handoffItem = null;
    for (var i = 0; i < items.length; i++) {
      if (/hand off/i.test(items[i].textContent)) handoffItem = items[i];
    }
    if (handoffItem) handoffItem.click();
    var modal = await waitFor(function () {
      var node = document.getElementById('handoff-modal');
      return node && !node.hidden ? node : null;
    }, 4000);
    say('handoff dialog opens', !!modal, modal ? 'open' : handoffItem ? 'hidden' : 'no menu item');
    var closeHandoff = document.getElementById('handoff-close');
    if (modal && closeHandoff) closeHandoff.click();

    var palette = document.getElementById('palette');
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'k', ctrlKey: true, bubbles: true}));
    var paletteOpen = await waitFor(function () { return palette && !palette.hidden ? 1 : null; }, 3000);
    say('palette opens', !!paletteOpen, paletteOpen ? 'open' : 'closed');
    if (paletteOpen) document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));

    var fail = 0;
    for (var j = 0; j < out.steps.length; j++) if (!out.steps[j].pass) fail++;
    out.ok = fail === 0;
    out.failed = fail;
    window.__omnixDeep = out;
  })();
})()"#;

/// Debug aid: proves the embedded UI loaded, its JS parsed, and that the
/// indexed-history panels actually filled in.
fn probe(ui: &WebView, url: &str) {
    if std::env::var_os("OMNIX_GUI_PROBE").is_none() {
        return;
    }
    let js = "(function(){try{var d=document.documentElement,q=function(s){return document.querySelectorAll(s).length};\
        var h=document.getElementById('history-list');return JSON.stringify({title:document.title,\
        nodes:q('*'),bridge:typeof window.__omnix,\
        overflowX:d.scrollWidth>d.clientWidth,overflowY:d.scrollHeight>d.clientHeight,\
        vw:d.clientWidth,vh:d.clientHeight,\
        accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),\
        rail:(document.getElementById('rail')||{}).offsetWidth||0,\
        side:(document.getElementById('sidebar')||{}).offsetWidth||0,\
        right:(document.getElementById('agents-panel')||{}).offsetWidth||0,\
        tabstrip:(document.getElementById('tabstrip')||{}).offsetHeight||0,\
        tabs:q('#tabstrip-tabs > *'),groups:q('#history-list > .hist-group'),cards:q('#history-list .sess'),\
        projects:q('#workspace-list > *'),agents:q('#history-agents > *'),\
        historyCount:((document.getElementById('history-count')||{}).textContent||'').trim(),\
        historyMeta:((document.getElementById('history-meta')||{}).textContent||'').trim(),\
        historyState:h?(h.className||''):'missing',\
        deep:window.__omnixDeep?JSON.stringify(window.__omnixDeep):'pending',\
        firstCard:((document.querySelector('#history-list .sess')||{}).textContent||'').trim().slice(0,90),\
        visible:Array.from(document.querySelectorAll('button')).filter(function(b){return b.offsetParent}).length});}catch(e){return JSON.stringify({error:String(e)})}})()";
    let url = url.to_string();
    let _ = ui.evaluate_script_with_callback(js, move |result| {
        println!("probe {url}: {result}");
    });
}

/// The first paint is empty on purpose: sample again once the scan lands.
fn resample(tx: &Sender<Msg>, proxy: &EventLoopProxy<UserEvent>) {
    if std::env::var_os("OMNIX_GUI_PROBE").is_none() || SAMPLED.swap(true, Ordering::Relaxed) {
        return;
    }
    let deep = std::env::var("OMNIX_GUI_PROBE")
        .map(|v| v == "deep")
        .unwrap_or(false);
    let (tx, proxy) = (tx.clone(), proxy.clone());
    let _ = std::thread::spawn(move || {
        for (index, wait) in [5u64, 20, 40].into_iter().enumerate() {
            std::thread::sleep(std::time::Duration::from_secs(wait));
            if index == 0 && deep {
                let _ = tx.send(Msg::DeepCheck);
            }
            let _ = tx.send(Msg::Probe("omnix://localhost/".into()));
            let _ = proxy.send_event(UserEvent::Wake);
        }
    });
}

static SAMPLED: AtomicBool = AtomicBool::new(false);

fn start_selftest(ui: &WebView, root: &std::path::Path) {
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(240));
        eprintln!("selftest: TIMEOUT");
        std::process::exit(1);
    });
    crate::selftest::seed(root);
    let _ = ui.evaluate_script(crate::selftest::JS);
}

fn detail_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn read_rect(args: &Value) -> (f64, f64, f64, f64) {
    let rect = args.get("rect").cloned().unwrap_or_else(|| json!({}));
    let get = |key: &str| rect.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    (get("x"), get("y"), get("width"), get("height"))
}

fn stop_pty(mut session: pty::Pty) -> i64 {
    if let Ok(Some(status)) = session.child.try_wait() {
        return i64::from(status.exit_code());
    }
    let _ = session.child.kill();
    session
        .child
        .wait()
        .map_or(1, |status| i64::from(status.exit_code()))
}

fn finish_pty(app: &mut App, key: &str, reader_id: u64, code: i64) {
    if app.pty_readers.get(key) != Some(&reader_id) {
        return;
    }
    clear_pane_delivery_state(app, key);
    if let Some(meta) = app.panes.get_mut(key) {
        meta.status = if code == 0 { "done" } else { "failed" }.into();
        meta.exit_code = Some(code);
        meta.updated_at = crate::control::epoch();
        if !meta.read_only && !meta.handoff.is_empty() {
            crate::handoff::mark_exited(&meta.handoff, code);
        }
        if !meta.read_only && !meta.agent.is_empty() {
            crate::control::event(
                "agent-exited",
                json!({ "pane": key, "handoff": meta.handoff, "agent": meta.agent,
                        "title": meta.title, "code": code, "live": false }),
            );
        }
    }
    persist_panes(app);
    emit(&app.ui, "ptyExit", &json!({ "paneKey": key, "code": code }));
}

fn shutdown(app: &mut App) {
    for (key, record) in app.waiting_handoffs.drain() {
        if let Err(err) = crate::handoff::mark_cancelled(&record) {
            eprintln!("omnix: cancel {key}: {err:#}");
        }
    }
    std::thread::scope(|scope| {
        for (_, session) in app.ptys.drain() {
            scope.spawn(move || stop_pty(session));
        }
        for stopped in app.stopping_ptys.drain(..) {
            let _ = stopped.join();
        }
    });
    app.panes.clear();
    persist_panes(app);
    app.content = None;
    app.browser_ctx = None;
    let _ = crate::preview::stop_all(&app.root, false);
}

fn control_reply(result: Result<Value>) -> Value {
    match result {
        Ok(mut value) => {
            if let Value::Object(map) = &mut value {
                map.entry("ok".to_string()).or_insert(json!(true));
            }
            value
        }
        Err(err) => json!({ "ok": false, "error": format!("{err:#}") }),
    }
}

/// `omnix agent read`: what another agent's terminal shows right now, so an
/// orchestrator can look at a worker's result (Orca's `terminal read`). The
/// rendered xterm screen is the truth; the raw PTY tail without colour codes
/// is the fallback, and a pane-less handoff answers with its log and report.
fn control_read(app: &App, req: &Value, reply_tx: Sender<Value>) {
    let target = req
        .get("target")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let lines = req
        .get("lines")
        .and_then(Value::as_u64)
        .unwrap_or(80)
        .clamp(1, 2000) as usize;
    if target.is_empty() {
        let _ = reply_tx.send(json!({ "ok": false, "error": "name or pane is required" }));
        return;
    }
    let Some(key) = find_pane_key(app, target) else {
        let _ = reply_tx.send(control_reply(crate::handoff::read_output(target, lines)));
        return;
    };
    let meta = app.panes.get(&key).cloned().unwrap_or_default();
    let raw = app.pane_tails.get(&key).cloned().unwrap_or_default();
    let fallback = crate::handoff::last_lines(&crate::usage::strip_ansi(&raw), lines);
    let base = json!({
        "ok": true,
        "paneKey": key,
        "name": if meta.handoff.is_empty() { meta.title.clone() } else { meta.handoff.clone() },
        "agent": meta.agent,
        "state": crate::control::machine_state(&meta.status, None),
        "live": app.ptys.contains_key(&key),
    });
    let js = format!(
        "(function(){{try{{return window.__omnixReadPane?window.__omnixReadPane({},{}):null}}catch(e){{return null}}}})()",
        serde_json::to_string(&key).unwrap_or_default(),
        lines
    );
    let reply = reply_tx.clone();
    let answer_base = base.clone();
    let sent = app.ui.evaluate_script_with_callback(&js, move |result| {
        let mut answer = answer_base.clone();
        let mut value = serde_json::from_str::<Value>(&result).unwrap_or(Value::Null);
        if let Value::String(inner) = &value {
            value = serde_json::from_str::<Value>(inner).unwrap_or(Value::Null);
        }
        let screen = value
            .get("text")
            .and_then(Value::as_str)
            .map(str::to_string);
        if let Value::Object(map) = &mut answer {
            match screen {
                Some(text) => {
                    map.insert("source".into(), json!("screen"));
                    map.insert("text".into(), json!(text));
                }
                None => {
                    map.insert("source".into(), json!("tail"));
                    map.insert("text".into(), json!(fallback.clone()));
                }
            }
        }
        let _ = reply.send(answer);
    });
    if sent.is_err() {
        let mut answer = base;
        if let Value::Object(map) = &mut answer {
            map.insert("source".into(), json!("tail"));
            let raw = app.pane_tails.get(&key).cloned().unwrap_or_default();
            map.insert(
                "text".into(),
                json!(crate::handoff::last_lines(
                    &crate::usage::strip_ansi(&raw),
                    lines
                )),
            );
        }
        let _ = reply_tx.send(answer);
    }
}

fn control_request(
    app: &mut App,
    req: &Value,
    tx: &Sender<Msg>,
    proxy: &EventLoopProxy<UserEvent>,
) -> Value {
    let cmd = req.get("cmd").and_then(Value::as_str).unwrap_or("");
    let result: Result<Value> = (|| match cmd {
        "ping" => Ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "root": app.root.to_string_lossy(),
            "pid": std::process::id(),
            "panes": app.panes.len(),
        })),
        "panes" | "state" => Ok(json!({
            "panes": app.panes.iter().map(|(key, meta)| meta.json(key)).collect::<Vec<_>>(),
            "headless": crate::handoff::headless_rows(),
            "memory": ai_memory(app),
        })),
        "handoffList" => Ok(json!({ "handoffs": crate::handoff::ui_list() })),
        "openLog" => {
            let name = req.get("name").and_then(Value::as_str).unwrap_or("");
            if name.is_empty() {
                return Err(anyhow!("name is required"));
            }
            open_log_pane(app, name, tx, proxy)
        }
        "showFile" => {
            let key = req
                .get("paneKey")
                .and_then(Value::as_str)
                .context("paneKey is required")?;
            let pane = app
                .panes
                .get(key)
                .filter(|m| !m.agent.is_empty() && !m.read_only && app.ptys.contains_key(key))
                .context("agent pane is no longer running")?;
            let root = Path::new(&pane.cwd).canonicalize()?;
            let target = Path::new(
                req.get("path")
                    .and_then(Value::as_str)
                    .context("path is required")?,
            )
            .canonicalize()?;
            let relative = target
                .strip_prefix(&root)
                .context("file must be inside this agent's workspace")?;
            if !target.is_file() {
                bail!("preview requires a regular file");
            }
            let path = relative.to_str().context("file path must be valid UTF-8")?;
            #[cfg(windows)]
            let path = path.replace('\\', "/");
            emit(&app.ui, "showFile", &json!({ "paneKey":key, "path":path }));
            Ok(json!({ "ok": true }))
        }
        "openUrl" => {
            let url = req.get("url").and_then(Value::as_str).unwrap_or("");
            browser::check_url(url)?;
            emit(&app.ui, "browserNav", &json!({ "url": url, "open": true }));
            Ok(json!({ "url": url }))
        }
        "send" => {
            let target = req.get("target").and_then(Value::as_str).unwrap_or("");
            let text = req.get("text").and_then(Value::as_str).unwrap_or("");
            let force = req.get("force").and_then(Value::as_bool).unwrap_or(false);
            if text.is_empty() || text.len() > 1024 * 1024 {
                return Err(anyhow!("message is empty or too large"));
            }
            if !force {
                if let Some(pattern) = crate::control::held(text) {
                    return Err(anyhow!(
                        "message contains a held command ('{pattern}'); pass --force"
                    ));
                }
            }
            let key = find_pane_key(app, target)
                .ok_or_else(|| anyhow!("not-accepted: no Omnix pane matches '{target}'"))?;
            let (state, agent, read_only) = app
                .panes
                .get(&key)
                .map(|meta| (meta.status.clone(), meta.agent.clone(), meta.read_only))
                .unwrap_or_default();
            if read_only {
                return Err(anyhow!("not-accepted: '{key}' is a read-only log pane"));
            }
            if agent.trim().is_empty() {
                return Err(anyhow!(
                    "not-accepted: '{key}' is a shell or plain command, not an agent TUI"
                ));
            }
            if app.waiting_handoffs.contains_key(&key) {
                bail!("not-accepted: pane '{key}' is still queued");
            }
            if !app.ptys.contains_key(&key) {
                return Err(anyhow!("not-accepted: pane '{key}' has no live process"));
            }
            if state == "approval" && !force {
                return Err(anyhow!(
                    "pane is waiting for approval; answer it in the app or pass --force"
                ));
            }
            let token = send_token();
            write_agent_input(app, &key, text, "message", token.clone(), tx, proxy)?;
            Ok(json!({
                "paneKey": key,
                "state": crate::control::machine_state(&state, None),
                "accepted": "pending",
                "sendId": token,
            }))
        }
        "ptySpawn" => {
            let result = pty_spawn(app, req, tx, proxy)?;
            let key = result["paneKey"].as_str().unwrap();
            emit(&app.ui, "paneOpen", &app.panes[key].json(key));
            Ok(result)
        }
        "spawnHandoff" => {
            let record_value = req.get("record").cloned().unwrap_or(Value::Null);
            let record: crate::handoff::Handoff =
                serde_json::from_value(record_value).context("handoff record is invalid")?;
            if record.name.is_empty() || record.agent.is_empty() {
                return Err(anyhow!("handoff record has no name or agent"));
            }
            let key = format!("ho:{}", record.name);
            if app.ptys.contains_key(&key) || app.panes.contains_key(&key) {
                return Err(anyhow!("handoff pane already open: {key}"));
            }
            if !Path::new(&record.worktree).is_dir() {
                return Err(anyhow!("worktree is missing: {}", record.worktree));
            }
            if let Some(reason) = crate::handoff::queue_wait_reason(&record) {
                return spawn_handoff_waiting(app, record, &key, &reason, tx, proxy);
            }
            let pid = start_handoff_agent(app, &record, &key, tx, proxy, true)?;
            Ok(json!({ "paneKey": key, "pid": pid }))
        }
        "closePane" => {
            let target = req.get("target").and_then(Value::as_str).unwrap_or("");
            let key = find_pane_key(app, target)
                .ok_or_else(|| anyhow!("no Omnix pane matches '{target}'"))?;
            close_pane_key(app, &key);
            Ok(json!({ "paneKey": key }))
        }
        "gc" => {
            let dry = req.get("dryRun").and_then(Value::as_bool).unwrap_or(true);
            Ok(crate::gc::run(&app.root, dry)?)
        }
        _ => Err(anyhow!("unknown control command '{cmd}'")),
    })();
    control_reply(result)
}

/// Stop a pane's process and drop it everywhere (registry, UI, CLI view).
fn close_pane_key(app: &mut App, key: &str) {
    if let Some(session) = app.ptys.remove(key) {
        stop_pty(session);
    }
    app.panes.remove(key);
    clear_pane_delivery_state(app, key);
    persist_panes(app);
    emit(&app.ui, "paneClosed", &json!({ "paneKey": key }));
}

fn find_orchestrator_pane(
    panes: &BTreeMap<String, PaneMeta>,
    ptys: &HashMap<String, pty::Pty>,
    worker_key: &str,
    parent_name: &str,
) -> Option<String> {
    if !parent_name.is_empty() {
        // A named lead may still be starting, or have closed. Never send a
        // worker's project details to a different team's orchestrator.
        return panes
            .iter()
            .find(|(k, m)| {
                *k != worker_key
                    && ptys.contains_key(*k)
                    && (*k == parent_name || m.handoff == parent_name)
            })
            .map(|(key, _)| key.clone());
    }
    panes
        .iter()
        .find(|(k, m)| *k != worker_key && ptys.contains_key(*k) && m.orchestrator)
        .map(|(k, _)| k.clone())
}

/// An agent pane with a live process that is in a turn right now.
fn agent_working(app: &App) -> bool {
    app.panes.iter().any(|(key, meta)| {
        !meta.agent.trim().is_empty() && meta.status == "working" && app.ptys.contains_key(key)
    })
}

fn drain(app: &mut App, rx: &Receiver<Msg>, tx: &Sender<Msg>, proxy: &EventLoopProxy<UserEvent>) {
    let mut chunks: HashMap<(String, u64), Vec<u8>> = HashMap::new();
    let mut exited = Vec::new();
    // Every producer posts a wake. Yield to GTK input and paint after a short
    // slice even if a burst of expensive agent frames is still queued.
    let started = std::time::Instant::now();
    for msg in rx.try_iter().take(32) {
        match msg {
            Msg::Ui(raw) => handle(app, &raw, tx, proxy),
            Msg::BrowserChanged => sync_browser(app),
            Msg::Control(request, reply_tx) => {
                if request.get("cmd").and_then(Value::as_str) == Some("read") {
                    control_read(app, &request, reply_tx);
                } else {
                    let response = control_request(app, &request, tx, proxy);
                    let _ = reply_tx.send(response);
                }
            }
            Msg::PromptDue(key) => {
                if app.pending_prompts.contains_key(&key) {
                    let tail = app.pane_tails.get(&key).cloned().unwrap_or_default();
                    if crate::control::needs_trust_answer(&tail)
                        && !app.prompt_trust_answered.contains(&key)
                    {
                        app.prompt_trust_answered.insert(key.clone());
                        if let Some(session) = app.ptys.get_mut(&key) {
                            use std::io::Write;
                            let _ = session.writer.write_all(b"\r");
                            let _ = session.writer.flush();
                        }
                        schedule_prompt_fallback(&key, tx, proxy, 2000);
                    } else {
                        let now = crate::control::epoch();
                        let ready = crate::control::agent_ready(&tail);
                        let age = app
                            .panes
                            .get(&key)
                            .map(|meta| now.saturating_sub(meta.started_at))
                            .unwrap_or(99);
                        let stable = if ready {
                            now.saturating_sub(
                                *app.prompt_ready_since.entry(key.clone()).or_insert(now),
                            ) >= 5
                        } else {
                            app.prompt_ready_since.remove(&key);
                            false
                        };
                        if !stable && age < 60 {
                            schedule_prompt_fallback(&key, tx, proxy, 2000);
                        } else if let Some(text) = app.pending_prompts.remove(&key) {
                            let kind = if app
                                .panes
                                .get(&key)
                                .map(|meta| meta.handoff.is_empty())
                                .unwrap_or(true)
                            {
                                "message"
                            } else {
                                "handoff-prompt"
                            };
                            let token = send_token();
                            if let Err(err) =
                                write_agent_input(app, &key, &text, kind, token, tx, proxy)
                            {
                                emit(
                                    &app.ui,
                                    "toast",
                                    &json!({"level": "error", "message": format!("Prompt not written: {err}")}),
                                );
                            }
                        }
                    }
                }
            }
            Msg::PromptEnter { key, token } => {
                if app
                    .pending_sends
                    .get(&key)
                    .is_some_and(|pending| pending.token == token)
                {
                    let mut state = app.delivery(tx, proxy);
                    send_pending_enter_state(&mut state, &key, crate::control::epoch());
                }
            }
            Msg::QueueChanged(key, queued) => {
                // A tab may have been closed and its key reused while the wake was pending.
                if !app
                    .waiting_handoffs
                    .get(&key)
                    .is_some_and(|current| Arc::ptr_eq(current, &queued))
                {
                    continue;
                }
                let Some(mut fresh) = queued_record(&queued, &crate::handoff::record_path(&queued))
                else {
                    close_pane_key(app, &key);
                    continue;
                };
                // Two watchers can wake for the same free slot. Check the current GUI
                // registry after any earlier wake, without scanning the disk again.
                if let Some(limit) = fresh.max_parallel {
                    let busy = app
                        .panes
                        .values()
                        .filter(|m| {
                            !m.agent.is_empty()
                                && !m.orchestrator
                                && !m.read_only
                                && matches!(m.status.as_str(), "working" | "approval")
                        })
                        .count();
                    if busy >= limit {
                        watch_queue(
                            &key,
                            &queued,
                            crate::handoff::record_path(&fresh),
                            tx,
                            proxy,
                        );
                        continue;
                    }
                }
                match start_handoff_agent(app, &fresh, &key, tx, proxy, false) {
                    Ok(_) => {
                        app.waiting_handoffs.remove(&key);
                        if let Err(err) = crate::handoff::mark_unconfirmed(&mut fresh, &key) {
                            eprintln!("omnix: update {key}: {err:#}");
                        }
                        if let Some(meta) = app.panes.get(&key) {
                            emit(&app.ui, "paneState", &meta.json(&key));
                        }
                    }
                    Err(err) => {
                        close_pane_key(app, &key);
                        emit(
                            &app.ui,
                            "toast",
                            &json!({"level": "error", "message": format!("Handoff failed to start: {err}")}),
                        );
                    }
                }
            }
            Msg::Tick => {
                // Wry has no portable change callback for pushState / fragment jumps.
                #[cfg(not(target_os = "linux"))]
                sync_browser(app);
                let now = crate::control::epoch();
                let stall_secs = std::env::var("OMNIX_STALL_SECONDS")
                    .ok()
                    .and_then(|value| value.parse::<u64>().ok())
                    .unwrap_or(600);
                let mut stalled = Vec::new();
                for (key, meta) in &mut app.panes {
                    if meta.status == "working"
                        && meta.turn_started
                        && !meta.agent.is_empty()
                        && !meta.read_only
                        && now.saturating_sub(meta.last_output_at) >= stall_secs
                    {
                        let old = meta.status.clone();
                        meta.status = "stalled".into();
                        meta.updated_at = now;
                        stalled.push((key.clone(), old, meta.clone()));
                    }
                }
                for (key, old, meta) in stalled {
                    publish_status(app, &key, &meta, &old, "stalled");
                }
                let waiting: Vec<String> = app.pending_prompts.keys().cloned().collect();
                for key in waiting {
                    deliver_pending_prompt(app, &key, tx, proxy);
                }
                start_session_lookups(app, now, tx, proxy);
                read_hook_states(app, tx, proxy);
                let mut state = app.delivery(tx, proxy);
                expire_pending_sends_state(&mut state, now);
                if !app.pending_sends.is_empty() {
                    persist_panes(app);
                }
            }
            Msg::FocusPane(key) => {
                app.window.set_minimized(false);
                app.window.set_visible(true);
                app.window.set_focus();
                emit(&app.ui, "focusPane", &json!({ "paneKey": key }));
            }
            Msg::SessionFound { key, reader_id, id } => {
                if app.pty_readers.get(&key) != Some(&reader_id) {
                    continue;
                }
                let running = app.session_lookups.get_mut(&key);
                if let Some(entry) = running {
                    entry.1 = false;
                }
                if let Some(id) = id {
                    adopt_session_id(app, &key, &id);
                }
            }
            Msg::PtyData {
                key,
                reader_id,
                data,
            } => {
                if app.pty_readers.get(&key) != Some(&reader_id) {
                    continue;
                }
                if app
                    .panes
                    .get(&key)
                    .is_some_and(|meta| !meta.agent.is_empty() && !meta.read_only)
                {
                    let text_data = String::from_utf8_lossy(&data);
                    let (_, session_updated) =
                        record_agent_tail(&mut app.panes, &mut app.pane_tails, &key, &text_data);
                    if session_updated {
                        persist_panes(app);
                    }
                    let watch_quota =
                        !app.panes[&key].orchestrator && !app.pane_quota_reported.contains(&key);
                    if watch_quota {
                        if let Some(ex) = app
                            .pane_tails
                            .get(&key)
                            .and_then(|tail| crate::usage::detect_exhaustion(tail))
                        {
                            let excerpt: String = app
                                .pane_tails
                                .get(&key)
                                .map(|tail| {
                                    tail.lines()
                                        .rev()
                                        .find(|l| !l.trim().is_empty())
                                        .unwrap_or("")
                                        .trim()
                                        .chars()
                                        .take(300)
                                        .collect()
                                })
                                .unwrap_or_default();
                            app.pane_quota_reported.insert(key.clone());
                            let (handoff_name, agent_name, parent_name, cwd_name, label_name) =
                                match app.panes.get_mut(&key) {
                                    Some(meta) => {
                                        meta.status = "quota".into();
                                        meta.updated_at = crate::control::epoch();
                                        (
                                            meta.handoff.clone(),
                                            meta.agent.clone(),
                                            meta.parent.clone(),
                                            meta.cwd.clone(),
                                            meta.label.clone(),
                                        )
                                    }
                                    None => Default::default(),
                                };
                            let mut wip_sha: Option<String> = None;
                            if !handoff_name.is_empty() {
                                if let Some(mut rec) = crate::handoff::find_any(&handoff_name) {
                                    let rec_model = rec.model.clone();
                                    let rec_push_wip = rec.push_wip;
                                    if let Ok(wip) = crate::handoff::save_wip_and_report(
                                        &mut rec,
                                        &agent_name,
                                        rec_model.as_deref(),
                                        Some(&key),
                                        &excerpt,
                                        &ex,
                                        rec_push_wip,
                                    ) {
                                        wip_sha = wip.wip_sha;
                                    }
                                }
                            } else {
                                let dirty = if !cwd_name.is_empty() {
                                    crate::handoff::git_dirty_files(Path::new(&cwd_name)).len()
                                } else {
                                    0
                                };
                                crate::control::event(
                                    "agent-quota-exhausted",
                                    json!({
                                        "agent": agent_name,
                                        "model": Value::Null,
                                        "handoff": Value::Null,
                                        "pane": key,
                                        "resetAt": ex.reset_at,
                                        "resetLocal": ex.reset_local,
                                        "retryable": ex.retryable,
                                        "confidence": ex.confidence,
                                        "pesanAsli": excerpt,
                                        "perubahanBelumCommit": dirty,
                                    }),
                                );
                            }
                            persist_panes(app);
                            emit(
                                &app.ui,
                                "toast",
                                &json!({
                                    "level": "warn",
                                    "message": format!(
                                        "Quota exhausted: {} ({})",
                                        if handoff_name.is_empty() { &label_name } else { &handoff_name },
                                        agent_name
                                    )
                                }),
                            );
                            let orch_key =
                                find_orchestrator_pane(&app.panes, &app.ptys, &key, &parent_name);
                            if let Some(ok_key) = orch_key {
                                let who = if handoff_name.is_empty() {
                                    label_name.as_str()
                                } else {
                                    handoff_name.as_str()
                                };
                                let notice = format!(
                                    "\x1b[200~[omnix] worker {who} ({agent_name}) kehabisan kuota{}.{} Periksa `omnix events --kind agent-quota-exhausted` dan teruskan ke cadangan.\x1b[201~",
                                    ex.reset_local
                                        .as_deref()
                                        .map(|r| format!(" (pulih {r})"))
                                        .unwrap_or_default(),
                                    wip_sha
                                        .as_deref()
                                        .map(|s| format!(" WIP commit: {s}."))
                                        .unwrap_or_default(),
                                );
                                // Use the same delayed Enter and pane-token checks as agent send.
                                // Never sleep on the window thread or interleave two pastes.
                                let result = write_agent_input(
                                    app,
                                    &ok_key,
                                    &notice,
                                    "message",
                                    send_token(),
                                    tx,
                                    proxy,
                                );
                                if let Err(err) = &result {
                                    emit(
                                        &app.ui,
                                        "toast",
                                        &json!({
                                            "level": "warn",
                                            "message": format!("Could not notify {ok_key} about {who}: {err}"),
                                        }),
                                    );
                                }
                                crate::control::event(
                                    "agent-quota-action",
                                    json!({
                                        "handoff": if handoff_name.is_empty() { Value::Null } else { json!(handoff_name) },
                                        "pane": key,
                                        "agent": agent_name,
                                        "action": "notify-orchestrator",
                                        "targetPane": ok_key,
                                        "wipSha": wip_sha,
                                        "ok": result.is_ok(),
                                        "error": result.err().map(|err| err.to_string()),
                                    }),
                                );
                            }
                        }
                    }
                    process_agent_chunk(app, &key, &text_data, tx, proxy);
                }
                match chunks.entry((key, reader_id)) {
                    Entry::Occupied(mut chunk) => chunk.get_mut().extend_from_slice(&data),
                    Entry::Vacant(chunk) => {
                        chunk.insert(data);
                    }
                }
            }
            Msg::PtyExit { key, reader_id } => exited.push((key, reader_id)),
            Msg::PtyReaped {
                key,
                reader_id,
                code,
            } => finish_pty(app, &key, reader_id, code),
            Msg::Probe(url) => probe(&app.ui, &url),
            Msg::StartTest => start_selftest(&app.ui, &app.root),
            Msg::Reply(id, result) => reply(&app.ui, id, result),
            Msg::DeepCheck => {
                let _ = app.ui.evaluate_script(DEEP_JS);
            }
            Msg::Finish(ok) => {
                shutdown(app);
                println!("selftest: {}", if ok { "PASS" } else { "FAIL" });
                use std::io::Write;
                let _ = std::io::stdout().flush();
                std::process::exit(if ok { 0 } else { 1 });
            }
        }
        if started.elapsed() >= Duration::from_millis(4) {
            break;
        }
    }
    for ((key, reader_id), data) in chunks {
        if app.pty_readers.get(&key) != Some(&reader_id) {
            continue;
        }
        // Base64 is already safe inside a JSON string. Escape only the pane key,
        // not the entire payload twice for every terminal read.
        let js = format!(
            r#"window.__omnix&&window.__omnix.emit("ptyData",{{"paneKey":{},"dataBase64":"{}"}});"#,
            js_escape(&key),
            base64(&data)
        );
        let _ = app.ui.evaluate_script(&js);
    }
    for (key, reader_id) in exited {
        if app.pty_readers.get(&key) != Some(&reader_id) {
            continue;
        }
        let Some(mut session) = app.ptys.remove(&key) else {
            continue;
        };
        if let Ok(Some(status)) = session.child.try_wait() {
            finish_pty(app, &key, reader_id, i64::from(status.exit_code()));
        } else {
            let (tx, proxy) = (tx.clone(), proxy.clone());
            app.stopping_ptys.push(std::thread::spawn(move || {
                let code = stop_pty(session);
                let _ = tx.send(Msg::PtyReaped {
                    key,
                    reader_id,
                    code,
                });
                let _ = proxy.send_event(UserEvent::Wake);
            }));
        }
    }
    app.stopping_ptys.retain(|job| !job.is_finished());
    if app.keep_awake.mode() == crate::keep_awake::Mode::Agent {
        let working = agent_working(app);
        app.keep_awake.update(working);
    }
}

fn window_icon() -> Option<tao::window::Icon> {
    tao::window::Icon::from_rgba(LOGO_RGBA.to_vec(), LOGO_SIDE, LOGO_SIDE).ok()
}

/// GDK's default X error handler aborts the whole app. Under XWayland a child
/// webview (the browser pane) that is torn down while the pointer is still on
/// it makes GDK ask XInput about a window that no longer exists: BadWindow,
/// request 131/40, and Omnix vanished when an agent or its browser stopped.
/// Such a late error is harmless, so it is logged and ignored. GDK's own error
/// traps still work: they save and restore this handler around their calls.
#[cfg(target_os = "linux")]
fn tolerate_x_errors() {
    use std::ffi::{c_int, c_uchar, c_ulong, c_void};
    use std::sync::atomic::{AtomicU32, Ordering};

    #[repr(C)]
    struct XErrorEvent {
        kind: c_int,
        display: *mut c_void,
        resource: c_ulong,
        serial: c_ulong,
        error_code: c_uchar,
        request_code: c_uchar,
        minor_code: c_uchar,
    }
    type Handler = unsafe extern "C" fn(*mut c_void, *mut XErrorEvent) -> c_int;
    type SetHandler = unsafe extern "C" fn(Option<Handler>) -> Option<Handler>;

    static LOGGED: AtomicU32 = AtomicU32::new(0);

    unsafe extern "C" fn ignore(_display: *mut c_void, event: *mut XErrorEvent) -> c_int {
        if LOGGED.fetch_add(1, Ordering::Relaxed) < 20 && !event.is_null() {
            // SAFETY: Xlib hands a valid event for the duration of the call.
            let e = unsafe { &*event };
            eprintln!(
                "omnix: ignored X error {} (request {}/{}, resource {:#x})",
                e.error_code, e.request_code, e.minor_code, e.resource
            );
        }
        0
    }

    // Only when GDK really talks to an X server.
    if std::env::var("GDK_BACKEND").map_or(std::env::var_os("WAYLAND_DISPLAY").is_some(), |b| {
        !b.starts_with("x11")
    }) {
        return;
    }
    // SAFETY: libX11 is already loaded by GDK; a missing symbol yields null.
    let symbol = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"XSetErrorHandler".as_ptr()) };
    if symbol.is_null() {
        return;
    }
    // SAFETY: XSetErrorHandler has exactly this signature in Xlib.h.
    let set: SetHandler = unsafe { std::mem::transmute::<*mut c_void, SetHandler>(symbol) };
    // SAFETY: called on the GTK main thread after GDK opened the display.
    unsafe { set(Some(ignore)) };

    // The GUI selftest proves the app outlives the BadWindow that used to kill
    // it: ask the server to destroy a window that does not exist.
    if std::env::var_os("OMNIX_SELFTEST").is_some() {
        type GetDisplay = unsafe extern "C" fn() -> *mut c_void;
        type Destroy = unsafe extern "C" fn(*mut c_void, c_ulong) -> c_int;
        type Sync = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
        // SAFETY: plain symbol lookups in libraries GDK already loaded.
        let (get, destroy, sync) = unsafe {
            (
                libc::dlsym(libc::RTLD_DEFAULT, c"gdk_x11_get_default_xdisplay".as_ptr()),
                libc::dlsym(libc::RTLD_DEFAULT, c"XDestroyWindow".as_ptr()),
                libc::dlsym(libc::RTLD_DEFAULT, c"XSync".as_ptr()),
            )
        };
        if !get.is_null() && !destroy.is_null() && !sync.is_null() {
            // SAFETY: the signatures match Xlib.h / gdkx11; the id is bogus on
            // purpose, which is exactly the error under test.
            unsafe {
                let display = std::mem::transmute::<*mut c_void, GetDisplay>(get)();
                if !display.is_null() {
                    std::mem::transmute::<*mut c_void, Destroy>(destroy)(display, 0x1ff_fff0);
                    std::mem::transmute::<*mut c_void, Sync>(sync)(display, 0);
                    eprintln!("selftest xErrorSurvived: ok");
                }
            }
        }
    }
}

pub fn run() -> Result<()> {
    // Wayland sessions report an unsupported window handle to wry ("the
    // window handle kind is not supported" when the browser opens); XWayland
    // works. GTK reaches Wayland even without WAYLAND_DISPLAY (it falls back
    // to the `wayland-0` socket), so any session that offers X is pinned to
    // it unless the user chose a backend.
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "wayland")
        || std::env::var_os("DISPLAY").is_some();
    if wayland && std::env::var_os("GDK_BACKEND").is_none() {
        // SAFETY: called before any GTK/WebKit initialisation and before threads start.
        unsafe { std::env::set_var("GDK_BACKEND", "x11") };
    }
    // The DMA-BUF renderer keeps compositing on the GPU. The fallback path
    // saves ~100 MB at startup but repaints the whole window per frame, which
    // made typing and scrolling stutter on a 2x display (measured ~10x more
    // CPU). OMNIX_NO_DMABUF=1 opts back into the lighter fallback for old
    // drivers that crash with DMA-BUF.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::env::var_os("OMNIX_NO_DMABUF").is_some()
    {
        // SAFETY: same, before GTK/WebKit initialisation.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }

    // Finder can launch a bundle with cwd `/`, which is not a writable workspace.
    let root = crate::root();
    #[cfg(target_os = "macos")]
    let root = if root == Path::new("/") && std::env::var_os("OMNIX_HOME").is_none() {
        crate::control::home()
    } else {
        root
    };

    if let Err(err) = pty::install_guide(&root) {
        eprintln!("omnix: could not write agent guide: {err}");
    }

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    #[cfg(target_os = "linux")]
    tolerate_x_errors();
    let proxy = event_loop.create_proxy();
    let (tx, rx) = channel::<Msg>();

    // One slow heartbeat drives stall detection and the acceptance timeout.
    // It wakes the loop; it never polls the filesystem.
    let tick_tx = tx.clone();
    let tick_proxy = proxy.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(1));
            if tick_tx.send(Msg::Tick).is_err() {
                break;
            }
            let _ = tick_proxy.send_event(UserEvent::Wake);
        }
    });

    let builder = WindowBuilder::new()
        .with_title("Omnix")
        .with_window_icon(window_icon())
        .with_inner_size(LogicalSize::new(1240.0, 820.0))
        .with_min_inner_size(LogicalSize::new(760.0, 480.0));
    /* Linux and Windows use the page as the title bar: one set of controls,
    no native frame above it. Dragging and edge resizing are wired through
    windowDrag/windowResize. macOS keeps its traffic lights and hides the
    custom buttons instead. */
    #[cfg(not(target_os = "macos"))]
    let builder = builder.with_decorations(false);
    let window = builder.build(&event_loop).context("create window")?;

    let scale = window.scale_factor();
    let size = window.inner_size().to_logical::<f64>(scale);
    let (w, h) = (size.width, size.height);

    let tx_ipc = tx.clone();
    let proxy_ipc = proxy.clone();
    let tx_load = tx.clone();
    let proxy_load = proxy.clone();
    let started = std::cell::Cell::new(false);
    let ui_builder = WebViewBuilder::new()
        .with_bounds(px_rect(
            window.inner_size().width,
            window.inner_size().height,
        ))
        .with_custom_protocol("omnix".into(), |_id, req| serve(req))
        // Never carry the privileged IPC bridge to an external page. WebView2
        // maps the custom protocol to an HTTP origin on Windows.
        .with_navigation_handler(|url| {
            url.starts_with("omnix://localhost/")
                || (cfg!(windows) && url.starts_with("http://omnix.localhost/"))
                || url == "about:blank"
        })
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_on_page_load_handler(move |event, url| {
            if std::env::var_os("OMNIX_GUI_PROBE").is_some() {
                println!(
                    "page load loaded={:?} {url}",
                    matches!(event, wry::PageLoadEvent::Finished)
                );
            }
            if url.starts_with("omnix://") && matches!(event, wry::PageLoadEvent::Finished) {
                resample(&tx_load, &proxy_load);
                let _ = tx_load.send(Msg::Probe(url.clone()));
                let _ = proxy_load.send_event(UserEvent::Wake);
            }
            if matches!(event, wry::PageLoadEvent::Finished)
                && std::env::var_os("OMNIX_SELFTEST").is_some()
                && !started.replace(true)
            {
                let _ = tx_load.send(Msg::StartTest);
                let _ = proxy_load.send_event(UserEvent::Wake);
            }
        })
        .with_ipc_handler(move |req| {
            let _ = tx_ipc.send(Msg::Ui(req.body().clone()));
            let _ = proxy_ipc.send_event(UserEvent::Wake);
        })
        .with_devtools(cfg!(debug_assertions))
        .with_url("omnix://localhost/");

    /* build_as_child on X11 hosts the page in a separate GtkWindow, and some
    window managers never give that child keyboard focus: clicks work while
    every keystroke is dropped. Building into the tao window's own GtkBox
    keeps one focus chain and lets GTK stretch the page with the window;
    a gtk::Fixed leaves it stuck at its first allocation. */
    #[cfg(target_os = "linux")]
    let (ui, browser_slot) = {
        use gtk::prelude::*;
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;

        let vbox = window
            .default_vbox()
            .context("tao window has no default vbox")?;
        let overlay = gtk::Overlay::new();
        vbox.pack_start(&overlay, true, true, 0);
        overlay.show();
        let ui = ui_builder
            .build_gtk(&overlay)
            .context("create ui webview: is WEBKIT_DISABLE_COMPOSITING_MODE needed?")?;
        let slot = gtk::Box::new(gtk::Orientation::Vertical, 0);
        slot.set_halign(gtk::Align::Start);
        slot.set_valign(gtk::Align::Start);
        overlay.add_overlay(&slot);
        (ui, slot)
    };
    #[cfg(not(target_os = "linux"))]
    let ui = ui_builder
        .build(&window)
        .context("create ui webview: is WEBKIT_DISABLE_COMPOSITING_MODE needed?")?;

    /* build_as_child leaves keyboard focus on the GtkWindow on some
    compositors; without this the pty never receives keystrokes. */
    let _ = ui.focus();

    let notify_tx = tx.clone();
    let notify_proxy = proxy.clone();
    let notifier = crate::desktop_notify::Notifier::new(move |key| {
        let _ = notify_tx.send(Msg::FocusPane(key));
        let _ = notify_proxy.send_event(UserEvent::Wake);
    });

    let mut app = App {
        content: None,
        ui,
        window,
        history_reads: history_worker(root.clone(), tx.clone(), proxy.clone()),
        history_writes: history_worker(root.clone(), tx.clone(), proxy.clone()),
        root,
        size: (w, h),
        content_rect: (0.0, 0.0, w, h),
        content_visible: false,
        browser_ctx: None,
        #[cfg(target_os = "linux")]
        browser_slot,
        browser_state: None,
        ptys: HashMap::new(),
        stopping_ptys: Vec::new(),
        pty_readers: HashMap::new(),
        pane_procs: HashMap::new(),
        panes: BTreeMap::new(),
        pane_tails: HashMap::new(),
        pane_quota_reported: HashSet::new(),
        pending_prompts: HashMap::new(),
        handoff_repos: HashMap::new(),
        prompt_trust_answered: HashSet::new(),
        prompt_ready_since: HashMap::new(),
        pending_sends: HashMap::new(),
        waiting_handoffs: HashMap::new(),
        signal_buf: HashMap::new(),
        last_signal: HashMap::new(),
        session_lookups: HashMap::new(),
        hook_seen: HashMap::new(),
        notifier,
        keep_awake: crate::keep_awake::KeepAwake::default(),
        ctrl: None,
        quit: false,
    };

    persist_panes(&app);

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UserEvent::Wake) => {
                drain(&mut app, &rx, &tx, &proxy);
                if app.quit {
                    shutdown(&mut app);
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Focused(true),
                ..
            } => {
                if !app.content_visible {
                    let _ = app.ui.focus();
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(physical),
                ..
            } => {
                let logical = physical.to_logical::<f64>(app.window.scale_factor());
                app.size = (logical.width, logical.height);
                let _ = app.ui.set_bounds(px_rect(physical.width, physical.height));
                if let Some(view) = app.content.as_ref().filter(|_| app.content_visible) {
                    let (x, y, w, h) = app.content_rect;
                    let _ = view.set_bounds(rect(
                        x,
                        y,
                        w.min(logical.width - x),
                        h.min(logical.height - y),
                    ));
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Destroyed,
                ..
            } => {
                shutdown(&mut app);
                *control_flow = ControlFlow::Exit;
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                shutdown(&mut app);
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    })
}

#[cfg(test)]
mod tests {
    use super::{
        DeliveryState, PROMPT_SETTLE_SECS, PaneMeta, PendingSend, deliver_pending_prompt_state,
        expire_pending_sends_state, find_orchestrator_pane, process_agent_chunk_state,
        prompt_settled, push_rolling_window, record_agent_tail, send_pending_enter_state,
        signal_status,
    };
    use std::collections::{BTreeMap, HashMap, HashSet};
    use std::path::PathBuf;

    #[test]
    fn history_pages_clamp_after_deletion_in_the_filtered_snapshot() {
        let dir = crate::control::TestDir::new("gui-history-pages");
        let db = crate::history::open(&super::history_db(&dir)).unwrap();
        db.execute_batch(
            "INSERT INTO sessions(agent,session_id,file_path,title,cwd,resume_command)
            VALUES('codex','1','a','one','/repo_',''), ('codex','2','b','two','/repo_/sub',''),
                  ('codex','3','c','other project','/repoX/sub','');",
        )
        .unwrap();
        let args =
            serde_json::json!({"scope":"project","cwd":"/repo_","limit":1,"offset":1,"sort":"asc"});
        let page = super::history_sessions(&dir, &args).unwrap();
        assert_eq!(page["total"], 2);
        assert_eq!(page["sessions"][0]["title"], "two");
        db.execute("DELETE FROM sessions WHERE session_id='2'", [])
            .unwrap();
        let page = super::history_sessions(&dir, &args).unwrap();
        assert_eq!(page["offset"], 0);
        assert_eq!(page["total"], 1);
        assert_eq!(page["sessions"][0]["title"], "one");
    }

    fn init_git_repo(dir: &std::path::Path) {
        let git = |args: &[&str]| {
            let out = crate::syscmd::command("git")
                .args(args)
                .current_dir(dir)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "git {:?}: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        };
        git(&["init", "-q"]);
        std::fs::write(dir.join("README.md"), "hello\n").unwrap();
        git(&["add", "."]);
        git(&[
            "-c",
            "user.email=t@e",
            "-c",
            "user.name=T",
            "commit",
            "-qm",
            "init",
        ]);
    }

    fn event_rows() -> Vec<serde_json::Value> {
        std::fs::read_to_string(crate::control::events_path())
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }

    #[test]
    fn handoff_delivered_waits_until_brief_is_sent_and_accepted() {
        let _env = crate::control::test_env_lock();
        let base = crate::control::TestDir::new("omnix-gui-delivered");
        let home = base.join("home");
        let run_dir = base.join("run");
        let repo = base.join("repo");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&run_dir).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        init_git_repo(&repo);

        let prev_home = std::env::var_os("OMNIX_HOME");
        let prev_run = std::env::var_os("OMNIX_RUN_DIR");
        unsafe {
            std::env::set_var("OMNIX_HOME", &home);
            std::env::set_var("OMNIX_RUN_DIR", &run_dir);
        }

        let (mut record, rec_path) = crate::handoff::create_with(
            &repo,
            crate::handoff::CreateOptions {
                name: "kirim".into(),
                agent: "codex".into(),
                prompt: "line one\nline two".into(),
                ..Default::default()
            },
        )
        .unwrap();
        crate::handoff::remember(&rec_path).unwrap();
        let pane_key = crate::handoff::record_spawned(
            &mut record,
            &serde_json::json!({ "paneKey": "ho:kirim", "pid": 42 }),
        )
        .unwrap();
        assert_eq!(pane_key, "ho:kirim");
        assert_eq!(record.outcome, "unconfirmed");
        assert!(
            !event_rows()
                .iter()
                .any(|r| r["kind"] == "handoff-delivered"),
            "spawning the pane must not log handoff-delivered prematurely"
        );

        let mock_py = base.join("mock_agent.py");
        std::fs::write(
            &mock_py,
            r#"import os, select, sys, termios, tty
fd = sys.stdin.fileno()
old = termios.tcgetattr(fd)
tty.setraw(fd)
try:
    os.write(1, b"> Ask Codex to do anything\r\n")
    buf = b""
    pasted = False
    while True:
        r, _, _ = select.select([fd], [], [], 5.0)
        if not r:
            break
        chunk = os.read(fd, 8192)
        if not chunk:
            break
        buf += chunk
        if not pasted and b"\x1b[200~" in buf and b"\x1b[201~" in buf:
            pasted = True
            buf = buf.split(b"\x1b[201~", 1)[1]
        if pasted and b"\r" in buf:
            os.write(1, b"\x1b]7501;state=working:app=codex\x1b\\ACCEPTED_TURN\r\n")
            break
    import time
    time.sleep(0.3)
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
"#,
        )
        .unwrap();
        let spawned = crate::pty::spawn_program(
            "python3",
            &[mock_py.to_str().unwrap()],
            PathBuf::from(&record.worktree).as_path(),
        )
        .unwrap();
        let mut reader = spawned.reader;
        let mut buf = [0u8; 4096];
        let mut ready_out = String::new();
        for _ in 0..40 {
            if let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                ready_out.push_str(&String::from_utf8_lossy(&buf[..n]));
                if ready_out.contains("Ask Codex to do anything") {
                    break;
                }
            }
        }
        assert!(
            ready_out.contains("Ask Codex to do anything"),
            "{ready_out:?}"
        );

        let mut ptys = HashMap::from([(pane_key.clone(), spawned.pty)]);
        let mut panes = BTreeMap::from([(
            pane_key.clone(),
            PaneMeta {
                label: "kirim".into(),
                title: "kirim".into(),
                cwd: record.worktree.clone(),
                agent: "codex".into(),
                handoff: "kirim".into(),
                status: "working".into(),
                started_at: 1000,
                updated_at: 1000,
                ..Default::default()
            },
        )]);
        let mut pane_tails = HashMap::new();
        let mut pane_quota_reported = HashSet::new();
        let mut pending_prompts = HashMap::from([(
            pane_key.clone(),
            std::fs::read_to_string(&record.brief).unwrap(),
        )]);
        let mut handoff_repos = HashMap::from([(pane_key.clone(), repo.clone())]);
        let mut prompt_trust_answered = HashSet::new();
        let mut prompt_ready_since = HashMap::new();
        let mut pending_sends: HashMap<String, PendingSend> = HashMap::new();
        let mut signal_buf = HashMap::new();
        let mut last_signal = HashMap::new();

        {
            let mut state = DeliveryState {
                ptys: &mut ptys,
                panes: &mut panes,
                pane_tails: &mut pane_tails,
                pane_quota_reported: &mut pane_quota_reported,
                pending_prompts: &mut pending_prompts,
                handoff_repos: &mut handoff_repos,
                prompt_trust_answered: &mut prompt_trust_answered,
                prompt_ready_since: &mut prompt_ready_since,
                pending_sends: &mut pending_sends,
                signal_buf: &mut signal_buf,
                last_signal: &mut last_signal,
                ui: None,
                scheduler: None,
            };

            state
                .pane_tails
                .entry(pane_key.clone())
                .or_default()
                .push_str(&ready_out);
            process_agent_chunk_state(&mut state, &pane_key, &ready_out, 1000);
            deliver_pending_prompt_state(&mut state, &pane_key, 1004);
            assert!(
                state.pending_prompts.contains_key(&pane_key),
                "brief must wait for the 5s settle window"
            );
            assert!(
                !event_rows()
                    .iter()
                    .any(|r| r["kind"] == "handoff-delivered"),
                "before paste, handoff-delivered must not exist"
            );

            deliver_pending_prompt_state(&mut state, &pane_key, 1005);
            assert!(!state.pending_prompts.contains_key(&pane_key));
            assert!(
                state.pending_sends.contains_key(&pane_key),
                "paste written; waiting for Enter and output"
            );
            assert!(
                super::write_agent_input_state(
                    &mut state,
                    &pane_key,
                    "second message",
                    "message",
                    "new-token".into()
                )
                .unwrap_err()
                .to_string()
                .contains("previous message")
            );
            assert!(
                !event_rows()
                    .iter()
                    .any(|r| r["kind"] == "handoff-delivered"),
                "paste alone before Enter/acceptance must not emit handoff-delivered"
            );

            assert!(send_pending_enter_state(&mut state, &pane_key, 1006));
            assert!(
                !event_rows()
                    .iter()
                    .any(|r| r["kind"] == "handoff-delivered"),
                "Enter alone before agent acceptance must not emit handoff-delivered"
            );

            let mut output = String::new();
            for _ in 0..40 {
                if let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    output.push_str(&String::from_utf8_lossy(&buf[..n]));
                    if output.contains("ACCEPTED_TURN") {
                        break;
                    }
                }
            }
            assert!(
                output.contains("ACCEPTED_TURN"),
                "pty output was {output:?}"
            );
            process_agent_chunk_state(&mut state, &pane_key, &output, 1007);
        }

        if let Some(mut pty) = ptys.remove(&pane_key) {
            let _ = pty.child.kill();
            let _ = pty.child.wait();
        }
        let rows = event_rows();
        let delivered: Vec<_> = rows
            .iter()
            .filter(|r| r["kind"] == "handoff-delivered" && r["name"] == "kirim")
            .collect();
        assert_eq!(delivered.len(), 1, "events were {rows:?}");
        assert_eq!(delivered[0]["pane"], "ho:kirim");
        let saved = crate::handoff::find_any("kirim").unwrap();
        assert_eq!(saved.outcome, "handed-to-terminal");

        match prev_home {
            Some(v) => unsafe { std::env::set_var("OMNIX_HOME", v) },
            None => unsafe { std::env::remove_var("OMNIX_HOME") },
        }
        match prev_run {
            Some(v) => unsafe { std::env::set_var("OMNIX_RUN_DIR", v) },
            None => unsafe { std::env::remove_var("OMNIX_RUN_DIR") },
        }
    }

    #[test]
    fn unaccepted_handoff_brief_never_logs_handoff_delivered() {
        let _env = crate::control::test_env_lock();
        let base = crate::control::TestDir::new("omnix-gui-not-delivered");
        let home = base.join("home");
        let run_dir = base.join("run");
        let repo = base.join("repo");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&run_dir).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        init_git_repo(&repo);

        let prev_home = std::env::var_os("OMNIX_HOME");
        let prev_run = std::env::var_os("OMNIX_RUN_DIR");
        unsafe {
            std::env::set_var("OMNIX_HOME", &home);
            std::env::set_var("OMNIX_RUN_DIR", &run_dir);
        }

        let (mut record, rec_path) = crate::handoff::create_with(
            &repo,
            crate::handoff::CreateOptions {
                name: "diam".into(),
                agent: "codex".into(),
                prompt: "line one\nline two".into(),
                ..Default::default()
            },
        )
        .unwrap();
        crate::handoff::remember(&rec_path).unwrap();
        let pane_key = crate::handoff::record_spawned(
            &mut record,
            &serde_json::json!({ "paneKey": "ho:diam", "pid": 43 }),
        )
        .unwrap();

        let spawned =
            crate::pty::spawn_command("sleep 60", PathBuf::from(&record.worktree).as_path())
                .unwrap();
        let mut ptys = HashMap::from([(pane_key.clone(), spawned.pty)]);
        let mut panes = BTreeMap::from([(
            pane_key.clone(),
            PaneMeta {
                label: "diam".into(),
                title: "diam".into(),
                cwd: record.worktree.clone(),
                agent: "codex".into(),
                handoff: "diam".into(),
                status: "working".into(),
                started_at: 2000,
                updated_at: 2000,
                ..Default::default()
            },
        )]);
        let mut pane_tails =
            HashMap::from([(pane_key.clone(), "> Ask Codex to do anything\n".to_string())]);
        let mut pane_quota_reported = HashSet::new();
        let mut pending_prompts = HashMap::from([(
            pane_key.clone(),
            std::fs::read_to_string(&record.brief).unwrap(),
        )]);
        let mut handoff_repos = HashMap::from([(pane_key.clone(), repo.clone())]);
        let mut prompt_trust_answered = HashSet::new();
        let mut prompt_ready_since = HashMap::new();
        let mut pending_sends: HashMap<String, PendingSend> = HashMap::new();
        let mut signal_buf = HashMap::new();
        let mut last_signal = HashMap::new();

        {
            let mut state = DeliveryState {
                ptys: &mut ptys,
                panes: &mut panes,
                pane_tails: &mut pane_tails,
                pane_quota_reported: &mut pane_quota_reported,
                pending_prompts: &mut pending_prompts,
                handoff_repos: &mut handoff_repos,
                prompt_trust_answered: &mut prompt_trust_answered,
                prompt_ready_since: &mut prompt_ready_since,
                pending_sends: &mut pending_sends,
                signal_buf: &mut signal_buf,
                last_signal: &mut last_signal,
                ui: None,
                scheduler: None,
            };
            deliver_pending_prompt_state(&mut state, &pane_key, 2000);
            deliver_pending_prompt_state(&mut state, &pane_key, 2005);
            assert!(send_pending_enter_state(&mut state, &pane_key, 2006));
            expire_pending_sends_state(&mut state, 2010);
        }

        if let Some(mut pty) = ptys.remove(&pane_key) {
            let _ = pty.child.kill();
            let _ = pty.child.wait();
        }
        let rows = event_rows();
        assert!(
            !rows.iter().any(|r| r["kind"] == "handoff-delivered"),
            "an unaccepted brief must never log handoff-delivered: {rows:?}"
        );
        assert!(
            rows.iter()
                .any(|r| r["kind"] == "handoff-prompt-not-accepted" && r["handoff"] == "diam"),
            "timeout must record handoff-prompt-not-accepted: {rows:?}"
        );
        let saved = crate::handoff::find_any("diam").unwrap();
        assert_eq!(saved.outcome, "unconfirmed");

        match prev_home {
            Some(v) => unsafe { std::env::set_var("OMNIX_HOME", v) },
            None => unsafe { std::env::remove_var("OMNIX_HOME") },
        }
        match prev_run {
            Some(v) => unsafe { std::env::set_var("OMNIX_RUN_DIR", v) },
            None => unsafe { std::env::remove_var("OMNIX_RUN_DIR") },
        }
    }

    #[test]
    fn find_orchestrator_pane_prefers_named_parent() {
        let dummy = || crate::pty::spawn_command("sleep 60", std::path::Path::new("/tmp")).unwrap();
        let mut s1 = dummy();
        let mut s2 = dummy();
        let mut s3 = dummy();
        let mut ptys = HashMap::from([
            ("ho:aaa-other".into(), s1.pty),
            ("ho:boss".into(), s2.pty),
            ("ho:worker".into(), s3.pty),
        ]);
        let panes = BTreeMap::from([
            (
                "ho:aaa-other".into(),
                PaneMeta {
                    handoff: "aaa-other".into(),
                    orchestrator: true,
                    ..Default::default()
                },
            ),
            (
                "ho:boss".into(),
                PaneMeta {
                    handoff: "boss".into(),
                    orchestrator: true,
                    ..Default::default()
                },
            ),
            (
                "ho:worker".into(),
                PaneMeta {
                    handoff: "worker".into(),
                    parent: "boss".into(),
                    ..Default::default()
                },
            ),
        ]);
        assert_eq!(
            find_orchestrator_pane(&panes, &ptys, "ho:worker", "boss").as_deref(),
            Some("ho:boss")
        );
        assert_eq!(
            find_orchestrator_pane(&panes, &ptys, "ho:worker", "").as_deref(),
            Some("ho:aaa-other")
        );
        assert!(find_orchestrator_pane(&panes, &ptys, "ho:worker", "missing").is_none());
        for (_, mut p) in ptys.drain() {
            let _ = p.child.kill();
            let _ = p.child.wait();
        }
        let _ = (&mut s1.reader, &mut s2.reader, &mut s3.reader);
    }

    #[test]
    fn orchestrator_pane_records_prompt_tail_and_session_id() {
        let mut panes = BTreeMap::from([(
            "ho:orch".into(),
            PaneMeta {
                agent: "claude".into(),
                handoff: "orch".into(),
                orchestrator: true,
                ..Default::default()
            },
        )]);
        let mut tails = HashMap::new();
        let (is_agent, updated) = record_agent_tail(
            &mut panes,
            &mut tails,
            "ho:orch",
            "session id: abc-123\n\x1b]7501;state=idle\x07\n> ? for shortcuts\n",
        );
        assert!(is_agent);
        assert!(updated);
        assert_eq!(panes["ho:orch"].session_id, "abc-123");
        assert!(crate::control::agent_ready(
            tails.get("ho:orch").map(String::as_str).unwrap_or("")
        ));
    }

    #[test]
    fn a_ready_pane_settles_on_the_clock_without_new_output() {
        // The 1 s tick re-checks with the same `ready_since`; nothing has to
        // be printed for the brief to become due.
        let since = 1_000;
        assert!(!prompt_settled(since, since));
        assert!(!prompt_settled(since, since + PROMPT_SETTLE_SECS - 1));
        assert!(prompt_settled(since, since + PROMPT_SETTLE_SECS));
        assert!(
            !prompt_settled(since, since - 1),
            "a clock step back never fires early"
        );
    }

    #[test]
    fn split_osc_signals_are_consumed_once() {
        for end in ["\x07", "\x1b\\"] {
            let frame = format!("\x1b]7501;state=working:cwd=C:\\work:app=codex{end}");
            for i in 0..frame.len() {
                let mut buf = String::new();
                assert!(super::next_agent_signal(&mut buf, &frame[..i]).is_none());
                assert_eq!(
                    super::next_agent_signal(&mut buf, &frame[i..])
                        .unwrap()
                        .state,
                    "working"
                );
                assert!(super::next_agent_signal(&mut buf, "plain output").is_none());
            }
        }
    }

    #[test]
    fn rolling_tail_keeps_a_split_title_out_of_quota_detection() {
        let mut tail = "x".repeat(4200);
        push_rolling_window(&mut tail, "\x1b]0;codex status 429\x07");
        push_rolling_window(&mut tail, &"x".repeat(4085));
        assert!(crate::usage::detect_exhaustion(&tail).is_none());
        assert!(tail.ends_with('x'));
    }

    #[test]
    fn a_quota_wall_survives_the_agents_retry_loop() {
        assert_eq!(signal_status("quota", "working", false), Some("quota"));
        assert_eq!(signal_status("quota", "done", true), Some("quota"));
        assert_eq!(signal_status("quota", "idle", false), Some("quota"));
        assert_eq!(signal_status("quota", "approval", false), Some("quota"));
    }

    #[test]
    fn ordinary_signals_still_drive_the_status() {
        assert_eq!(signal_status("working", "done", true), Some("done"));
        assert_eq!(signal_status("idle", "done", false), Some("idle"));
        assert_eq!(signal_status("done", "working", true), Some("working"));
        assert_eq!(signal_status("working", "stalled", true), Some("stalled"));
    }
}
