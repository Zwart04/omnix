use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};

/// Menu order mirrors Orca: the agents people actually run first. The tail
/// holds the newer viral CLIs; the Project Team picker keeps this list behind
/// a "More" button so every supported agent stays reachable without turning
/// the dialog into a wall of pills.
pub const AGENTS: &[&str] = &[
    "opencode2",
    "codex",
    "opencode",
    "omp",
    "claude",
    "antigravity",
    "command-code",
    "cursor",
    "gemini",
    "grok",
    "copilot",
    "qwen-code",
    "pi",
    "kimi",
    "kiro",
    "rovo",
    "amp",
    "droid",
    "crush",
    "aider",
    "goose",
    "openhands",
    "codebuff",
    "plandex",
    "junie",
    "amazon-q",
    "continue",
    "forge",
    "vibe",
];

/// Per-agent launch overrides, persisted as `.omnix/agents.json` under the
/// app root. `args` is appended before any resume flags; `env` is
/// whitespace-separated `KEY=VALUE` pairs. Values containing spaces are not
/// supported (ponytail: quote-aware split the day someone needs it).
#[derive(Clone, Serialize, Deserialize)]
pub struct AgentConfig {
    #[serde(default)]
    pub args: String,
    #[serde(default)]
    pub env: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// Shown in menus and tabs; empty means the profile name.
    #[serde(default)]
    pub label: String,
    /// Login/config folder override. Empty means `~/.omnix/profiles/<agent>/<profile>`.
    #[serde(default)]
    pub config_dir: String,
    /// Claude only: share the base account's `projects/` memory with a symlink.
    #[serde(default)]
    pub share_projects: bool,
}

fn yes() -> bool {
    true
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            args: String::new(),
            env: String::new(),
            enabled: true,
            label: String::new(),
            config_dir: String::new(),
            share_projects: false,
        }
    }
}

#[cfg(feature = "gui")]
/// App-wide launch defaults, persisted next to the per-agent settings. The
/// permissions switch mirrors Orca: a new agent either asks or starts with the
/// agent's own full-access flag.
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct AgentDefaults {
    #[serde(default)]
    pub full_access: bool,
}

impl AgentConfig {
    pub fn arg_list(&self) -> Vec<String> {
        self.args.split_whitespace().map(str::to_string).collect()
    }

    pub fn env_list(&self) -> Vec<(String, String)> {
        self.env
            .split_whitespace()
            .filter_map(|pair| pair.split_once('='))
            .filter(|(key, _)| valid_env_key(key))
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }
}

fn valid_env_key(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with(|c: char| c.is_ascii_digit())
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub fn settings_path(root: &Path) -> PathBuf {
    root.join(".omnix").join("agents.json")
}

#[cfg(feature = "gui")]
pub fn defaults_path(root: &Path) -> PathBuf {
    root.join(".omnix").join("agent-defaults.json")
}

#[cfg(feature = "gui")]
pub fn load_defaults(root: &Path) -> AgentDefaults {
    std::fs::read(defaults_path(root))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[cfg(feature = "gui")]
pub fn save_defaults(root: &Path, defaults: &AgentDefaults) -> Result<()> {
    let path = defaults_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(defaults)?)?;
    Ok(())
}

#[cfg(feature = "gui")]
/// Full-access launch flag each CLI understands. An unknown CLI gets no flag
/// rather than a guessed one, so enabling the default never breaks a launch.
pub fn full_access_flag(agent: &str) -> Option<&'static str> {
    Some(match base_agent(agent) {
        "claude" => "--dangerously-skip-permissions",
        "codex" => "--dangerously-bypass-approvals-and-sandbox",
        "antigravity" => "--dangerously-skip-permissions",
        "gemini" | "qwen-code" => "--yolo",
        "copilot" => "--allow-all-tools",
        _ => return None,
    })
}

pub fn load_settings(root: &Path) -> BTreeMap<String, AgentConfig> {
    std::fs::read(settings_path(root))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[cfg(feature = "gui")]
pub fn save_settings(root: &Path, map: &BTreeMap<String, AgentConfig>) -> Result<()> {
    let path = settings_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(map)?)?;
    Ok(())
}

/// `codex:akun2` names one profile of the `codex` CLI. The base name must be a
/// known agent; the profile is a short lowercase id used for the config folder.
pub fn split_agent(agent: &str) -> Option<(&str, Option<&str>)> {
    let (base, profile) = match agent.split_once(':') {
        Some((base, profile)) => (base, Some(profile)),
        None => (agent, None),
    };
    if !AGENTS.contains(&base) {
        let plugin_agent = profile.is_none() && crate::plugin::is_agent(base);
        if !plugin_agent {
            return None;
        }
    }
    if let Some(profile) = profile {
        if !valid_profile(profile) {
            return None;
        }
    }
    Some((base, profile))
}

pub fn valid_profile(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 48
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

pub fn base_agent(agent: &str) -> &str {
    split_agent(agent).map(|(base, _)| base).unwrap_or(agent)
}

/// True for a built-in agent or a plugin agent, including `name:profile`.
pub fn known(agent: &str) -> bool {
    split_agent(agent).is_some()
}

pub fn profile_of(agent: &str) -> Option<&str> {
    split_agent(agent).and_then(|(_, profile)| profile)
}

/// Env vars that move a CLI's login/config folder. Antigravity also needs
/// `--gemini_dir` on argv: its env var forces the token out of the shared
/// keyring, while the flag moves the config folder. OpenCode splits config,
/// data, state, and cache, so a profile moves all four XDG roots or it keeps
/// reading the main login. `OPENCODE_CONFIG_DIR` is left alone: it overrides
/// the XDG config path, and setting both splits one profile's config across
/// two folders. OMP has no env var that moves auth: `--profile` does it.
pub fn profile_envs(agent: &str) -> &'static [&'static str] {
    match base_agent(agent) {
        "claude" => &["CLAUDE_CONFIG_DIR"],
        "codex" => &["CODEX_HOME"],
        "antigravity" => &["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"],
        "opencode" | "opencode2" => &[
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "XDG_STATE_HOME",
            "XDG_CACHE_HOME",
        ],
        _ => &[],
    }
}

/// Each XDG var is a base folder and OpenCode appends its own `opencode`
/// subfolder (verified with `opencode debug paths` on 2.4.3). Give each its
/// own base so no two profiles share one.
fn profile_env_value(dir: &Path, var: &str) -> PathBuf {
    match var {
        "AGY_CLI_FORCE_FILE_TOKEN_STORAGE" => PathBuf::from("1"),
        "XDG_CONFIG_HOME" => dir.join("config"),
        "XDG_DATA_HOME" => dir.join("data"),
        "XDG_STATE_HOME" => dir.join("state"),
        "XDG_CACHE_HOME" => dir.join("cache"),
        _ => dir.to_path_buf(),
    }
}

/// First env var for display; OMP isolates through `--profile` and has none.
pub fn profile_env_var(agent: &str) -> Option<&'static str> {
    profile_envs(agent).first().copied()
}

/// True when a profile can move the CLI's own login folder.
pub fn isolates_login(agent: &str) -> bool {
    profile_env_var(agent).is_some() || (base_agent(agent) == "omp" && profile_of(agent).is_some())
}

/// argv that moves a profile onto its own login folder. Antigravity's env only
/// keeps the token out of the keyring, so every launch carries `--gemini_dir`.
/// OMP's native `--profile` moves auth, sessions, settings, and caches at once.
pub fn profile_isolation_args_at(home: &Path, root: &Path, agent: &str) -> Vec<String> {
    let Some(profile) = profile_of(agent) else {
        return Vec::new();
    };
    match base_agent(agent) {
        "omp" => vec!["--profile".into(), profile.to_string()],
        "antigravity" => profile_dir_at(home, root, agent)
            .map(|dir| vec!["--gemini_dir".into(), dir.to_string_lossy().into_owned()])
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

pub fn profile_isolation_args(root: &Path, agent: &str) -> Vec<String> {
    profile_isolation_args_at(&crate::control::home(), root, agent)
}

fn expand_dir(value: &str, home: &Path) -> Option<PathBuf> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let path = if value == "~" {
        home.to_path_buf()
    } else if let Some(rest) = value.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(value)
    };
    if path.is_absolute() {
        Some(path)
    } else {
        Some(home.join(path))
    }
}

/// Login/config folder for one profile. The default lives under the user's
/// Omnix home, never inside the repository, so two repos share one login.
pub fn profile_dir_at(home: &Path, root: &Path, agent: &str) -> Option<PathBuf> {
    let (base, profile) = split_agent(agent)?;
    let profile = profile?;
    if base == "omp" {
        // Native profile: OMP owns this layout, so no custom folder.
        return Some(
            home.join(".omp")
                .join("profiles")
                .join(profile)
                .join("agent"),
        );
    }
    if !isolates_login(base) {
        return None;
    }
    let cfg = load_settings(root).remove(agent).unwrap_or_default();
    Some(expand_dir(&cfg.config_dir, home).unwrap_or_else(|| {
        home.join(".omnix")
            .join("profiles")
            .join(base)
            .join(profile)
    }))
}

fn link_shared(target: &Path, link: &Path) -> Result<()> {
    if !target.exists() {
        return Ok(());
    }
    if link.symlink_metadata().is_ok() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (target, link);
        bail!("profile symlinks are only supported on Unix");
    }
}

/// Env that points a CLI at its profile folder, without touching the disk.
fn profile_env_at(home: &Path, root: &Path, agent: &str) -> Vec<(String, String)> {
    let Some((base, Some(_profile))) = split_agent(agent) else {
        return Vec::new();
    };
    let vars = profile_envs(base);
    if vars.is_empty() {
        return Vec::new();
    }
    let dir = profile_dir_at(home, root, agent).expect("profile var implies a dir");
    vars.iter()
        .map(|var| {
            let value = profile_env_value(&dir, var);
            (var.to_string(), value.to_string_lossy().into_owned())
        })
        .collect()
}

/// Create the profile folder and the Claude rule symlinks, then return the env
/// that points the CLI at it. Tokens are never read or copied.
pub fn prepare_profile_at(home: &Path, root: &Path, agent: &str) -> Result<Vec<(String, String)>> {
    let Some((base, Some(_profile))) = split_agent(agent) else {
        return Ok(Vec::new());
    };
    let vars = profile_envs(base);
    if vars.is_empty() {
        return Ok(Vec::new());
    }
    let dir = profile_dir_at(home, root, agent).expect("profile var implies a dir");
    std::fs::create_dir_all(&dir)?;
    if matches!(base, "opencode" | "opencode2") {
        for var in vars {
            std::fs::create_dir_all(profile_env_value(&dir, var))?;
        }
    }
    if base == "claude" {
        let shared = home.join(".claude");
        link_shared(&shared.join("skills"), &dir.join("skills"))?;
        link_shared(&shared.join("CLAUDE.md"), &dir.join("CLAUDE.md"))?;
        let cfg = load_settings(root).remove(agent).unwrap_or_default();
        let projects = dir.join("projects");
        if cfg.share_projects {
            link_shared(&shared.join("projects"), &projects)?;
        } else {
            std::fs::create_dir_all(&projects)?;
        }
    }
    Ok(profile_env_at(home, root, agent))
}

pub fn prepare_profile(root: &Path, agent: &str) -> Result<Vec<(String, String)>> {
    prepare_profile_at(&crate::control::home(), root, agent)
}

/// JSON rows for the menu and the Settings list. Only real profile keys are
/// returned; base agents keep their existing row shape.
pub fn profile_rows(root: &Path) -> Vec<serde_json::Value> {
    let home = crate::control::home();
    let merged = load_settings(root);
    merged
        .iter()
        .filter_map(|(name, cfg)| {
            let (base, profile) = split_agent(name)?;
            let profile = profile?;
            let dir = profile_dir_at(&home, root, name)
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default();
            let label = if cfg.label.trim().is_empty() {
                profile.to_string()
            } else {
                cfg.label.trim().chars().take(80).collect()
            };
            Some(serde_json::json!({
                "name": name,
                "base": base,
                "profile": profile,
                "label": label,
                "bin": launch_cmd(name),
                "available": available(base),
                "enabled": config_for(root, name).enabled,
                "args": cfg.args,
                "env": cfg.env,
                "configDir": dir,
                "shareProjects": cfg.share_projects,
                "supportsConfig": profile_env_var(name).is_some(),
                "loginEnv": profile_env_var(name),
                "isolatesLogin": isolates_login(name),
                "nativeProfile": base == "omp",
            }))
        })
        .collect()
}

/// Saved profile settings merged over the base agent's settings. A profile
/// with empty args/env inherits both, so the owner only writes the difference.
pub fn config_for(root: &Path, agent: &str) -> AgentConfig {
    let saved = load_settings(root);
    let (base, profile) = split_agent(agent).unwrap_or((agent, None));
    let mut cfg = saved.get(base).cloned().unwrap_or_default();
    let Some(_profile) = profile else {
        return cfg;
    };
    let Some(own) = saved.get(agent) else {
        return cfg;
    };
    cfg.enabled = cfg.enabled && own.enabled;
    cfg.label = own.label.clone();
    cfg.config_dir = own.config_dir.clone();
    cfg.share_projects = own.share_projects;
    if !own.args.trim().is_empty() {
        cfg.args = if cfg.args.trim().is_empty() {
            own.args.clone()
        } else {
            format!("{} {}", cfg.args.trim_end(), own.args.trim())
        };
    }
    if !own.env.trim().is_empty() {
        cfg.env = if cfg.env.trim().is_empty() {
            own.env.clone()
        } else {
            format!("{} {}", cfg.env.trim_end(), own.env.trim())
        };
    }
    cfg
}

#[cfg(any(feature = "gui", test))]
/// Per-agent login argv. Claude opens its TUI and gets `/login` typed for it;
/// Codex has a real subcommand; Antigravity shows its own sign-in screen.
pub fn login_parts(agent: &str) -> Result<(Vec<String>, bool)> {
    let Some((base, _)) = split_agent(agent) else {
        bail!("unknown agent '{agent}' (known: {})", AGENTS.join(", "));
    };
    Ok(match base {
        "codex" => (vec!["login".to_string()], false),
        "claude" => (Vec::new(), true),
        "antigravity" => (Vec::new(), false),
        "opencode" | "opencode2" => (vec!["auth".into(), "login".into()], false),
        "omp" => (vec!["login".to_string()], false),
        _ => bail!("sign-in is only wired for codex, claude, antigravity, opencode, and omp"),
    })
}

/// OpenCode profiles must not attach to the user's background server: that
/// service runs with the main login and would reuse its auth and sessions.
/// `--standalone` gives every profile its own server and database.
pub fn isolation_args(agent: &str) -> &'static [&'static str] {
    if profile_of(agent).is_some() && matches!(base_agent(agent), "opencode" | "opencode2") {
        &["--standalone"]
    } else {
        &[]
    }
}

pub fn launch_cmd(agent: &str) -> Option<&'static str> {
    let (agent, _) = split_agent(agent)?;
    Some(match agent {
        "claude" => "claude",
        "codex" => "codex",
        "opencode" => "opencode",
        "opencode2" => "opencode",
        "cursor" => "cursor-agent",
        "gemini" => "gemini",
        "grok" => "grok",
        "copilot" => "copilot",
        "qwen-code" => "qwen",
        "pi" => "pi",
        "kimi" => "kimi",
        "kiro" => "kiro",
        "antigravity" => "agy",
        "rovo" => "rovo",
        "command-code" => "command-code",
        "omp" => "omp",
        "amp" => "amp",
        "droid" => "droid",
        "crush" => "crush",
        "aider" => "aider",
        "goose" => "goose",
        "openhands" => "openhands",
        "codebuff" => "codebuff",
        "plandex" => "plandex",
        "junie" => "junie",
        "amazon-q" => "q",
        "continue" => "cn",
        "forge" => "forge",
        "vibe" => "vibe",
        _ => return plugin_launch_cmd(agent),
    })
}

/// Plugin agent binaries live in a manifest, not a static table. Leak one copy
/// per name and cache it: `launch_cmd` is called on every pane open, but the
/// process itself still starts only when the owner launches that agent.
fn plugin_launch_cmd(name: &str) -> Option<&'static str> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<String, &'static str>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = cache.lock().ok()?;
    if let Some(bin) = map.get(name) {
        return Some(*bin);
    }
    let bin: &'static str = Box::leak(crate::plugin::agent_bin(name)?.into_boxed_str());
    map.insert(name.to_string(), bin);
    Some(bin)
}

fn executable(path: &std::path::Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .map(|m| m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Install locations a desktop-launched app rarely inherits in PATH. A menu
/// launch gets the session PATH, which on most setups misses per-user bin dirs,
/// so an agent installed there would look missing.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(home) = home {
        let home = PathBuf::from(home);
        for rel in [
            ".opencode/bin",
            ".local/bin",
            ".bun/bin",
            ".cargo/bin",
            ".deno/bin",
            ".npm-global/bin",
            "go/bin",
        ] {
            dirs.push(home.join(rel));
        }
        // nvm keeps one bin dir per node version.
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm").join("versions").join("node")) {
            for entry in entries.flatten() {
                dirs.push(entry.path().join("bin"));
            }
        }
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    dirs
}

fn candidate_names(bin: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".into());
        std::iter::once(bin.to_string())
            .chain(
                exts.split(';')
                    .filter(|e| !e.is_empty())
                    .map(|e| format!("{bin}{e}")),
            )
            .collect()
    }
    #[cfg(not(windows))]
    {
        vec![bin.to_string()]
    }
}

/// Resolve an agent binary across PATH plus the per-user install dirs the GUI
/// session usually lacks. Returns the absolute path used for spawning.
pub fn resolve(agent: &str) -> Option<PathBuf> {
    let bin = launch_cmd(agent)?;
    if let Some(profile) = crate::plugin::agent_profile(agent) {
        let path = PathBuf::from(&profile.bin);
        if path.is_absolute() {
            return executable(&path).then_some(path);
        }
        if profile.bin.contains('/') || profile.bin.contains('\\') {
            let path = profile.dir.join(&profile.bin);
            return executable(&path).then_some(path);
        }
    }
    let names = candidate_names(bin);
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    dirs.extend(extra_dirs());
    dirs.into_iter().find_map(|dir| {
        names
            .iter()
            .map(|name| dir.join(name))
            .find(|p| executable(p))
    })
}

/// True when the agent CLI resolves on PATH. The menu lists only these.
pub fn available(agent: &str) -> bool {
    resolve(agent).is_some()
}

fn valid_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 512
        && !session_id.starts_with('-')
        && !session_id.chars().any(|c| c.is_control())
}

/// Mirrors Orca's per-agent resume flag table (see docs/orca-evidence.md).
pub fn resume_args(agent: &str, session_id: &str) -> Result<Vec<String>> {
    if launch_cmd(agent).is_none() {
        bail!("unknown agent '{agent}' (known: {})", AGENTS.join(", "));
    }
    if !valid_id(session_id) {
        bail!("invalid session id");
    }
    let id = session_id.to_string();
    if let Some(args) = crate::plugin::resume_args(agent, &id) {
        return Ok(args);
    }
    Ok(match base_agent(agent) {
        "codex" => vec!["resume".into(), id],
        "rovo" => vec!["--restore".into(), id],
        "opencode" | "opencode2" | "pi" | "kimi" | "crush" => {
            vec!["--session".into(), id]
        }
        // OMP has no `--session`; `--resume` takes an id (or id prefix).
        "omp" => vec!["--resume".into(), id],
        "copilot" => vec![format!("--resume={id}")],
        "cline" => vec!["--id".into(), id],
        "antigravity" => vec!["--conversation".into(), id],
        "kiro" => vec!["--resume-id".into(), id],
        _ => vec!["--resume".into(), id],
    })
}

/// Quote one word for a POSIX shell. Plain words stay as they are; anything
/// else is single-quoted, so spaces, `&`, `$`, and backticks in a path such as
/// `~/Coding AI/Aplikasi & Games` survive a copy-paste.
pub fn shell_quote(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c));
    if plain {
        word.to_string()
    } else {
        format!("'{}'", word.replace('\'', "'\\''"))
    }
}

/// `KEY=value` words that point a CLI at its profile folder, for commands a
/// human copies into a plain shell. Empty for the default login.
pub fn profile_env_words(root: &Path, agent: &str) -> Vec<String> {
    profile_env_at(&crate::control::home(), root, agent)
        .iter()
        .map(|(key, value)| format!("{key}={}", shell_quote(value)))
        .collect()
}

pub fn resume_command(agent: &str, session_id: &str) -> Result<String> {
    let base = launch_cmd(agent).expect("validated above");
    let mut args: Vec<String> = isolation_args(agent)
        .iter()
        .map(|arg| arg.to_string())
        .collect();
    args.extend(profile_isolation_args(&crate::root(), agent));
    args.extend(resume_args(agent, session_id)?);
    // A copied command runs in a plain shell, so the profile env must travel
    // with it or Codex/Claude/OpenCode resumes read the default login.
    let env = profile_env_words(&crate::root(), agent).join(" ");
    let rendered = args
        .iter()
        .map(|arg| shell_quote(arg))
        .collect::<Vec<_>>()
        .join(" ");
    Ok(if env.is_empty() {
        format!("{base} {rendered}")
    } else {
        format!("{env} {base} {rendered}")
    })
}

/// A UUID v4 generated in-process so Omnix never shells out to `uuidgen`,
/// which is missing on stock laptops.
pub fn new_session_id() -> String {
    let mut bytes = [0u8; 16];
    let filled = std::fs::File::open("/dev/urandom")
        .and_then(|mut file| {
            use std::io::Read;
            file.read_exact(&mut bytes)
        })
        .is_ok();
    if !filled {
        let mut state = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0)
            ^ ((std::process::id() as u64) << 32)
            ^ 0x9E37_79B9_7F4A_7C15;
        for chunk in bytes.chunks_mut(8) {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let le = state.to_le_bytes();
            for (dst, src) in chunk.iter_mut().zip(le.iter()) {
                *dst = *src;
            }
        }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = |slice: &[u8]| slice.iter().map(|b| format!("{b:02x}")).collect::<String>();
    format!(
        "{}-{}-{}-{}-{}",
        hex(&bytes[0..4]),
        hex(&bytes[4..6]),
        hex(&bytes[6..8]),
        hex(&bytes[8..10]),
        hex(&bytes[10..16])
    )
}

#[cfg(any(feature = "gui", test))]
/// Claude writes a conversation to `<config>/projects/<dir>/<id>.jsonl` only
/// after its first message. A pane opened and closed without one leaves an id
/// that `--resume` cannot find ("No conversation found with session ID").
pub fn claude_session_saved(home: &Path, root: &Path, agent: &str, session_id: &str) -> bool {
    if !valid_id(session_id) {
        return false;
    }
    let config = profile_dir_at(home, root, agent)
        .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from))
        .unwrap_or_else(|| home.join(".claude"));
    let file = format!("{session_id}.jsonl");
    std::fs::read_dir(config.join("projects"))
        .map(|dirs| dirs.flatten().any(|dir| dir.path().join(&file).is_file()))
        .unwrap_or(false)
}

/// Claude accepts `--session-id <uuid>` to name a fresh conversation, so the
/// pane can record its id before the first reply arrives.
pub fn new_session_args(agent: &str, session_id: &str) -> Vec<String> {
    match base_agent(agent) {
        "claude" if valid_id(session_id) => {
            vec!["--session-id".to_string(), session_id.to_string()]
        }
        _ => Vec::new(),
    }
}

/// Pull a session id a CLI prints on its own line (`session id: <token>`).
pub fn extract_session_id(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    for needle in ["session id:", "session_id:", "conversation_id:"] {
        if let Some(pos) = lower.find(needle) {
            let rest = line[pos + needle.len()..].trim();
            let token: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
                .collect();
            if token.len() >= 6 {
                return Some(token);
            }
        }
    }
    None
}

/// Per-handoff model knobs. Values are validated as single argv tokens before
/// they ever reach a spawn, so a model name cannot become a second flag.
#[derive(Debug, Default, Clone)]
pub struct LaunchOptions {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub mode: Option<String>,
    /// First turn for CLIs that can take it as an argv value. This is more
    /// reliable than typing a long brief into a TUI that is still booting.
    pub prompt: Option<String>,
}

fn valid_model(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && !value.starts_with('-')
        && value.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '@' | '+' | '-')
        })
}

/// Validate and build the extra argv for the three CLIs the orchestrator
/// drives. Unknown agents simply get no extra flags.
pub fn extra_args(agent: &str, options: &LaunchOptions) -> Result<Vec<String>> {
    if launch_cmd(agent).is_none() {
        bail!("unknown agent '{agent}' (known: {})", AGENTS.join(", "));
    }
    if let Some(model) = &options.model {
        if !valid_model(model) {
            bail!("--model must be 1-80 chars of letters, digits, . _ : / @ +");
        }
    }
    if let Some(effort) = &options.effort {
        if !matches!(
            effort.as_str(),
            "minimal" | "low" | "medium" | "high" | "xhigh" | "none"
        ) {
            bail!("--effort must be minimal, low, medium, high, xhigh, or none");
        }
    }
    if let Some(mode) = &options.mode {
        if !matches!(mode.as_str(), "plan" | "edit" | "full") {
            bail!("--mode must be plan, edit, or full");
        }
    }
    let base = base_agent(agent);
    if options.model.is_some()
        && !matches!(
            base,
            "codex" | "claude" | "antigravity" | "opencode" | "opencode2"
        )
    {
        bail!("--model is only supported for codex, claude, antigravity, and opencode");
    }
    if options.effort.is_some() && !matches!(base, "codex" | "antigravity" | "claude") {
        bail!("--effort is only supported for codex, antigravity, and claude");
    }
    if options.mode.is_some() && !matches!(base, "antigravity" | "claude") {
        bail!("--mode is only supported for antigravity and claude");
    }
    if let Some(prompt) = &options.prompt {
        if prompt.trim().is_empty() {
            bail!("prompt must not be empty");
        }
        if prompt.chars().count() > 20000 {
            bail!("prompt must be at most 20000 characters");
        }
        if !matches!(base_agent(agent), "opencode" | "opencode2") {
            bail!("--prompt is only supported for opencode");
        }
    }
    let mut out = Vec::new();
    match base_agent(agent) {
        "codex" => {
            if let Some(model) = &options.model {
                out.push("-m".into());
                out.push(model.clone());
            }
            if let Some(effort) = &options.effort {
                out.push("-c".into());
                out.push(format!("model_reasoning_effort={effort}"));
            }
        }
        "antigravity" => {
            if let Some(model) = &options.model {
                out.push("--model".into());
                out.push(model.clone());
            }
            if let Some(effort) = &options.effort {
                out.push("--effort".into());
                out.push(effort.clone());
            }
            if let Some(mode) = &options.mode {
                let mapped = match mode.as_str() {
                    "edit" => "accept-edits",
                    "full" => "auto",
                    other => other,
                };
                out.push("--mode".into());
                out.push(mapped.into());
            }
        }
        "claude" => {
            if let Some(model) = &options.model {
                out.push("--model".into());
                out.push(model.clone());
            }
            if let Some(effort) = &options.effort {
                out.push("--effort".into());
                out.push(effort.clone());
            }
            if let Some(mode) = &options.mode {
                let mapped = match mode.as_str() {
                    "edit" => "acceptEdits",
                    "full" => "bypassPermissions",
                    other => other,
                };
                out.push("--permission-mode".into());
                out.push(mapped.into());
            }
        }
        "opencode" | "opencode2" => {
            if let Some(prompt) = &options.prompt {
                out.push("--prompt".into());
                out.push(prompt.clone());
            }
        }
        _ => {}
    }
    Ok(out)
}

/// Build argv only for CLIs with a verified non-interactive mode.
pub fn headless_args(agent: &str, options: &LaunchOptions, brief: &str) -> Result<Vec<String>> {
    headless_args_at(&crate::root(), agent, options, brief, false)
}

pub fn headless_args_at(
    root: &Path,
    agent: &str,
    options: &LaunchOptions,
    task: &str,
    include_rules: bool,
) -> Result<Vec<String>> {
    if task.trim().is_empty() {
        bail!("headless brief must not be empty");
    }
    if task.chars().count() > 200_000 {
        bail!("headless brief must be at most 200000 characters");
    }
    let prompt;
    let brief = if include_rules {
        prompt = format!("{}\n\n---\n\n{task}", crate::harness::GUIDE);
        prompt.as_str()
    } else {
        task
    };
    let extra = extra_args(agent, options)?;
    let mut out = profile_isolation_args(root, agent);
    out.extend(match base_agent(agent) {
        "codex" => vec![
            "exec".to_string(),
            "--dangerously-bypass-approvals-and-sandbox".to_string(),
        ],
        "claude" => {
            let mut argv = vec!["-p".to_string(), brief.to_string()];
            if options.mode.is_none() {
                argv.push("--permission-mode".to_string());
                argv.push("acceptEdits".to_string());
            }
            // The worker reports back with `omnix handoff report`; allow only that Bash call.
            argv.push("--allowedTools".to_string());
            argv.push("Bash(omnix handoff report *)".to_string());
            argv
        }
        "antigravity" => vec![
            "-p".to_string(),
            brief.to_string(),
            "--dangerously-skip-permissions".to_string(),
            "--output-format".to_string(),
            "text".to_string(),
        ],
        "omp" => vec!["-p".into(), brief.to_string()],
        "opencode" | "opencode2" => {
            let mut args = isolation_args(agent)
                .iter()
                .map(|a| a.to_string())
                .collect::<Vec<_>>();
            args.push("run".into());
            args.push(brief.to_string());
            args
        }
        other => bail!("{other} has no verified headless mode; open a pane instead"),
    });
    out.extend(extra);
    if base_agent(agent) == "codex" {
        out.push(brief.to_string());
    }
    Ok(out)
}

/// OpenCode picks its model from config rather than a flag. Setting the
/// content config for one pane keeps the user's global config untouched while
/// still pinning the model the project team assigned.
pub fn model_env(agent: &str, model: Option<&str>) -> Vec<(String, String)> {
    let Some(model) = model.map(str::trim).filter(|m| !m.is_empty()) else {
        return Vec::new();
    };
    if !matches!(base_agent(agent), "opencode" | "opencode2") {
        return Vec::new();
    }
    vec![(
        "OPENCODE_CONFIG_CONTENT".into(),
        serde_json::json!({ "model": model }).to_string(),
    )]
}

/// What `omnix doctor` prints. A desktop launch can miss a binary that is
/// installed for the login shell, so show the resolved path, not just a bool.
pub fn version(agent: &str) -> Option<String> {
    let path = resolve(agent)?;
    for flag in ["--version", "-V"] {
        let out = crate::syscmd::command(&path).arg(flag).output().ok()?;
        if !out.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let line = text.lines().next().unwrap_or("").trim();
        if !line.is_empty() {
            return Some(line.chars().take(120).collect());
        }
    }
    Some("installed".into())
}

/// Spawn without touching a shell, so session ids cannot inject commands.
pub fn spawn(agent: &str, session_id: Option<&str>, cwd: &str) -> Result<Child> {
    let mut cmd = resume_launch(&crate::root(), agent, session_id)?;
    Ok(cmd
        .current_dir(cwd)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()?)
}

fn resume_launch(
    root: &Path,
    agent: &str,
    session_id: Option<&str>,
) -> Result<std::process::Command> {
    let base = launch_cmd(agent).ok_or_else(|| anyhow::anyhow!("unknown agent '{agent}'"))?;
    let mut cmd = crate::syscmd::command(resolve(agent).unwrap_or_else(|| base.into()));
    let cfg = config_for(root, agent);
    for (key, value) in cfg.env_list() {
        cmd.env(key, value);
    }
    for (key, value) in prepare_profile(root, agent)? {
        cmd.env(key, value);
    }
    let argv = cfg.arg_list();
    cmd.args(&argv);
    cmd.args(crate::harness::args(root, agent, &argv)?);
    cmd.env(crate::harness::ENV, crate::harness::guide_path(root)?);
    cmd.args(isolation_args(agent));
    cmd.args(profile_isolation_args(root, agent));
    if let Some(id) = session_id {
        cmd.args(resume_args(agent, id)?);
    }
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn omp_profile_resume_gets_context_without_touching_project_rules() {
        let root = std::env::temp_dir().join(format!("omnix rules {}", new_session_id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("AGENTS.md"), "project rules").unwrap();
        let cmd = resume_launch(&root, "omp:worker", Some("abc-123")).unwrap();
        let argv: Vec<_> = cmd.get_args().collect();
        let i = argv.iter().position(|a| *a == "--add-dir").unwrap();
        assert_eq!(
            std::fs::read_to_string(Path::new(argv[i + 1]).join("AGENTS.md")).unwrap(),
            crate::harness::GUIDE
        );
        assert!(argv.ends_with(&[
            std::ffi::OsStr::new("--resume"),
            std::ffi::OsStr::new("abc-123")
        ]));
        assert!(
            argv.windows(2)
                .any(|a| a[0] == "--profile" && a[1] == "worker")
        );
        let (_, guide) = cmd
            .get_envs()
            .find(|(k, _)| *k == crate::harness::ENV)
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(guide.unwrap()).unwrap(),
            crate::harness::GUIDE
        );
        assert_eq!(
            std::fs::read_to_string(root.join("AGENTS.md")).unwrap(),
            "project rules"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_claude_id_without_a_transcript_is_not_resumable() {
        let home = std::env::temp_dir().join(format!("omnix-claude-saved-{}", std::process::id()));
        let id = "40ac7772-116b-45fa-a135-8640b8fbd897";
        assert!(!claude_session_saved(&home, &home, "claude", id));
        let dir = home.join(".claude/projects/-home-you-code");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("{id}.jsonl")), "{}\n").unwrap();
        assert!(claude_session_saved(&home, &home, "claude", id));
        assert!(!claude_session_saved(&home, &home, "claude", "../etc"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn resume_flags_match_orca_table() {
        assert_eq!(
            resume_command("codex", "abc-123").unwrap(),
            "codex resume abc-123"
        );
        assert_eq!(
            resume_command("opencode", "ses_1").unwrap(),
            "opencode --session ses_1"
        );
        let opencode = resume_command("opencode:akun2", "ses_1").unwrap();
        assert!(
            opencode.starts_with("XDG_CONFIG_HOME=") && opencode.contains("XDG_CACHE_HOME="),
            "profile env missing: {opencode}"
        );
        assert!(
            !opencode.contains("OPENCODE_CONFIG_DIR"),
            "OPENCODE_CONFIG_DIR would override the XDG config path: {opencode}"
        );
        assert!(opencode.ends_with("opencode --standalone --session ses_1"));
        let codex = resume_command("codex:akun2", "s1").unwrap();
        assert!(
            codex.starts_with("CODEX_HOME="),
            "profile env missing: {codex}"
        );
        assert!(codex.ends_with("codex resume s1"));
        assert_eq!(
            resume_command("claude", "u-1").unwrap(),
            "claude --resume u-1"
        );
        assert!(resume_args("copilot", "x").unwrap()[0].starts_with("--resume="));
        // `omp --session` does not exist; a resumed OMP pane must use --resume.
        assert_eq!(
            resume_args("omp", "0199").unwrap(),
            vec!["--resume", "0199"]
        );
    }

    #[test]
    fn parses_profile_suffix_and_rejects_bad_ids() {
        assert_eq!(split_agent("codex:akun2"), Some(("codex", Some("akun2"))));
        assert_eq!(split_agent("codex"), Some(("codex", None)));
        assert!(split_agent("codex:").is_none());
        assert!(split_agent("codex:Akun").is_none());
        assert!(split_agent("codex:a/b").is_none());
        assert!(split_agent("codex:-bad").is_none());
        assert!(split_agent("nope:akun2").is_none());
        assert_eq!(launch_cmd("codex:akun2"), Some("codex"));
        assert_eq!(
            resume_args("codex:akun2", "s1").unwrap(),
            vec!["resume", "s1"]
        );
    }

    #[test]
    fn profiles_inherit_base_args_env_and_share_defaults() {
        let root = std::env::temp_dir().join(format!("omnix-profile-cfg-{}", std::process::id()));
        let dir = root.join(".omnix");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("agents.json"),
            r#"{"codex":{"args":"--fast","env":"A=1"},"codex:akun2":{"args":"-m gpt-5","env":"B=2"}}"#,
        )
        .unwrap();
        let cfg = config_for(&root, "codex:akun2");
        assert_eq!(cfg.arg_list(), vec!["--fast", "-m", "gpt-5"]);
        assert!(cfg.env_list().contains(&("A".into(), "1".into())));
        assert!(cfg.env_list().contains(&("B".into(), "2".into())));
        assert!(cfg.enabled);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn profile_rows_report_only_real_login_isolation() {
        let root = std::env::temp_dir().join(format!("omnix-profile-rows-{}", std::process::id()));
        let dir = root.join(".omnix");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("agents.json"),
            r#"{"codex:akun2":{"label":"Akun 2"},"antigravity:dua":{},"omp:akun2":{}}"#,
        )
        .unwrap();
        let rows = profile_rows(&root);
        let codex = rows
            .iter()
            .find(|row| row["name"] == "codex:akun2")
            .unwrap();
        assert_eq!(codex["label"], "Akun 2");
        assert_eq!(codex["loginEnv"], "CODEX_HOME");
        assert_eq!(codex["isolatesLogin"], true);
        assert_eq!(codex["supportsConfig"], true);
        let agy = rows
            .iter()
            .find(|row| row["name"] == "antigravity:dua")
            .unwrap();
        assert_eq!(agy["label"], "dua");
        assert_eq!(agy["loginEnv"], "AGY_CLI_FORCE_FILE_TOKEN_STORAGE");
        assert_eq!(agy["isolatesLogin"], true);
        assert_eq!(agy["supportsConfig"], true);
        assert!(
            agy["configDir"]
                .as_str()
                .unwrap()
                .ends_with("antigravity/dua"),
            "configDir was {}",
            agy["configDir"]
        );
        let omp = rows.iter().find(|row| row["name"] == "omp:akun2").unwrap();
        assert_eq!(omp["isolatesLogin"], true);
        assert_eq!(omp["supportsConfig"], false);
        assert_eq!(omp["nativeProfile"], true);
        assert_eq!(omp["loginEnv"], serde_json::Value::Null);
        assert!(
            omp["configDir"]
                .as_str()
                .unwrap()
                .ends_with(".omp/profiles/akun2/agent"),
            "configDir was {}",
            omp["configDir"]
        );
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn claude_profile_gets_env_and_rule_symlinks() {
        let base = std::env::temp_dir().join(format!("omnix-profile-link-{}", std::process::id()));
        let home = base.join("home");
        let root = base.join("repo");
        std::fs::create_dir_all(home.join(".claude").join("skills")).unwrap();
        std::fs::create_dir_all(root.join(".omnix")).unwrap();
        std::fs::write(home.join(".claude").join("CLAUDE.md"), "rules\n").unwrap();
        std::fs::write(
            root.join(".omnix").join("agents.json"),
            r#"{"claude:akun2":{"label":"Akun 2"}}"#,
        )
        .unwrap();
        let env = prepare_profile_at(&home, &root, "claude:akun2").unwrap();
        let dir = profile_dir_at(&home, &root, "claude:akun2").unwrap();
        assert_eq!(
            env,
            vec![(
                "CLAUDE_CONFIG_DIR".to_string(),
                dir.to_string_lossy().into_owned()
            )]
        );
        assert!(dir.join("projects").is_dir());
        #[cfg(unix)]
        {
            let skills = std::fs::read_link(dir.join("skills")).unwrap();
            assert_eq!(skills, home.join(".claude").join("skills"));
            let rules = std::fs::read_link(dir.join("CLAUDE.md")).unwrap();
            assert_eq!(rules, home.join(".claude").join("CLAUDE.md"));
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn opencode_profile_moves_each_xdg_root() {
        let base = std::env::temp_dir().join(format!("omnix-profile-oc-{}", std::process::id()));
        let home = base.join("home");
        let root = base.join("repo");
        std::fs::create_dir_all(root.join(".omnix")).unwrap();
        std::fs::write(
            root.join(".omnix").join("agents.json"),
            r#"{"opencode:akun2":{"label":"Akun 2"}}"#,
        )
        .unwrap();
        let env = prepare_profile_at(&home, &root, "opencode:akun2").unwrap();
        let dir = profile_dir_at(&home, &root, "opencode:akun2").unwrap();
        let value = |key: &str| {
            env.iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.clone())
                .unwrap()
        };
        assert!(
            env.iter().all(|(name, _)| name != "OPENCODE_CONFIG_DIR"),
            "OPENCODE_CONFIG_DIR would override the XDG config path"
        );
        assert_eq!(
            value("XDG_CONFIG_HOME"),
            dir.join("config").to_string_lossy()
        );
        assert_eq!(value("XDG_DATA_HOME"), dir.join("data").to_string_lossy());
        assert_eq!(value("XDG_STATE_HOME"), dir.join("state").to_string_lossy());
        assert_eq!(value("XDG_CACHE_HOME"), dir.join("cache").to_string_lossy());
        assert!(dir.join("config").is_dir());
        assert!(dir.join("data").is_dir());
        assert!(dir.join("state").is_dir());
        assert!(dir.join("cache").is_dir());
        assert_eq!(isolation_args("opencode:akun2"), ["--standalone"]);
        assert!(isolation_args("opencode").is_empty());
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn antigravity_profile_moves_gemini_dir() {
        let base = std::env::temp_dir().join(format!("omnix-profile-agy-{}", std::process::id()));
        std::fs::create_dir_all(base.join(".omnix")).unwrap();
        std::fs::write(
            base.join(".omnix").join("agents.json"),
            r#"{"antigravity:akun2":{}}"#,
        )
        .unwrap();
        let dir = profile_dir_at(&base, &base, "antigravity:akun2").unwrap();
        assert_eq!(
            prepare_profile_at(&base, &base, "antigravity:akun2").unwrap(),
            vec![(
                "AGY_CLI_FORCE_FILE_TOKEN_STORAGE".to_string(),
                "1".to_string()
            )],
            "prepare must move the token out of the shared keyring"
        );
        assert!(dir.is_dir(), "prepare must create {}", dir.display());
        assert!(dir.ends_with("antigravity/akun2"));
        assert_eq!(
            profile_isolation_args_at(&base, &base, "antigravity:akun2"),
            vec![
                "--gemini_dir".to_string(),
                dir.to_string_lossy().into_owned()
            ]
        );
        assert!(profile_isolation_args_at(&base, &base, "antigravity").is_empty());
        assert!(profile_isolation_args_at(&base, &base, "codex:akun2").is_empty());
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn omp_profile_uses_the_native_flag() {
        let base = std::env::temp_dir().join(format!("omnix-profile-omp-{}", std::process::id()));
        let home = base.join("home");
        let root = base.join("repo");
        std::fs::create_dir_all(root.join(".omnix")).unwrap();
        std::fs::write(
            root.join(".omnix").join("agents.json"),
            r#"{"omp:akun2":{"label":"Akun 2"}}"#,
        )
        .unwrap();
        let dir = profile_dir_at(&home, &root, "omp:akun2").unwrap();
        assert_eq!(
            dir,
            home.join(".omp")
                .join("profiles")
                .join("akun2")
                .join("agent")
        );
        assert!(isolates_login("omp:akun2"));
        assert!(
            prepare_profile_at(&home, &root, "omp:akun2")
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            profile_isolation_args_at(&home, &root, "omp:akun2"),
            vec!["--profile".to_string(), "akun2".to_string()]
        );
        assert!(profile_isolation_args_at(&home, &root, "omp").is_empty());
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn extra_dirs_cover_per_user_installs() {
        let dirs = extra_dirs();
        assert!(!dirs.is_empty(), "home-based install dirs are searched");
        assert!(
            dirs.iter().any(|d| d.ends_with(".opencode/bin")),
            "opencode ships in ~/.opencode/bin"
        );
    }

    #[test]
    fn config_parses_args_and_env() {
        let cfg = AgentConfig {
            args: "--dangerously-skip-permissions --fast".into(),
            env: "FOO=1 NOPE BAR=two=3 9X=y".into(),
            enabled: true,
            ..Default::default()
        };
        assert_eq!(cfg.arg_list().len(), 2);
        assert_eq!(
            cfg.env_list(),
            vec![
                ("FOO".to_string(), "1".to_string()),
                ("BAR".to_string(), "two=3".to_string())
            ]
        );
    }

    #[test]
    fn rejects_injection_shaped_ids() {
        assert!(resume_args("codex", "-rf /").is_err());
        assert!(resume_args("codex", "a\nb").is_err());
        assert!(resume_args("codex", "").is_err());
    }

    #[test]
    fn session_ids_are_generated_in_process_as_uuid_v4() {
        let first = new_session_id();
        let second = new_session_id();
        assert_ne!(first, second);
        let parts: Vec<&str> = first.split('-').collect();
        assert_eq!(
            parts.iter().map(|p| p.len()).collect::<Vec<_>>(),
            vec![8, 4, 4, 4, 12]
        );
        assert!(first.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
        assert_eq!(&first[14..15], "4", "version: {first}");
        assert!(
            matches!(&first[19..20], "8" | "9" | "a" | "b"),
            "variant: {first}"
        );
        assert_eq!(
            new_session_args("claude", &first),
            vec!["--session-id".to_string(), first.clone()]
        );
        assert!(new_session_args("codex", &first).is_empty());
        assert_eq!(
            extract_session_id("session id: abc-123").as_deref(),
            Some("abc-123")
        );
        assert!(extract_session_id("no id here").is_none());
    }

    #[test]
    fn extra_args_follow_each_cli_table() {
        let opts = LaunchOptions {
            model: Some("gpt-5".into()),
            effort: Some("high".into()),
            mode: None,
            prompt: None,
        };
        assert_eq!(
            extra_args("codex", &opts).unwrap(),
            vec!["-m", "gpt-5", "-c", "model_reasoning_effort=high"]
        );
        let antigravity = LaunchOptions {
            model: Some("gpt-5".into()),
            effort: Some("high".into()),
            mode: Some("edit".into()),
            prompt: None,
        };
        assert_eq!(
            extra_args("antigravity", &antigravity).unwrap(),
            vec![
                "--model",
                "gpt-5",
                "--effort",
                "high",
                "--mode",
                "accept-edits"
            ]
        );
        let agy_full = LaunchOptions {
            mode: Some("full".into()),
            ..Default::default()
        };
        assert_eq!(
            extra_args("antigravity", &agy_full).unwrap(),
            vec!["--mode", "auto"]
        );
        let claude = LaunchOptions {
            model: Some("gpt-5".into()),
            ..Default::default()
        };
        assert_eq!(
            extra_args("claude", &claude).unwrap(),
            vec!["--model", "gpt-5"]
        );
        assert_eq!(
            extra_args("claude", &opts).unwrap(),
            vec!["--model", "gpt-5", "--effort", "high"]
        );
        let claude_mode = LaunchOptions {
            effort: Some("medium".into()),
            mode: Some("edit".into()),
            ..Default::default()
        };
        assert_eq!(
            extra_args("claude", &claude_mode).unwrap(),
            vec!["--effort", "medium", "--permission-mode", "acceptEdits"]
        );
        assert_eq!(
            extra_args(
                "claude",
                &LaunchOptions {
                    mode: Some("full".into()),
                    ..Default::default()
                }
            )
            .unwrap(),
            vec!["--permission-mode", "bypassPermissions"]
        );
        assert!(
            extra_args("opencode", &antigravity).is_err(),
            "opencode has no mode flag"
        );
    }

    #[test]
    fn headless_args_use_each_cli_print_mode() {
        let opts = LaunchOptions::default();
        assert_eq!(
            headless_args("codex", &opts, "do it").unwrap(),
            vec![
                "exec",
                "--dangerously-bypass-approvals-and-sandbox",
                "do it"
            ]
        );
        assert_eq!(
            headless_args("antigravity", &opts, "do it").unwrap(),
            vec![
                "-p",
                "do it",
                "--dangerously-skip-permissions",
                "--output-format",
                "text"
            ]
        );
        assert_eq!(
            headless_args("opencode", &opts, "do it").unwrap(),
            vec!["run", "do it"]
        );
        assert_eq!(
            headless_args("claude", &opts, "do it").unwrap(),
            vec![
                "-p",
                "do it",
                "--permission-mode",
                "acceptEdits",
                "--allowedTools",
                "Bash(omnix handoff report *)",
            ]
        );
        assert_eq!(
            headless_args("opencode:akun2", &opts, "do it").unwrap(),
            vec!["--standalone", "run", "do it"]
        );
        assert_eq!(
            login_parts("opencode:akun2").unwrap(),
            (vec!["auth".to_string(), "login".to_string()], false)
        );
        assert_eq!(
            login_parts("omp:akun2").unwrap(),
            (vec!["login".to_string()], false)
        );
        assert_eq!(
            headless_args("omp:akun2", &opts, "do it").unwrap(),
            ["--profile", "akun2", "-p", "do it"]
        );
        assert!(headless_args("codex", &opts, " ").is_err());
    }

    #[test]
    fn opencode_takes_the_first_turn_as_argv() {
        let opts = LaunchOptions {
            prompt: Some("Plan the retry cap".into()),
            ..Default::default()
        };
        assert_eq!(
            extra_args("opencode", &opts).unwrap(),
            vec!["--prompt", "Plan the retry cap"]
        );
        assert_eq!(
            extra_args("opencode2", &opts).unwrap(),
            vec!["--prompt", "Plan the retry cap"]
        );
        assert!(extra_args("codex", &opts).is_err());
        let long = LaunchOptions {
            prompt: Some("x".repeat(20001)),
            ..Default::default()
        };
        assert!(extra_args("opencode", &long).is_err());
    }

    #[test]
    fn extra_args_reject_flag_shaped_values() {
        let bad = LaunchOptions {
            model: Some("--sandbox".into()),
            ..Default::default()
        };
        assert!(extra_args("codex", &bad).is_err());
        let bad = LaunchOptions {
            effort: Some("turbo".into()),
            ..Default::default()
        };
        assert!(extra_args("codex", &bad).is_err());
    }

    #[test]
    fn opencode_model_is_passed_through_the_content_config() {
        assert_eq!(
            model_env("opencode", Some("9router/oc/model")),
            vec![(
                "OPENCODE_CONFIG_CONTENT".to_string(),
                r#"{"model":"9router/oc/model"}"#.to_string()
            )]
        );
        assert_eq!(
            model_env("opencode2:work", Some("9router/oc/model")),
            model_env("opencode", Some("9router/oc/model"))
        );
        assert!(model_env("claude", Some("sonnet")).is_empty());
        assert!(model_env("opencode", None).is_empty());
        assert!(model_env("opencode", Some("  ")).is_empty());
    }
}
