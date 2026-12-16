use gtk::glib;
use gtk::prelude::*;
use std::cell::Cell;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// How long a prompt ignores input after it is shown or gains focus (spec Section 8).
pub const IGNORE_INPUT_FOR: Duration = Duration::from_millis(500);

/// When a window accepts input: never while it is inactive, and only
/// [`IGNORE_INPUT_FOR`] after it last became active.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InputGuard {
    accept_from: Option<Instant>,
}

impl InputGuard {
    /// The guard after the window became active (or inactive) at `now`.
    pub fn activated(active: bool, now: Instant) -> InputGuard {
        InputGuard {
            accept_from: active.then(|| now + IGNORE_INPUT_FOR),
        }
    }

    /// How long until input is accepted (zero once it is), or `None` while
    /// the window is inactive.
    pub fn wait(self, now: Instant) -> Option<Duration> {
        self.accept_from.map(|t| t.saturating_duration_since(now))
    }
}

struct Guarded {
    window: gtk::Window,
    inputs: Vec<gtk::Widget>,
    focus: gtk::Widget,
    guard: Cell<InputGuard>,
}

impl Guarded {
    fn refresh(self: &Rc<Self>) {
        let wait = self.guard.get().wait(Instant::now());
        let ready = wait == Some(Duration::ZERO);
        for w in &self.inputs {
            w.set_sensitive(ready);
        }
        if ready {
            GtkWindowExt::set_focus(&self.window, Some(&self.focus));
        }
        if let Some(d) = wait.filter(|d| !d.is_zero()) {
            let me = self.clone();
            glib::timeout_add_local_once(d, move || me.refresh());
        }
    }
}

pub fn guard_input(window: &gtk::Window, inputs: Vec<gtk::Widget>, focus: &gtk::Widget) {
    let guarded = Rc::new(Guarded {
        window: window.clone(),
        inputs,
        focus: focus.clone(),
        guard: Cell::default(),
    });
    guarded.refresh();
    window.connect_is_active_notify(move |w| {
        guarded
            .guard
            .set(InputGuard::activated(w.is_active(), Instant::now()));
        guarded.refresh();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_input_while_inactive_and_just_after_each_activation() {
        let t = Instant::now();
        assert_eq!(InputGuard::default().wait(t), None);
        assert_eq!(InputGuard::activated(false, t).wait(t), None);
        let active = InputGuard::activated(true, t);
        assert_eq!(active.wait(t), Some(IGNORE_INPUT_FOR));
        assert_eq!(
            active.wait(t + Duration::from_millis(499)),
            Some(Duration::from_millis(1))
        );
        assert_eq!(active.wait(t + IGNORE_INPUT_FOR), Some(Duration::ZERO));
        let again = InputGuard::activated(true, t + Duration::from_secs(5));
        assert_eq!(
            again.wait(t + Duration::from_secs(5)),
            Some(IGNORE_INPUT_FOR)
        );
    }
}
