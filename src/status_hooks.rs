//! Agent status straight from the agent, like Orca's hooks.
//!
//! Guessing from PTY output marks a pane `working` while the user only types,
//! and cannot tell "asking for permission" from "printing a question". Claude
//! and Codex can run a command on their own events, so each agent pane gets
//! `OMNIX_STATUS_FILE` in its env and the CLI writes its state there. The hooks
//! ride on this launch only (`--settings` for Claude, `-c notify` for Codex):
//! the user's own config files are never edited, and a run outside Omnix has
//! no `OMNIX_STATUS_FILE`, so every hook is a no-op there.

use std::path::{Path, PathBuf};

pub const ENV_FILE: &str = "OMNIX_STATUS_FILE";
pub const ENV_PANE: &str = "OMNIX_PANE_KEY";

/// One state word per write; the GUI reads it on its 1 s tick.
fn write_state(state: &str) -> String {
    format!(
        "[ -n \"${{{ENV_FILE}-}}\" ] && printf '%s\\n' {state} > \"${{{ENV_FILE}}}\" 2>/dev/null; :"
    )
}

/// Claude's Notification hook covers both "needs permission" and "waiting
/// for your input"; the payload's type says which.
fn notification_state() -> String {
    format!(
        "p=$(cat 2>/dev/null); [ -n \"${{{ENV_FILE}-}}\" ] || exit 0; case \"$p\" in \
         *permission_prompt*|*elicitation*|*'needs your permission'*) s=approval ;; \
         *idle_prompt*|*'waiting for your input'*) s=done ;; *) exit 0 ;; esac; \
         printf '%s\\n' \"$s\" > \"${{{ENV_FILE}}}\" 2>/dev/null; :"
    )
}

fn claude_hook(command: String) -> serde_json::Value {
    serde_json::json!([{ "hooks": [{ "type": "command", "command": command, "timeout": 5 }] }])
}

pub fn claude_settings() -> serde_json::Value {
    serde_json::json!({
        "hooks": {
            "SessionStart": claude_hook(write_state("idle")),
            "UserPromptSubmit": claude_hook(write_state("working")),
            "PreToolUse": claude_hook(write_state("working")),
            "PostToolUse": claude_hook(write_state("working")),
            "PermissionRequest": claude_hook(write_state("approval")),
            "Notification": claude_hook(notification_state()),
            "Stop": claude_hook(write_state("done")),
        }
    })
}

/// The settings file Claude loads with `--settings`. Rewritten only when its
/// text changes, so concurrent launches never read a half-written file.
pub fn claude_settings_file(dir: &Path) -> Option<PathBuf> {
    let path = dir.join("claude-status-hooks.json");
    let body = serde_json::to_string_pretty(&claude_settings()).ok()?;
    if std::fs::read_to_string(&path).ok().as_deref() != Some(body.as_str()) {
        std::fs::create_dir_all(dir).ok()?;
        let tmp = dir.join(format!("claude-status-hooks.{}.tmp", std::process::id()));
        std::fs::write(&tmp, &body).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
    }
    Some(path)
}

/// Codex calls `notify` when a turn completes. Only set it when the user has
/// no `notify` of their own: `-c` would replace theirs.
pub fn codex_notify_arg(codex_home: &Path) -> Option<String> {
    let config = std::fs::read_to_string(codex_home.join("config.toml")).unwrap_or_default();
    let has_own = config.lines().any(|line| {
        let line = line.trim_start();
        line.starts_with("notify") && line[6..].trim_start().starts_with('=')
    });
    if has_own {
        return None;
    }
    // A JSON array of strings is also a valid TOML array of basic strings.
    let argv =
        serde_json::to_string(&["/bin/sh", "-c", &write_state("done"), "omnix-notify"]).ok()?;
    Some(format!("notify={argv}"))
}

/// Where one pane's state lands: a file per pane under the run folder.
pub fn status_file(run_dir: &Path, pane_key: &str) -> PathBuf {
    let safe: String = pane_key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    run_dir.join("status").join(format!("{safe}.state"))
}

/// The state word a hook wrote, if it is one Omnix knows.
pub fn read_state(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let word = text.trim();
    matches!(word, "idle" | "working" | "approval" | "done").then(|| word.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn run_hook(command: &str, file: &Path, stdin: &str) -> Option<String> {
        use std::io::Write;
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg(command)
            .env(ENV_FILE, file)
            .stdin(std::process::Stdio::piped())
            .spawn()
            .ok()?;
        child.stdin.take()?.write_all(stdin.as_bytes()).ok()?;
        child.wait().ok()?;
        read_state(file)
    }

    #[test]
    fn claude_hooks_write_the_state_of_each_event() {
        let dir = std::env::temp_dir().join(format!(
            "omnix-hooks-{}-{}",
            std::process::id(),
            crate::agent::new_session_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("pane.state");
        let settings = claude_settings();
        let hook = |event: &str| {
            settings["hooks"][event][0]["hooks"][0]["command"]
                .as_str()
                .unwrap()
                .to_string()
        };
        assert_eq!(
            run_hook(&hook("UserPromptSubmit"), &file, "{}").as_deref(),
            Some("working")
        );
        assert_eq!(
            run_hook(&hook("Stop"), &file, "{}").as_deref(),
            Some("done")
        );
        let ask = r#"{"hook_event_name":"Notification","notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"}"#;
        assert_eq!(
            run_hook(&hook("Notification"), &file, ask).as_deref(),
            Some("approval")
        );
        let idle = r#"{"hook_event_name":"Notification","notification_type":"idle_prompt","message":"Claude is waiting for your input"}"#;
        assert_eq!(
            run_hook(&hook("Notification"), &file, idle).as_deref(),
            Some("done")
        );
        // Outside Omnix the hook must do nothing and still succeed.
        let ok = Command::new("/bin/sh")
            .arg("-c")
            .arg(hook("Stop"))
            .env_remove(ENV_FILE)
            .status()
            .unwrap();
        assert!(ok.success());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn codex_notify_respects_a_user_notify() {
        let dir = std::env::temp_dir().join(format!(
            "omnix-codex-notify-{}-{}",
            std::process::id(),
            crate::agent::new_session_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let arg = codex_notify_arg(&dir).unwrap();
        assert!(arg.starts_with("notify=[\"/bin/sh\""));
        let parsed: toml::Value = toml::from_str(&arg).unwrap();
        let script = parsed["notify"][2].as_str().unwrap().to_string();
        let file = dir.join("pane.state");
        let status = Command::new("/bin/sh")
            .arg("-c")
            .arg(&script)
            .arg("omnix-notify")
            .arg(r#"{"type":"agent-turn-complete"}"#)
            .env(ENV_FILE, &file)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(read_state(&file).as_deref(), Some("done"));
        std::fs::write(dir.join("config.toml"), "model = \"x\"\nnotify = [\"x\"]\n").unwrap();
        assert!(codex_notify_arg(&dir).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Live check helper: `OMNIX_HOOK_DUMP=<dir> cargo test dump_claude_settings -- --ignored`.
    #[test]
    #[ignore]
    fn dump_claude_settings() {
        let dir = std::env::var_os("OMNIX_HOOK_DUMP").expect("set OMNIX_HOOK_DUMP");
        claude_settings_file(Path::new(&dir)).unwrap();
    }

    #[test]
    fn status_files_are_one_safe_name_per_pane() {
        let path = status_file(Path::new("/run"), "agent:claude:17");
        assert_eq!(path, PathBuf::from("/run/status/agent_claude_17.state"));
    }
}
