//! External commands that must never flash a console window.
//!
//! The Windows build uses the GUI subsystem, so every console child (git,
//! PowerShell, tasklist, cargo, openers) would otherwise open a visible
//! console. `command` is the one constructor to use for helper processes.
//! The terminal pane keeps using portable-pty/ConPTY, which owns its console.

use std::ffi::OsStr;
use std::process::Command;

#[allow(unused_mut)]
pub fn command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

#[cfg(feature = "gui")]
pub(crate) use output::{End, capture, spawn};

#[cfg(feature = "gui")]
mod output {
    use anyhow::{Result, anyhow};
    use std::io::{self, Read};
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    pub(crate) fn spawn(command: &mut Command) -> io::Result<Child> {
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
    }

    pub(crate) enum End {
        Exited(ExitStatus),
        OutputLimit,
        TimeLimit,
    }

    pub(crate) struct Capture {
        pub(crate) stdout: Vec<u8>,
        pub(crate) stderr: Vec<u8>,
        pub(crate) end: End,
    }

    impl Capture {
        pub(crate) fn failure(&self, command: &str) -> anyhow::Error {
            match self.end {
                End::Exited(status) => {
                    let diagnostic = String::from_utf8_lossy(&self.stderr);
                    let diagnostic = diagnostic.trim();
                    if diagnostic.is_empty() {
                        anyhow!("{command} failed ({status})")
                    } else {
                        anyhow!("{command} failed: {diagnostic}")
                    }
                }
                End::OutputLimit => anyhow!("{command} exceeded its output limit"),
                End::TimeLimit => anyhow!("{command} timed out"),
            }
        }
    }

    // Keep partial stdout available on timeout without waiting on a pipe that
    // another process might still hold open. Record limits count NUL fields.
    pub(crate) fn capture(
        mut child: Child,
        timeout: Duration,
        bytes: usize,
        records: Option<usize>,
    ) -> Result<Capture> {
        let deadline = Instant::now() + timeout;
        let output = Arc::new(Mutex::new(Some(Vec::new())));
        let buffer = Arc::clone(&output);
        let mut stdout = child.stdout.take().unwrap();
        let mut reader = Some(std::thread::spawn(move || -> io::Result<bool> {
            let mut chunk = [0; 8192];
            let mut remaining = bytes;
            let mut records = records;
            loop {
                let read_len = chunk.len().min(remaining.saturating_add(1));
                let n = match stdout.read(&mut chunk[..read_len]) {
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    read => read?,
                };
                if n == 0 {
                    return Ok(false);
                }
                let mut keep = n.min(remaining);
                if let Some(records) = &mut records {
                    for (i, &byte) in chunk[..keep].iter().enumerate() {
                        if *records == 0 {
                            keep = i;
                            break;
                        }
                        *records -= usize::from(byte == 0);
                    }
                }
                let mut buffer = buffer.lock().unwrap();
                let Some(buffer) = buffer.as_mut() else {
                    return Ok(true);
                };
                buffer.extend_from_slice(&chunk[..keep]);
                if keep < n {
                    return Ok(true);
                }
                remaining -= keep;
            }
        }));
        let stderr = child.stderr.take().unwrap();
        let diagnostics = std::thread::spawn(move || -> io::Result<Vec<u8>> {
            let mut stderr = stderr.take(4096);
            let mut diagnostic = Vec::new();
            stderr.read_to_end(&mut diagnostic)?;
            io::copy(&mut stderr.into_inner(), &mut io::sink())?;
            Ok(diagnostic)
        });

        let end: Result<End> = (|| loop {
            if reader.as_ref().is_some_and(|reader| reader.is_finished()) {
                let capped = reader
                    .take()
                    .unwrap()
                    .join()
                    .map_err(|_| anyhow!("read command output"))??;
                if capped {
                    return Ok(End::OutputLimit);
                }
            }
            match child.try_wait()? {
                Some(status) if reader.is_none() && diagnostics.is_finished() => {
                    return Ok(End::Exited(status));
                }
                _ => {}
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Ok(End::TimeLimit);
            }
            std::thread::sleep(remaining.min(Duration::from_millis(15)));
        })();
        if !matches!(end, Ok(End::Exited(_))) {
            let _ = child.kill();
            let _ = child.wait();
        }
        let end = end?;
        let stdout = output.lock().unwrap().take().unwrap();
        let stderr = if matches!(end, End::Exited(_)) {
            diagnostics
                .join()
                .map_err(|_| anyhow!("read command diagnostics"))??
        } else {
            Vec::new()
        };
        Ok(Capture {
            stdout,
            stderr,
            end,
        })
    }
}
