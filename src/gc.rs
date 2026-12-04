//! Deliberately invoked cleanup. Nothing here runs on a timer: `omnix gc` or
//! the GUI preview button calls `run` once and exits.

use anyhow::Result;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::handoff;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn git(repo: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn merged(repo: &Path, branch: &str, base: &str) -> bool {
    git(repo, &["branch", "--merged", base])
        .map(|text| {
            text.lines()
                .map(|line| line.trim().trim_start_matches("* ").trim())
                .any(|line| line == branch)
        })
        .unwrap_or(false)
}

/// A branch that never moved since the worktree was made is "merged" to git
/// (it points at its base) but holds no finished work: the agent may have only
/// just started. Its reflog has a single "Created from" entry.
fn has_own_commits(repo: &Path, branch: &str) -> bool {
    git(
        repo,
        &[
            "reflog",
            "show",
            "--format=%H",
            &format!("refs/heads/{branch}"),
        ],
    )
    .map(|text| text.lines().filter(|line| !line.trim().is_empty()).count() > 1)
    // No reflog to read: fall back to the merge check alone.
    .unwrap_or(true)
}

/// True while something still works in this handoff: its detached worker or
/// agent process, or an open Omnix pane in its worktree. Cleanup must never
/// stop a live agent or pull its folder away.
fn in_use(record: &handoff::Handoff) -> bool {
    let proc_alive = |pid: Option<u32>, started: Option<u64>, exe: Option<&str>| {
        pid.filter(|pid| *pid != 0 && *pid != std::process::id())
            .map(|pid| crate::procs::alive_and_ours(pid, started, exe))
            .unwrap_or(false)
    };
    if proc_alive(record.pid, record.pid_started, record.pid_exe.as_deref())
        || proc_alive(
            record.worker_pid,
            record.worker_started,
            record.worker_exe.as_deref(),
        )
    {
        return true;
    }
    // panes.json is only the truth while the window that wrote it is alive.
    let run = crate::control::runtime_dir();
    if crate::control::read_control(&run).is_none() {
        return false;
    }
    let worktree = Path::new(&record.worktree);
    crate::control::read_panes(&run).iter().any(|pane| {
        let open = pane.get("exitCode").map(Value::is_null).unwrap_or(true);
        let named = pane.get("handoff").and_then(Value::as_str) == Some(record.name.as_str());
        let inside = pane
            .get("cwd")
            .and_then(Value::as_str)
            .map(|cwd| !record.worktree.is_empty() && Path::new(cwd).starts_with(worktree))
            .unwrap_or(false);
        open && (named || inside)
    })
}

fn archive_old(record: &mut handoff::Handoff, cutoff: u64, actions: &mut Vec<String>) -> bool {
    let mut changed = false;
    for kind in ["brief", "report"] {
        let path = match kind {
            "brief" => PathBuf::from(&record.brief),
            _ => match &record.report {
                Some(path) => PathBuf::from(path),
                None => continue,
            },
        };
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(now());
        if modified > cutoff {
            continue;
        }
        let archive = PathBuf::from(&record.repo).join(".omnix").join("archive");
        let target = archive.join(path.file_name().unwrap_or_default());
        if std::fs::create_dir_all(&archive).is_err() {
            continue;
        }
        if std::fs::rename(&path, &target).is_err() {
            continue;
        }
        actions.push(format!("archive {}", target.display()));
        if kind == "brief" {
            record.brief = target.to_string_lossy().into_owned();
        } else {
            record.report = Some(target.to_string_lossy().into_owned());
        }
        changed = true;
    }
    changed
}

/// `dry` returns the same action list without touching disk, the process
/// table, or the git index.
pub fn run(_root: &Path, dry: bool) -> Result<Value> {
    let mut actions = Vec::new();
    for gone in handoff::missing_index_entries() {
        actions.push(format!("forget {} (record file is gone)", gone.display()));
        if !dry {
            handoff::forget(&gone)?;
        }
    }
    let records = handoff::list_all();

    for mut record in records.iter().cloned() {
        if record.closed {
            let cutoff = now().saturating_sub(30 * 86_400);
            if archive_old(&mut record, cutoff, &mut actions) && !dry {
                handoff::save(&record)?;
            }
            continue;
        }
        if handoff::prune_orphans(std::slice::from_ref(&record)).len() == 1 {
            if dry {
                actions.push(format!("forget {} (repo is gone)", record.name));
            } else {
                handoff::forget(Path::new(&handoff::record_path(&record)))?;
                actions.push(format!("forget {} (repo is gone)", record.name));
            }
            continue;
        }
        let repo = PathBuf::from(&record.repo);
        if merged(&repo, &record.branch, &record.base) {
            if !has_own_commits(&repo, &record.branch) {
                actions.push(format!(
                    "keep {} ({} has no commits of its own yet)",
                    record.name, record.branch
                ));
                continue;
            }
            if in_use(&record) {
                actions.push(format!(
                    "keep {} (an agent is still working in it)",
                    record.name
                ));
                continue;
            }
            if dry {
                actions.push(format!(
                    "close {} ({} is merged)",
                    record.name, record.branch
                ));
            } else {
                match handoff::close(&record.name) {
                    Ok(done) => actions.push(format!("closed {}", done.name)),
                    Err(err) => actions.push(format!("skip {}: {err:#}", record.name)),
                }
            }
        }
    }

    // The browser is shared, so only stop it when no Omnix window owns it.
    if crate::control::read_control(&crate::control::runtime_dir()).is_none() {
        if let Some((pid, _port)) = crate::browser::running() {
            if dry {
                actions.push(format!("stop Lightpanda pid {pid}"));
            } else if crate::browser::stop(None, true).is_ok() {
                actions.push(format!("stopped Lightpanda pid {pid}"));
            }
        }
    }

    actions.extend(crate::preview::prune(_root, dry));

    if !dry {
        let db = _root.join(".omnix").join("history.sqlite");
        if db.exists() {
            if let Ok(mut conn) = crate::history::open(&db) {
                if let Ok(report) = crate::sources::scan(&mut conn, _root) {
                    if report.pruned > 0 {
                        actions.push(format!("pruned {} missing transcript(s)", report.pruned));
                    }
                }
            }
        }
    }

    Ok(json!({ "dryRun": dry, "actions": actions }))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo(PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn run(repo: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false);
        assert!(ok, "git {args:?} failed");
    }

    #[test]
    fn a_branch_without_its_own_commits_is_not_finished_work() {
        let dir = std::env::temp_dir().join(format!(
            "omnix-gc-{}-{}",
            std::process::id(),
            crate::agent::new_session_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let repo = Repo(dir);
        run(&repo.0, &["init", "-q", "-b", "main"]);
        run(&repo.0, &["commit", "-q", "--allow-empty", "-m", "base"]);
        run(&repo.0, &["branch", "kerja/baru"]);
        // Fresh branch: git calls it merged, but nothing was done on it.
        assert!(merged(&repo.0, "kerja/baru", "main"));
        assert!(!has_own_commits(&repo.0, "kerja/baru"));
        run(&repo.0, &["checkout", "-q", "kerja/baru"]);
        run(&repo.0, &["commit", "-q", "--allow-empty", "-m", "work"]);
        run(&repo.0, &["checkout", "-q", "main"]);
        run(&repo.0, &["merge", "-q", "--ff-only", "kerja/baru"]);
        assert!(merged(&repo.0, "kerja/baru", "main"));
        assert!(has_own_commits(&repo.0, "kerja/baru"));
    }
}
