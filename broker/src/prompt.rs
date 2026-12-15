//! Prompts (spec Sections 7 and 8).
//!
//! The broker talks to the user only through the [`Prompter`] trait, chosen
//! by the broker's own `--prompter` flag, never by clients. Implementations:
//! [`TtyPrompter`] asks on the broker's controlling terminal and
//! [`FixedPrompter`] answers every prompt the same way, for automated tests.
//! A graphical prompter (GTK) is a further implementation of the same trait.
//!
//! A prompt is closed by dropping its future, for example when the client
//! cancels the request or the provider leaves the bus.

use crate::actions::Level;
use crate::json::visible;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Input to a prompt within this time after it is shown is ignored
/// (spec Section 8).
pub const INPUT_GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Allow,
    Deny,
    /// The prompt could not be shown.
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

/// The chooser of running providers (spec Section 6.1).
#[derive(Debug, Clone)]
pub struct ChooserPrompt {
    pub client_name: String,
    pub providers: Vec<ProviderChoice>,
    pub reason: Option<String>,
}

/// The connection prompt (spec Section 8.1).
#[derive(Debug, Clone)]
pub struct ConnectionPrompt {
    pub client_name: String,
    pub provider_name: String,
    /// Display names of the actions the client will get, with their levels.
    pub actions: Vec<(Level, String)>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PromptArgument {
    pub name: String,
    /// The value, numbers exactly as written, with control and format
    /// characters escaped.
    pub value: String,
    /// False if the name is not in `inputSchema.properties`.
    pub declared: bool,
}

/// The call prompt for an `always` action (spec Section 8.2).
#[derive(Debug, Clone)]
pub struct CallPrompt {
    pub client_name: String,
    pub provider_name: String,
    pub action_name: String,
    pub description: Option<String>,
    pub arguments: Vec<PromptArgument>,
    pub reason: Option<String>,
}

/// The window shown to a sandboxed client's user when the named provider is
/// not running (spec Section 6.1).
#[derive(Debug, Clone)]
pub struct NotRunningPrompt {
    pub client_name: String,
    pub provider_name: String,
}

pub trait Prompter: Send + Sync {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice>;
    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer>;
    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer>;
    /// Returns when the user closes the window (or at once if it cannot be
    /// shown).
    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, ()>;
}

/// Answers every prompt the same way. The chooser picks the first provider
/// when allowing and cancels when denying.
pub struct FixedPrompter {
    pub answer: Answer,
}

impl Prompter for FixedPrompter {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice> {
        let c = match self.answer {
            Answer::Allow => p.providers.first().map(|x| Choice::Picked(x.app_id.clone())).unwrap_or(Choice::Cancelled),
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

fn quoted_block(out: &mut String, text: &str) {
    for line in visible(text, true).lines() {
        out.push_str("  | ");
        out.push_str(line);
        out.push('\n');
    }
}

/// Text of the chooser.
pub fn chooser_text(p: &ChooserPrompt) -> String {
    let mut s = format!("=== Verbs: choose an application ===\n{} wants to use an application.\n", visible(&p.client_name, false));
    if p.providers.is_empty() {
        s.push_str("No applications that offer actions are running.\n");
    }
    for (i, pr) in p.providers.iter().enumerate() {
        s.push_str(&format!("  {}. {} ({})\n", i + 1, visible(&pr.name, false), visible(&pr.app_id, false)));
    }
    if let Some(r) = &p.reason {
        s.push_str(&format!("Reason given by {} (the app's own claim):\n", visible(&p.client_name, false)));
        quoted_block(&mut s, r);
    }
    s
}

/// Text of the connection prompt, as in spec Section 8.1.
pub fn connection_text(p: &ConnectionPrompt) -> String {
    let client = visible(&p.client_name, false);
    let provider = visible(&p.provider_name, false);
    let mut s = format!("=== Verbs: connection request ===\nAllow {client} to use {provider}?\n\n");
    let groups = [
        (
            Level::None,
            format!("{client} can do these without asking you. What they return may be sent off this device:"),
        ),
        (Level::Prompt, format!("{provider} recommends that {client} asks you before:")),
        (Level::Always, format!("You will be asked each time before {client} can:")),
    ];
    for (level, heading) in groups {
        let names: Vec<String> = p.actions.iter().filter(|(l, _)| *l == level).map(|(_, n)| visible(n, false)).collect();
        if !names.is_empty() {
            s.push_str(&heading);
            s.push('\n');
            for n in names {
                s.push_str(&format!("  - {n}\n"));
            }
        }
    }
    if p.actions.is_empty() {
        s.push_str(&format!("{provider} offers no actions right now.\n"));
    }
    if let Some(r) = &p.reason {
        s.push_str(&format!("\nReason given by {client} (the app's own claim):\n"));
        quoted_block(&mut s, r);
    }
    s
}

/// Text of the call prompt, in the four parts of spec Section 8.2.
pub fn call_text(p: &CallPrompt) -> String {
    let client = visible(&p.client_name, false);
    let provider = visible(&p.provider_name, false);
    let mut s = format!(
        "=== Verbs: action request ===\n[1] Allow {client} to use the action \"{}\" of {provider}?\n",
        visible(&p.action_name, false)
    );
    s.push_str(&format!("\n[2] Description of the action, from {provider}:\n"));
    match &p.description {
        Some(d) => quoted_block(&mut s, d),
        None => s.push_str("  (none)\n"),
    }
    s.push_str("\n[3] Arguments:\n");
    if p.arguments.is_empty() {
        s.push_str("  (none)\n");
    }
    for a in &p.arguments {
        let mark = if a.declared { "" } else { " [not declared by the action]" };
        s.push_str(&format!("  {}{mark}: {}\n", visible(&a.name, false), a.value));
    }
    s.push_str(&format!("\n[4] Reason given by {client} (the app's own claim):\n"));
    match &p.reason {
        Some(r) => quoted_block(&mut s, r),
        None => s.push_str("  (none)\n"),
    }
    s
}

pub fn not_running_text(p: &NotRunningPrompt) -> String {
    format!(
        "=== Verbs ===\n{} wants to use {}, which is not running.\nOpen {} first, then ask {} again.\n",
        visible(&p.client_name, false),
        visible(&p.provider_name, false),
        visible(&p.provider_name, false),
        visible(&p.client_name, false)
    )
}

/// Asks on the broker's controlling terminal, `/dev/tty`. Prompts are shown
/// one at a time. Allow is never the default: the user must type the whole
/// word `allow`. Lines entered less than 500 ms after a prompt appears are
/// discarded. If `/dev/tty` cannot be opened, prompts are unavailable.
/// Lines read from the terminal, with the time each arrived.
type LineSource = Arc<tokio::sync::Mutex<tokio::sync::mpsc::UnboundedReceiver<(Instant, String)>>>;

pub struct TtyPrompter {
    /// Held while a prompt is on the terminal.
    turn: tokio::sync::Mutex<()>,
    lines: StdMutex<Option<LineSource>>,
}

impl Default for TtyPrompter {
    fn default() -> Self {
        Self::new()
    }
}

impl TtyPrompter {
    pub fn new() -> TtyPrompter {
        TtyPrompter { turn: tokio::sync::Mutex::new(()), lines: StdMutex::new(None) }
    }

    /// Starts the thread that reads lines from the terminal, once.
    fn line_source(&self) -> Option<LineSource> {
        let mut guard = self.lines.lock().unwrap();
        if guard.is_none() {
            let tty = std::fs::File::open("/dev/tty").ok()?;
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            std::thread::spawn(move || {
                use std::io::BufRead;
                let mut reader = std::io::BufReader::new(tty);
                loop {
                    let mut line = String::new();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            if tx.send((Instant::now(), line)).is_err() {
                                break;
                            }
                        }
                    }
                }
            });
            *guard = Some(Arc::new(tokio::sync::Mutex::new(rx)));
        }
        guard.clone()
    }

    fn write(text: &str) -> bool {
        use std::io::Write;
        match std::fs::OpenOptions::new().write(true).open("/dev/tty") {
            Ok(mut f) => f.write_all(text.as_bytes()).and_then(|_| f.flush()).is_ok(),
            Err(_) => false,
        }
    }

    /// Shows `text` and reads answers until `accept` returns a value.
    async fn ask<T>(&self, text: String, question: &str, accept: impl Fn(&str) -> Option<T>) -> Option<T> {
        let _turn = self.turn.lock().await;
        let source = self.line_source()?;
        let mut rx = source.lock().await;
        if !Self::write(&format!("\n{text}\n{question} ")) {
            return None;
        }
        // Closes the prompt visibly if the future is dropped.
        struct Closed(bool);
        impl Drop for Closed {
            fn drop(&mut self) {
                if !self.0 {
                    TtyPrompter::write("\n[This request was withdrawn; the prompt is closed.]\n");
                }
            }
        }
        let mut closed = Closed(false);
        let shown = Instant::now();
        loop {
            let (at, line) = rx.recv().await?;
            if at < shown + INPUT_GRACE {
                continue;
            }
            if let Some(v) = accept(line.trim()) {
                closed.0 = true;
                return Some(v);
            }
            Self::write(&format!("{question} "));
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
                .ask(chooser_text(&p), "Type the number of an application, or \"cancel\":", move |s| {
                    if s.eq_ignore_ascii_case("cancel") {
                        return Some(Choice::Cancelled);
                    }
                    let i: usize = s.parse().ok()?;
                    (1..=n).contains(&i).then(|| Choice::Picked(ids[i - 1].clone()))
                })
                .await;
            r.unwrap_or(Choice::Unavailable)
        })
    }

    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            self.ask(connection_text(&p), "Type \"allow\" or \"deny\":", allow_or_deny).await.unwrap_or(Answer::Unavailable)
        })
    }

    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            self.ask(call_text(&p), "Type \"allow\" or \"deny\":", allow_or_deny).await.unwrap_or(Answer::Unavailable)
        })
    }

    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let _ = self.ask(not_running_text(&p), "Press Enter to close:", |_| Some(())).await;
        })
    }
}

/// Builds the prompter named by `--prompter`.
pub fn prompter_from_flag(name: &str) -> Option<Arc<dyn Prompter>> {
    match name {
        "tty" => Some(Arc::new(TtyPrompter::new())),
        "fixed:allow" => Some(Arc::new(FixedPrompter { answer: Answer::Allow })),
        "fixed:deny" => Some(Arc::new(FixedPrompter { answer: Answer::Deny })),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_text_parts() {
        let t = call_text(&CallPrompt {
            client_name: "Claude".into(),
            provider_name: "Mail".into(),
            action_name: "Send email".into(),
            description: Some("Sends\u{1b}[2J".into()),
            arguments: vec![
                PromptArgument { name: "to".into(), value: "\"a@b\"".into(), declared: true },
                PromptArgument { name: "x".into(), value: "1e400".into(), declared: false },
            ],
            reason: Some("because".into()),
        });
        assert!(t.contains("[1] Allow Claude to use the action \"Send email\" of Mail?"));
        assert!(t.contains("Sends\\u{1b}[2J"));
        assert!(t.contains("x [not declared by the action]: 1e400"));
        assert!(t.contains("(the app's own claim)"));
        assert!(!t.contains('\u{1b}'));
    }

    #[test]
    fn connection_text_groups() {
        let t = connection_text(&ConnectionPrompt {
            client_name: "Claude".into(),
            provider_name: "Mail".into(),
            actions: vec![(Level::None, "Search".into()), (Level::Always, "Send email".into())],
            reason: None,
        });
        assert!(t.contains("Claude can do these without asking you"));
        assert!(t.contains("You will be asked each time before Claude can:\n  - Send email"));
        assert!(!t.contains("recommends"));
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
            return; // Would wait for a person.
        }
        let p = TtyPrompter::new();
        let r = p
            .connect(ConnectionPrompt { client_name: "c".into(), provider_name: "p".into(), actions: vec![], reason: None })
            .await;
        assert_eq!(r, Answer::Unavailable);
    }
}
