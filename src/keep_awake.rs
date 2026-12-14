//! "Keep computer awake": On, Agent (only while an agent is working), Off.
//!
//! Holding the lock costs nothing at runtime. On GNOME the session manager is
//! asked over D-Bus to block suspend and idle (what Chromium's power-save
//! blocker does);
//! the inhibition dies with Omnix's bus connection, so a crash cannot leave
//! the machine stuck awake. Elsewhere a tiny helper holds it instead:
//! `systemd-inhibit` on other Linux desktops, `caffeinate -w` on macOS. The
//! helper is killed when the lock is released.

use std::process::Child;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    On,
    Agent,
    Off,
}

impl Mode {
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "on" => Some(Self::On),
            "agent" => Some(Self::Agent),
            "off" => Some(Self::Off),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::On => "on",
            Self::Agent => "agent",
            Self::Off => "off",
        }
    }
}

/// Whether the machine should be held awake for this mode right now.
pub fn wanted(mode: Mode, agent_working: bool) -> bool {
    match mode {
        Mode::On => true,
        Mode::Agent => agent_working,
        Mode::Off => false,
    }
}

// Windows has no way to take the lock yet, so nothing builds a Hold there.
#[cfg_attr(not(any(target_os = "linux", target_os = "macos")), allow(dead_code))]
enum Hold {
    #[cfg(target_os = "linux")]
    Gnome {
        conn: gtk::gio::DBusConnection,
        cookie: u32,
    },
    Helper(Child),
}

pub struct KeepAwake {
    mode: Mode,
    hold: Option<Hold>,
    error: Option<String>,
}

impl Default for KeepAwake {
    fn default() -> Self {
        Self {
            mode: Mode::Off,
            hold: None,
            error: None,
        }
    }
}

impl KeepAwake {
    pub fn mode(&self) -> Mode {
        self.mode
    }

    fn check_helper(&mut self) {
        if let Some(Hold::Helper(child)) = &mut self.hold {
            if let Ok(Some(status)) = child.try_wait() {
                self.hold = None;
                self.error = Some(format!("keep-awake helper exited: {status}"));
            }
        }
    }

    pub fn set_mode(&mut self, mode: Mode, agent_working: bool) {
        self.mode = mode;
        self.check_helper();
        self.error = None;
        self.update(agent_working);
    }

    /// Cheap when nothing changes; called whenever pane states may have moved.
    pub fn update(&mut self, agent_working: bool) {
        if !wanted(self.mode, agent_working) {
            self.release();
            self.error = None;
            return;
        }
        self.check_helper();
        // Do not retry a failed synchronous D-Bus call on every GUI tick.
        // The next work period or an explicit mode selection retries it.
        if self.hold.is_none() && self.error.is_none() {
            match acquire() {
                Ok(hold) => self.hold = Some(hold),
                Err(err) => self.error = Some(err),
            }
        }
    }

    pub fn status(&mut self) -> serde_json::Value {
        self.check_helper();
        serde_json::json!({
            "mode": self.mode.as_str(),
            "active": self.hold.is_some(),
            "error": self.error,
        })
    }

    fn release(&mut self) {
        match self.hold.take() {
            #[cfg(target_os = "linux")]
            Some(Hold::Gnome { conn, cookie }) => {
                let _ = conn.call_sync(
                    Some("org.gnome.SessionManager"),
                    "/org/gnome/SessionManager",
                    "org.gnome.SessionManager",
                    "Uninhibit",
                    Some(&gtk::glib::ToVariant::to_variant(&(cookie,))),
                    None,
                    gtk::gio::DBusCallFlags::NONE,
                    2000,
                    None::<&gtk::gio::Cancellable>,
                );
            }
            Some(Hold::Helper(mut child)) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            None => {}
        }
    }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        self.release();
    }
}

#[cfg(target_os = "linux")]
fn acquire() -> Result<Hold, String> {
    use gtk::gio;
    use gtk::glib::ToVariant;
    // Flags 4 | 8 = suspend + idle, like Electron's prevent-display-sleep that
    // Orca uses: neither the machine nor the screen goes to sleep.
    if let Ok(conn) = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>) {
        let reply = conn.call_sync(
            Some("org.gnome.SessionManager"),
            "/org/gnome/SessionManager",
            "org.gnome.SessionManager",
            "Inhibit",
            Some(&("omnix", 0u32, "Keep computer awake", 12u32).to_variant()),
            gtk::glib::VariantTy::new("(u)").ok(),
            gio::DBusCallFlags::NONE,
            2000,
            None::<&gio::Cancellable>,
        );
        if let Ok(reply) = reply {
            if let Some((cookie,)) = reply.get::<(u32,)>() {
                return Ok(Hold::Gnome { conn, cookie });
            }
        }
    }
    helper(
        "systemd-inhibit",
        &[
            "--what=idle:sleep",
            "--who=Omnix",
            "--why=Keep computer awake",
            "--mode=block",
            // EOF releases the inhibitor even if Omnix crashes. Killing only
            // systemd-inhibit would otherwise leave `sleep infinity` behind.
            "cat",
        ],
    )
}

#[cfg(target_os = "macos")]
fn acquire() -> Result<Hold, String> {
    let pid = std::process::id().to_string();
    helper("caffeinate", &["-i", "-d", "-w", &pid])
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn acquire() -> Result<Hold, String> {
    Err("keep awake is not supported on this system yet".into())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn helper(program: &str, args: &[&str]) -> Result<Hold, String> {
    use std::process::Stdio;
    crate::syscmd::command(program)
        .args(args)
        .stdin(if cfg!(target_os = "linux") {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(Hold::Helper)
        .map_err(|err| format!("{program}: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn exited_helper_is_inactive_and_off_clears_the_failure() {
        let mut child = crate::syscmd::command("false").spawn().unwrap();
        child.wait().unwrap();
        let mut awake = KeepAwake {
            mode: Mode::Agent,
            hold: Some(Hold::Helper(child)),
            error: None,
        };
        let status = awake.status();
        assert_eq!(status["active"], false);
        assert!(status["error"].is_string());
        awake.set_mode(Mode::Off, false);
        assert!(awake.status()["error"].is_null());
    }

    #[test]
    fn modes_follow_the_agent_only_in_agent_mode() {
        assert!(wanted(Mode::On, false));
        assert!(!wanted(Mode::Off, true));
        assert!(wanted(Mode::Agent, true));
        assert!(!wanted(Mode::Agent, false));
        assert_eq!(Mode::parse(" Agent "), Some(Mode::Agent));
        assert_eq!(Mode::parse("sometimes"), None);
    }
}
