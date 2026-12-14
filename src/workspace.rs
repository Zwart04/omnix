use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct State {
    #[serde(default)]
    pub workspaces: BTreeMap<String, Workspace>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub path: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub sleeping: bool,
    #[serde(default)]
    pub slept_at: Option<u64>,
    #[serde(default)]
    pub sessions: Vec<Session>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub pane_key: String,
    pub agent: String,
    pub session_id: String,
    pub cwd: String,
    pub resume_command: String,
    pub saved_at: u64,
}

fn state_path(root: &Path) -> PathBuf {
    root.join(".omnix").join("workspaces.json")
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Serialize the entire read-modify-rename transaction, including across GUI/CLI processes.
pub(crate) fn lock_store(path: &Path) -> Result<fs::File> {
    fs::create_dir_all(path.parent().context("missing store directory")?)?;
    let file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))?;
    fs2::FileExt::lock_exclusive(&file)?;
    Ok(file)
}

fn load(root: &Path) -> Result<State> {
    let path = state_path(root);
    match fs::read(&path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).with_context(|| format!("read {}", path.display()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e.into()),
    }
}

fn save(root: &Path, state: &State) -> Result<()> {
    let path = state_path(root);
    fs::create_dir_all(path.parent().unwrap())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(state)?)?;
    fs::rename(tmp, path)?;
    Ok(())
}

pub fn current_branch(path: &Path) -> Option<String> {
    let out = crate::syscmd::command("git")
        .args(["-C", path.to_str()?, "rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .ok()?;
    let branch = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (!branch.is_empty() && branch != "HEAD").then_some(branch)
}

fn canonical(path: &Path) -> Result<PathBuf> {
    Ok(path.canonicalize().unwrap_or_else(|_| path.to_path_buf()))
}

pub fn get_or_create<'a>(state: &'a mut State, path: &Path) -> Result<&'a mut Workspace> {
    let path = canonical(path)?;
    let key = path.to_string_lossy().to_string();
    Ok(match state.workspaces.entry(key.clone()) {
        std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
        std::collections::btree_map::Entry::Vacant(entry) => entry.insert(Workspace {
            path: key,
            branch: current_branch(&path),
            sleeping: false,
            slept_at: None,
            sessions: Vec::new(),
        }),
    })
}

pub fn track(
    root: &Path,
    workspace: &Path,
    agent: &str,
    session_id: &str,
    cwd: &Path,
    pane_key: &str,
) -> Result<Session> {
    let resume_command = super::agent::resume_command(agent, session_id)?;
    let _lock = lock_store(&state_path(root))?;
    let mut state = load(root)?;
    let ws = get_or_create(&mut state, workspace)?;
    let record = Session {
        pane_key: pane_key.into(),
        agent: agent.into(),
        session_id: session_id.into(),
        cwd: cwd.to_string_lossy().to_string(),
        resume_command,
        saved_at: now(),
    };
    // A pane key names a process, not a conversation; it can change when
    // resuming or be reused by a different session after restarting Omnix.
    ws.sessions.retain(|s| {
        s.agent != record.agent || s.session_id != record.session_id || s.cwd != record.cwd
    });
    ws.sessions.push(record.clone());
    save(root, &state)?;
    Ok(record)
}

#[cfg(any(feature = "gui", test))]
/// Forget the sidebar resume record only. OpenCode's two launchers share session IDs.
pub fn forget(root: &Path, agent: &str, id: &str, cwd: &str) -> Result<()> {
    fn alias(name: &str) -> (&str, Option<&str>) {
        let (base, profile) = name
            .split_once(':')
            .map_or((name, None), |(b, p)| (b, Some(p)));
        (
            if base == "opencode2" {
                "opencode"
            } else {
                base
            },
            profile,
        )
    }
    let _lock = lock_store(&state_path(root))?;
    let mut state = load(root)?;
    for ws in state.workspaces.values_mut() {
        ws.sessions.retain(|s| {
            !(alias(&s.agent) == alias(agent)
                && s.session_id == id
                && Path::new(&s.cwd) == Path::new(cwd))
        });
    }
    save(root, &state)
}

pub fn sleep(root: &Path, workspace: &Path) -> Result<Workspace> {
    let _lock = lock_store(&state_path(root))?;
    let mut state = load(root)?;
    let ws = get_or_create(&mut state, workspace)?;
    ws.sleeping = true;
    ws.slept_at = Some(now());
    let out = ws.clone();
    save(root, &state)?;
    Ok(out)
}

/// Human-readable session list, used by the CLI only.
pub fn describe(ws: &Workspace) {
    for session in &ws.sessions {
        println!(
            "{}  {}  {}\n  cd {}\n  {}",
            session.pane_key,
            session.agent,
            session.session_id,
            session.cwd,
            session.resume_command
        );
    }
}

pub fn wake(root: &Path, workspace: &Path, run: bool) -> Result<Workspace> {
    let _lock = lock_store(&state_path(root))?;
    let mut state = load(root)?;
    let ws = get_or_create(&mut state, workspace)?;
    if ws.sessions.is_empty() {
        bail!("no agent sessions recorded for {}", ws.path);
    }
    if run {
        for session in &ws.sessions {
            let child =
                super::agent::spawn(&session.agent, Some(&session.session_id), &session.cwd)
                    .with_context(|| format!("resume {} in {}", session.agent, session.cwd))?;
            println!("  -> pid {}", child.id());
            drop(child);
        }
    }
    ws.sleeping = false;
    ws.slept_at = None;
    let out = ws.clone();
    save(root, &state)?;
    Ok(out)
}

pub fn list(root: &Path) -> Result<Vec<Workspace>> {
    Ok(load(root)?.workspaces.into_values().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_dir() -> crate::control::TestDir {
        crate::control::TestDir::new("omnix-ws")
    }

    #[test]
    fn forgetting_removes_alias_not_another_profile_or_folder() {
        let root = temp_dir();
        let other = root.join("other");
        for (agent, cwd) in [
            ("opencode", root.as_path()),
            ("opencode2", root.as_path()),
            ("opencode:other", root.as_path()),
            ("opencode", other.as_path()),
        ] {
            track(&root, &root, agent, "ses_target", cwd, "pane").unwrap();
        }
        forget(&root, "opencode", "ses_target", root.to_str().unwrap()).unwrap();
        let rows = &list(&root).unwrap()[0].sessions;
        assert_eq!(rows.len(), 2);
        assert!(
            rows.iter()
                .all(|s| s.agent == "opencode:other" || Path::new(&s.cwd) == other)
        );
    }

    #[test]
    fn simultaneous_tracks_keep_both_conversations() {
        let dir = temp_dir();
        std::thread::scope(|scope| {
            for id in ["first", "second"] {
                let root = &dir;
                scope.spawn(move || track(root, root, "codex", id, root, "pane").unwrap());
            }
        });
        assert_eq!(list(&dir).unwrap()[0].sessions.len(), 2);
        let path = state_path(&dir);
        fs::write(&path, "{").unwrap();
        assert!(sleep(&dir, &dir).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
    }

    #[test]
    fn sleep_then_resume_keeps_session_and_clears_sleep() {
        let dir = temp_dir();
        let ws = dir.join("repo");
        fs::create_dir_all(&ws).unwrap();
        let record = track(&dir, &ws, "codex", "sess-9", &ws, "tab:1").unwrap();
        assert_eq!(record.resume_command, "codex resume sess-9");

        let slept = sleep(&dir, &ws).unwrap();
        assert!(slept.sleeping);
        assert_eq!(slept.sessions.len(), 1);

        let woke = wake(&dir, &ws, false).unwrap();
        assert!(!woke.sleeping);
        assert_eq!(woke.sessions[0].session_id, "sess-9");

        let raw = fs::read_to_string(dir.join(".omnix/workspaces.json")).unwrap();
        assert!(raw.contains("sess-9"));
    }

    #[test]
    fn resume_records_follow_the_conversation_not_the_pane() {
        let dir = temp_dir();
        let ws = dir.join("repo");
        fs::create_dir_all(&ws).unwrap();
        track(&dir, &ws, "opencode", "ses_one", &ws, "tab:1").unwrap();
        track(&dir, &ws, "opencode", "ses_two", &ws, "tab:1").unwrap();
        track(&dir, &ws, "opencode", "ses_one", &ws, "resume:3").unwrap();
        let state = list(&dir).unwrap();
        let sessions = &state[0].sessions;
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, "ses_two");
        assert_eq!(sessions[1].session_id, "ses_one");
        assert_eq!(sessions[1].pane_key, "resume:3");
    }

    #[test]
    fn state_file_survives_hand_edit_missing_fields() {
        let dir = temp_dir();
        fs::create_dir_all(dir.join(".omnix")).unwrap();
        let mut f = fs::File::create(dir.join(".omnix/workspaces.json")).unwrap();
        writeln!(f, r#"{{"workspaces":{{"/x":{{"path":"/x"}}}}}}"#).unwrap();
        let state = load(&dir).unwrap();
        assert_eq!(state.workspaces.len(), 1);
        assert!(state.workspaces["/x"].sessions.is_empty());
    }
}
