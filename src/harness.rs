use anyhow::Result;
use std::path::{Path, PathBuf};

pub const GUIDE: &str = include_str!("../harness/AGENT.md");
pub const ENV: &str = "OMNIX_HARNESS_GUIDE";
pub const REMINDER: &str = "Read and follow the file named by OMNIX_HARNESS_GUIDE before working. Stay in your assigned worktree and paths; report checks and blockers.";

pub fn guide_path(root: &Path) -> Result<PathBuf> {
    Ok(std::path::absolute(root)?
        .join(".omnix")
        .join("agent-guide.md"))
}

fn ensure_real_dir(path: &Path) -> Result<()> {
    std::fs::create_dir_all(path)?;
    anyhow::ensure!(
        std::fs::symlink_metadata(path)?.is_dir(),
        "expected an Omnix directory, not a link: {}",
        path.display()
    );
    Ok(())
}

fn install(path: &Path) -> Result<()> {
    let dir = path.parent().unwrap();
    ensure_real_dir(dir)?;
    if std::fs::read_to_string(path).ok().as_deref() != Some(GUIDE) {
        // Publish atomically for parallel launches; don't truncate through links.
        let tmp = dir.join(format!(".guide-{}.tmp", crate::agent::new_session_id()));
        let mut file = std::fs::File::create_new(&tmp)?;
        std::io::Write::write_all(&mut file, GUIDE.as_bytes())?;
        drop(file);
        if let Err(err) = std::fs::rename(&tmp, path) {
            let _ = std::fs::remove_file(tmp);
            return Err(err.into());
        }
    }
    Ok(())
}

pub fn install_guide(root: &Path) -> Result<PathBuf> {
    let path = guide_path(root)?;
    install(&path)?;
    Ok(path)
}

pub fn has_flag(argv: &[String], flag: &str) -> bool {
    argv.iter()
        .any(|a| a == flag || a.strip_prefix(flag).is_some_and(|v| v.starts_with('=')))
}

/// Only use native mechanisms that don't require editing user configuration.
pub fn args(root: &Path, agent: &str, argv: &[String]) -> Result<Vec<String>> {
    let guide = install_guide(root)?;
    Ok(match crate::agent::base_agent(agent) {
        "claude"
            if !has_flag(argv, "--append-system-prompt")
                && !has_flag(argv, "--append-system-prompt-file") =>
        {
            vec!["--append-system-prompt".into(), GUIDE.into()]
        }
        "codex"
            if !argv.iter().any(|a| {
                a.contains("developer_instructions") || a.contains("model_instructions_file")
            }) =>
        {
            vec![
                "-c".into(),
                format!("developer_instructions={}", serde_json::to_string(GUIDE)?),
            ]
        }
        "antigravity" | "omp" => {
            // OMP loads AGENTS.md from --add-dir. Unlike --append-system-prompt,
            // this does not displace the user's discovered APPEND_SYSTEM.md.
            let dir = guide.with_extension("");
            install(&dir.join("AGENTS.md"))?;
            if crate::agent::base_agent(agent) == "antigravity" {
                install(&dir.join("GEMINI.md"))?;
            }
            vec!["--add-dir".into(), dir.to_string_lossy().into_owned()]
        }
        _ => vec![],
    })
}

/// Give print-mode workers the actual rules in their existing turn. No TUI
/// settings, read-tool approval or guessed agent-specific config needed.
pub fn headless_command(
    bin: &Path,
    root: &Path,
    agent: &str,
    launch: &crate::agent::LaunchOptions,
    task: &str,
) -> Result<std::process::Command> {
    let argv = crate::agent::headless_args_at(root, agent, launch, task, true)?;
    let mut cmd = crate::syscmd::command(bin);
    cmd.args(argv).env(ENV, install_guide(root)?);
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headless_workers_receive_rules_and_task_as_one_argument() {
        let dir =
            std::env::temp_dir().join(format!("omnix rules {}", crate::agent::new_session_id()));
        for agent in [
            "claude",
            "codex",
            "antigravity",
            "opencode",
            "opencode2",
            "omp:worker",
        ] {
            let cmd = headless_command(
                Path::new("unused"),
                &dir,
                agent,
                &Default::default(),
                "Task: inspect $HOME",
            )
            .unwrap();
            let args: Vec<_> = cmd.get_args().map(|a| a.to_str().unwrap()).collect();
            assert_eq!(
                args.iter()
                    .filter(|a| a.contains(GUIDE) && a.ends_with("Task: inspect $HOME"))
                    .count(),
                1,
                "{agent}"
            );
            let (_, path) = cmd.get_envs().find(|(k, _)| *k == ENV).unwrap();
            assert_eq!(std::fs::read_to_string(path.unwrap()).unwrap(), GUIDE);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
