use crate::actions::Level;
use crate::json::{quoted, visible};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedReceiver;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

const IGNORE_INPUT_AFTER_SHOWING_FOR: Duration = Duration::from_millis(500);
const FALLBACK_COLUMNS: usize = 80;
const KEEP_LAST_COLUMN_FREE: usize = 1;
const NARROWEST_WRAP: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Allow,
    Deny,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    Picked(String),
    Cancelled,
    Unavailable,
}

#[derive(Debug, Clone)]
pub struct ProviderChoice {
    pub app_id: String,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct ChooserPrompt {
    pub client_name: String,
    pub providers: Vec<ProviderChoice>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ConnectionPrompt {
    pub client_name: String,
    pub provider_name: String,
    pub provider_app_id: String,
    pub actions: Vec<(Level, String)>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PromptArgument {
    pub name: String,
    /// The value, numbers exactly as written, with control, format and
    /// line or paragraph separator characters escaped.
    pub value: String,
    pub declared: bool,
}

#[derive(Debug, Clone)]
pub struct CallPrompt {
    pub client_name: String,
    pub provider_name: String,
    pub action_name: String,
    pub description: Option<String>,
    pub arguments: Vec<PromptArgument>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NotRunningPrompt {
    pub client_name: String,
    pub provider_name: String,
}

/// A prompt is closed by dropping its future.
pub trait Prompter: Send + Sync {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice>;
    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer>;
    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer>;
    /// Returns when the user closes the window (or at once if it cannot be
    /// shown).
    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, ()>;
}

pub struct FixedPrompter {
    pub answer: Answer,
}

impl Prompter for FixedPrompter {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice> {
        let c = match self.answer {
            Answer::Allow => p
                .providers
                .first()
                .map(|x| Choice::Picked(x.app_id.clone()))
                .unwrap_or(Choice::Cancelled),
            Answer::Deny => Choice::Cancelled,
            Answer::Unavailable => Choice::Unavailable,
        };
        Box::pin(async move { c })
    }
    fn connect(&self, _: ConnectionPrompt) -> BoxFuture<'_, Answer> {
        let a = self.answer;
        Box::pin(async move { a })
    }
    fn call(&self, _: CallPrompt) -> BoxFuture<'_, Answer> {
        let a = self.answer;
        Box::pin(async move { a })
    }
    fn not_running(&self, _: NotRunningPrompt) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

fn display_columns(c: char) -> usize {
    if c.is_ascii() { 1 } else { 2 }
}

fn wrap(text: &str, columns: usize) -> Vec<String> {
    let mut lines = vec![String::new()];
    let mut used = 0;
    for word in text.split_inclusive(' ') {
        let word_columns: usize = word
            .trim_end_matches(' ')
            .chars()
            .map(display_columns)
            .sum();
        if used > 0 && used + word_columns > columns {
            lines.push(String::new());
            used = 0;
        }
        for c in word.chars() {
            if used + display_columns(c) > columns {
                if c == ' ' {
                    continue;
                }
                lines.push(String::new());
                used = 0;
            }
            lines.last_mut().unwrap().push(c);
            used += display_columns(c);
        }
    }
    lines
}

fn wrapped(out: &mut String, first: &str, rest: &str, line: &str, columns: usize) {
    let width = columns
        .saturating_sub(first.len().max(rest.len()) + KEEP_LAST_COLUMN_FREE)
        .max(NARROWEST_WRAP);
    for (i, part) in wrap(line, width).iter().enumerate() {
        out.push_str(if i == 0 { first } else { rest });
        out.push_str(part);
        out.push('\n');
    }
}

fn quoted_block(out: &mut String, text: &str, columns: usize) {
    for line in visible(text, true).lines() {
        wrapped(out, "  | ", "  | ", line, columns);
    }
}

fn says(out: &mut String, client: &str, reason: &Option<String>, columns: usize) {
    if let Some(r) = reason {
        out.push_str(&format!("\n{client} says:\n"));
        quoted_block(out, r, columns);
    }
}

pub fn chooser_text(p: &ChooserPrompt, columns: usize) -> String {
    let client = visible(&p.client_name, false);
    let mut s = String::new();
    wrapped(
        &mut s,
        "",
        "  ",
        &format!("Which app should {client} use?"),
        columns,
    );
    if p.providers.is_empty() {
        s.push_str("  No apps with actions are running.\n");
    }
    for (i, pr) in p.providers.iter().enumerate() {
        let name = visible(&pr.name, false);
        let shared = p.providers.iter().filter(|o| o.name == pr.name).count() > 1;
        let id = if shared {
            format!(" ({})", visible(&pr.app_id, false))
        } else {
            String::new()
        };
        wrapped(
            &mut s,
            "  ",
            "     ",
            &format!("{}. {name}{id}", i + 1),
            columns,
        );
    }
    says(&mut s, &client, &p.reason, columns);
    s
}

pub fn connection_text(p: &ConnectionPrompt, columns: usize) -> String {
    let client = visible(&p.client_name, false);
    let provider = visible(&p.provider_name, false);
    let mut s = String::new();
    wrapped(
        &mut s,
        "",
        "  ",
        &format!("Allow {client} to use {provider}?"),
        columns,
    );
    wrapped(
        &mut s,
        "  ",
        "  ",
        &format!("({})", visible(&p.provider_app_id, false)),
        columns,
    );
    let groups = [
        (Level::None, "Without asking you:".to_string()),
        (
            Level::Prompt,
            format!("{provider} asks {client} to check with you before:"),
        ),
        (Level::Always, "Asks you every time:".to_string()),
    ];
    for (level, heading) in groups {
        let names: Vec<String> = p
            .actions
            .iter()
            .filter(|(l, _)| *l == level)
            .map(|(_, n)| visible(n, false))
            .collect();
        if !names.is_empty() {
            s.push('\n');
            wrapped(&mut s, "", "  ", &heading, columns);
            wrapped(&mut s, "  ", "  ", &names.join(", "), columns);
        }
    }
    if p.actions.is_empty() {
        s.push_str(&format!("\n{provider} offers no actions right now.\n"));
    }
    says(&mut s, &client, &p.reason, columns);
    s
}

pub fn call_text(p: &CallPrompt, columns: usize) -> String {
    let client = visible(&p.client_name, false);
    let provider = visible(&p.provider_name, false);
    let mut s = String::new();
    wrapped(
        &mut s,
        "",
        "  ",
        &format!(
            "Allow {client} to use \"{}\" in {provider}?",
            visible(&p.action_name, false)
        ),
        columns,
    );
    if let Some(d) = &p.description {
        s.push('\n');
        quoted_block(&mut s, d, columns);
    }
    if !p.arguments.is_empty() {
        s.push('\n');
    }
    for a in &p.arguments {
        let mark = if a.declared {
            String::new()
        } else {
            format!("   (not expected by {provider})")
        };
        wrapped(
            &mut s,
            "  ",
            "      ",
            &format!("{}: {}{mark}", quoted(&a.name), a.value),
            columns,
        );
    }
    says(&mut s, &client, &p.reason, columns);
    s
}

pub fn not_running_text(p: &NotRunningPrompt) -> String {
    let client = visible(&p.client_name, false);
    let provider = visible(&p.provider_name, false);
    format!(
        "{client} wants to use {provider}, which is not open.\nOpen {provider}, then ask {client} again.\n"
    )
}

struct TtyPrompter {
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
            let n = p.providers.len();
            let ids: Vec<String> = p.providers.iter().map(|x| x.app_id.clone()).collect();
            let r = self
                .ask(
                    chooser_text(&p, terminal_columns()),
                    "Type a number, or cancel:",
                    move |s| {
                        if s.eq_ignore_ascii_case("cancel") {
                            return Some(Choice::Cancelled);
                        }
                        let i: usize = s.parse().ok()?;
                        (1..=n)
                            .contains(&i)
                            .then(|| Choice::Picked(ids[i - 1].clone()))
                    },
                )
                .await;
            r.unwrap_or(Choice::Unavailable)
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

    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let _ = self
                .ask(not_running_text(&p), "Press Enter to close:", |_| Some(()))
                .await;
        })
    }
}

pub fn prompter_from_flag(name: &str) -> Option<Arc<dyn Prompter>> {
    match name {
        "tty" => Some(Arc::new(TtyPrompter {
            one_prompt_at_a_time: Default::default(),
        })),
        "fixed:allow" => Some(Arc::new(FixedPrompter {
            answer: Answer::Allow,
        })),
        "fixed:deny" => Some(Arc::new(FixedPrompter {
            answer: Answer::Deny,
        })),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_text_parts() {
        let t = call_text(
            &CallPrompt {
                client_name: "Claude".into(),
                provider_name: "Mail".into(),
                action_name: "Send email".into(),
                description: Some("Sends\u{1b}[2J".into()),
                arguments: vec![
                    PromptArgument {
                        name: "to".into(),
                        value: "\"a@b\"".into(),
                        declared: true,
                    },
                    PromptArgument {
                        name: "x".into(),
                        value: "1e400".into(),
                        declared: false,
                    },
                ],
                reason: Some("because\u{2028}".into()),
            },
            80,
        );
        assert!(t.starts_with("Allow Claude to use \"Send email\" in Mail?"));
        assert!(t.contains("Sends\\u{1b}[2J"));
        assert!(t.contains("  \"to\": \"a@b\"\n"));
        assert!(t.contains("\"x\": 1e400   (not expected by Mail)"));
        assert!(t.contains("  | because\\u{2028}\n"));
        assert!(t.contains("Claude says:\n  | because"));
        assert!(!t.contains('\u{1b}'));
    }

    #[test]
    fn connection_text_groups() {
        let t = connection_text(
            &ConnectionPrompt {
                client_name: "Claude".into(),
                provider_name: "Evolution".into(),
                provider_app_id: "org.evil.Mail".into(),
                actions: vec![
                    (Level::None, "Search".into()),
                    (Level::Prompt, "Archive".into()),
                    (Level::Always, "Send email".into()),
                ],
                reason: None,
            },
            80,
        );
        assert!(t.starts_with("Allow Claude to use Evolution?\n  (org.evil.Mail)\n"));
        assert!(t.contains("Without asking you:\n  Search"));
        assert!(t.contains("Evolution asks Claude to check with you before:\n  Archive"));
        assert!(t.contains("Asks you every time:\n  Send email"));
    }

    #[test]
    fn quoted_blocks_mark_every_wrapped_line() {
        let long = format!(
            "{} {}\n{}",
            "word ".repeat(30),
            "x".repeat(100),
            "é".repeat(50)
        );
        let t = call_text(
            &CallPrompt {
                client_name: "Claude".into(),
                provider_name: "Mail".into(),
                action_name: "Send".into(),
                description: Some(long.clone()),
                arguments: vec![],
                reason: Some(long),
            },
            40,
        );
        let quoted: Vec<&str> = t
            .lines()
            .filter(|l| l.contains("word") || l.contains('x') || l.contains('é'))
            .collect();
        assert!(quoted.len() > 10);
        for line in quoted {
            assert!(line.starts_with("  | "), "{line:?}");
            assert!(
                line.chars().map(display_columns).sum::<usize>() < 40,
                "{line:?}"
            );
        }
    }

    #[test]
    fn long_argument_values_wrap_with_an_indent() {
        let t = call_text(
            &CallPrompt {
                client_name: "Claude".into(),
                provider_name: "Mail".into(),
                action_name: "Send".into(),
                description: None,
                arguments: vec![PromptArgument {
                    name: "body".into(),
                    value: format!("\"{}\"", "y ".repeat(40)),
                    declared: true,
                }],
                reason: None,
            },
            40,
        );
        let lines: Vec<&str> = t.lines().filter(|l| l.contains('y')).collect();
        assert!(lines[0].starts_with("  \"body\": \"y y"));
        assert!(lines.len() > 1 && lines[1..].iter().all(|l| l.starts_with("      y")));
    }

    #[test]
    fn chooser_shows_app_ids_only_for_shared_names() {
        let choice = |id: &str, name: &str| ProviderChoice {
            app_id: id.into(),
            name: name.into(),
        };
        let t = chooser_text(
            &ChooserPrompt {
                client_name: "Claude".into(),
                providers: vec![
                    choice("org.a.Mail", "Mail"),
                    choice("org.b.Mail", "Mail"),
                    choice("org.c.Files", "Files"),
                ],
                reason: None,
            },
            80,
        );
        assert!(t.contains("1. Mail (org.a.Mail)\n  2. Mail (org.b.Mail)\n  3. Files\n"));
    }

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
        let p = TtyPrompter {
            one_prompt_at_a_time: Default::default(),
        };
        let r = p
            .connect(ConnectionPrompt {
                client_name: "c".into(),
                provider_name: "p".into(),
                provider_app_id: "org.p".into(),
                actions: vec![],
                reason: None,
            })
            .await;
        assert_eq!(r, Answer::Unavailable);
    }
}
