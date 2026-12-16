use super::{
    Answer, BoxFuture, CallPrompt, Choice, ChooserPrompt, ConnectionPrompt, NotRunningPrompt,
    Prompter, call_text, chooser_text, connection_text, not_running_text,
};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedReceiver;

const IGNORE_INPUT_AFTER_SHOWING_FOR: Duration = Duration::from_millis(500);
const FALLBACK_COLUMNS: usize = 80;

#[derive(Default)]
pub(super) struct TtyPrompter {
    one_prompt_at_a_time: tokio::sync::Mutex<Option<UnboundedReceiver<(Instant, String)>>>,
}

fn spawn_terminal_reader() -> Option<UnboundedReceiver<(Instant, String)>> {
    let tty = std::fs::File::open("/dev/tty").ok()?;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::BufReader::new(tty).lines() {
            let Ok(line) = line else { break };
            if tx.send((Instant::now(), line)).is_err() {
                break;
            }
        }
    });
    Some(rx)
}

fn terminal_columns() -> usize {
    use std::os::fd::AsRawFd;
    let Ok(tty) = std::fs::File::open("/dev/tty") else {
        return FALLBACK_COLUMNS;
    };
    let mut size: libc::winsize = unsafe { std::mem::zeroed() };
    let ok = unsafe { libc::ioctl(tty.as_raw_fd(), libc::TIOCGWINSZ, &mut size) } == 0;
    if ok && size.ws_col > 0 {
        size.ws_col.into()
    } else {
        FALLBACK_COLUMNS
    }
}

fn discard_typed_input() {
    use std::os::fd::AsRawFd;
    if let Ok(tty) = std::fs::File::open("/dev/tty") {
        unsafe { libc::tcflush(tty.as_raw_fd(), libc::TCIFLUSH) };
    }
}

fn write_to_terminal(text: &str) -> bool {
    use std::io::Write;
    match std::fs::OpenOptions::new().write(true).open("/dev/tty") {
        Ok(mut f) => f.write_all(text.as_bytes()).and_then(|_| f.flush()).is_ok(),
        Err(_) => false,
    }
}

struct PrintWithdrawnOnDrop {
    answered: bool,
}

impl Drop for PrintWithdrawnOnDrop {
    fn drop(&mut self) {
        if !self.answered {
            write_to_terminal("\n[This request was withdrawn; the prompt is closed.]\n");
        }
    }
}

impl TtyPrompter {
    async fn ask<T>(
        &self,
        text: String,
        question: &str,
        accept: impl Fn(&str) -> Option<T>,
    ) -> Option<T> {
        let mut lines = self.one_prompt_at_a_time.lock().await;
        if lines.is_none() {
            *lines = spawn_terminal_reader();
        }
        let rx = lines.as_mut()?;
        discard_typed_input();
        if !write_to_terminal(&format!("\n{text}\n{question} ")) {
            return None;
        }
        let mut withdrawn_notice = PrintWithdrawnOnDrop { answered: false };
        tokio::time::sleep(IGNORE_INPUT_AFTER_SHOWING_FOR).await;
        discard_typed_input();
        let accept_from = Instant::now();
        loop {
            let (at, line) = rx.recv().await?;
            if at < accept_from {
                continue;
            }
            if let Some(v) = accept(line.trim()) {
                withdrawn_notice.answered = true;
                return Some(v);
            }
            write_to_terminal(&format!("{question} "));
        }
    }
}

fn allow_or_deny(s: &str) -> Option<Answer> {
    match s.to_ascii_lowercase().as_str() {
        "allow" => Some(Answer::Allow),
        "deny" => Some(Answer::Deny),
        _ => None,
    }
}

impl Prompter for TtyPrompter {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice> {
        Box::pin(async move {
            let count = p.providers.len();
            let ids: Vec<String> = p.providers.iter().map(|x| x.app_id.clone()).collect();
            let choice = self
                .ask(
                    chooser_text(&p, terminal_columns()),
                    "Type a number, or cancel:",
                    move |typed| {
                        if typed.eq_ignore_ascii_case("cancel") {
                            return Some(Choice::Cancelled);
                        }
                        let number: usize = typed.parse().ok()?;
                        (1..=count)
                            .contains(&number)
                            .then(|| Choice::Picked(ids[number - 1].clone()))
                    },
                )
                .await;
            choice.unwrap_or(Choice::Unavailable)
        })
    }

    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            self.ask(
                connection_text(&p, terminal_columns()),
                "allow / deny:",
                allow_or_deny,
            )
            .await
            .unwrap_or(Answer::Unavailable)
        })
    }

    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            self.ask(
                call_text(&p, terminal_columns()),
                "allow / deny:",
                allow_or_deny,
            )
            .await
            .unwrap_or(Answer::Unavailable)
        })
    }

    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            self.ask(not_running_text(&p), "Press Enter to close:", |_| Some(()))
                .await
                .is_some()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_must_be_typed() {
        assert_eq!(allow_or_deny("allow"), Some(Answer::Allow));
        assert_eq!(allow_or_deny(""), None);
        assert_eq!(allow_or_deny("y"), None);
        assert_eq!(allow_or_deny("a"), None);
    }

    #[tokio::test]
    async fn tty_without_terminal_is_unavailable() {
        if std::fs::File::open("/dev/tty").is_ok() {
            return;
        }
        let p = TtyPrompter::default();
        let r = p
            .connect(ConnectionPrompt {
                client_name: "c".into(),
                provider_name: "p".into(),
                provider_app_id: "org.p".into(),
                provider_icon: None,
                actions: vec![],
                reason: None,
                activation_token: None,
            })
            .await;
        assert_eq!(r, Answer::Unavailable);
    }
}
