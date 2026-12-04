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
