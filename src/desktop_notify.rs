//! Desktop notifications for agent attention, sent straight over D-Bus.
//!
//! `notify-send` is often not installed, so the GUI talks to
//! `org.freedesktop.Notifications` itself through the GTK main loop it already
//! runs. A click on the notification ("default" action) reports the pane it
//! belongs to, so the app can bring that pane forward the way Orca does.

#[cfg(target_os = "linux")]
mod imp {
    use gtk::gio;
    use gtk::glib;
    use gtk::glib::ToVariant;
    use std::cell::RefCell;
    use std::collections::{HashMap, VecDeque};
    use std::rc::Rc;

    const DEST: &str = "org.freedesktop.Notifications";
    const PATH: &str = "/org/freedesktop/Notifications";

    #[derive(Default)]
    struct Panes(VecDeque<(u32, String)>);

    impl Panes {
        fn remove(&mut self, id: u32) -> Option<String> {
            let index = self.0.iter().position(|entry| entry.0 == id)?;
            self.0.remove(index).map(|(_, key)| key)
        }

        fn remember(&mut self, id: u32, key: String) {
            // A restarted daemon can reuse IDs even for notifications without a pane.
            self.remove(id);
            if !key.is_empty() {
                if self.0.len() == 64 {
                    self.0.pop_front();
                }
                self.0.push_back((id, key));
            }
        }
    }

    pub struct Notifier {
        conn: Option<gio::DBusConnection>,
        panes: Rc<RefCell<Panes>>,
    }

    impl Notifier {
        /// Must run on the GTK main thread; `on_click` runs there too.
        pub fn new(on_click: impl Fn(String) + 'static) -> Self {
            let panes: Rc<RefCell<Panes>> = Rc::default();
            let conn = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>).ok();
            if let Some(conn) = &conn {
                let ids = panes.clone();
                conn.signal_subscribe(
                    Some(DEST),
                    Some(DEST),
                    Some("ActionInvoked"),
                    Some(PATH),
                    None,
                    gio::DBusSignalFlags::NONE,
                    move |_, _, _, _, _, params| {
                        let Some((id, action)) = params.get::<(u32, String)>() else {
                            return;
                        };
                        if action != "default" {
                            return;
                        }
                        let key = ids.borrow_mut().remove(id);
                        if let Some(key) = key {
                            on_click(key);
                        }
                    },
                );
                let ids = panes.clone();
                conn.signal_subscribe(
                    Some(DEST),
                    Some(DEST),
                    Some("NotificationClosed"),
                    Some(PATH),
                    None,
                    gio::DBusSignalFlags::NONE,
                    move |_, _, _, _, _, params| {
                        if let Some((id, _reason)) = params.get::<(u32, u32)>() {
                            ids.borrow_mut().remove(id);
                        }
                    },
                );
            }
            Self { conn, panes }
        }

        pub fn show(&self, title: &str, body: &str, pane_key: &str) {
            let Some(conn) = &self.conn else {
                return;
            };
            let actions: Vec<String> = vec!["default".into(), "Open".into()];
            let mut hints: HashMap<String, glib::Variant> = HashMap::new();
            hints.insert("desktop-entry".into(), "omnix".to_variant());
            hints.insert("category".into(), "im.received".to_variant());
            hints.insert("suppress-sound".into(), true.to_variant());
            // D-Bus strings cannot contain NUL; notification bodies accept markup.
            let title = title.split('\0').next().unwrap_or_default();
            let body = glib::markup_escape_text(body.split('\0').next().unwrap_or_default());
            let body = body.as_str();
            let params = ("Omnix", 0u32, "", title, body, actions, hints, -1i32).to_variant();
            let panes = self.panes.clone();
            let key = pane_key.to_string();
            conn.call(
                Some(DEST),
                PATH,
                DEST,
                "Notify",
                Some(&params),
                Some(glib::VariantTy::new("(u)").expect("valid type")),
                gio::DBusCallFlags::NONE,
                5000,
                None::<&gio::Cancellable>,
                move |reply| {
                    let Ok(reply) = reply else { return };
                    if let Some((id,)) = reply.get::<(u32,)>() {
                        panes.borrow_mut().remember(id, key);
                    }
                },
            );
        }
    }

    #[test]
    fn recent_notifications_keep_click_targets_and_reused_ids_forget_old_panes() {
        let mut panes = Panes::default();
        for id in 0..70 {
            panes.remember(id, format!("pane-{id}"));
        }
        assert_eq!(panes.remove(42).as_deref(), Some("pane-42"));
        panes.remember(69, String::new());
        assert_eq!(panes.remove(69), None);
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    pub struct Notifier;

    impl Notifier {
        pub fn new(_on_click: impl Fn(String) + 'static) -> Self {
            Self
        }

        pub fn show(&self, title: &str, body: &str, _pane_key: &str) {
            crate::control::notify(title, body);
        }
    }
}

pub use imp::Notifier;
