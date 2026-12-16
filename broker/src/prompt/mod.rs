mod terminal_text;
mod tty;

use crate::gui_prompter::GuiPrompter;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
pub use terminal_text::{call_text, chooser_text, connection_text, not_running_text};
use tty::TtyPrompter;
pub use verbs_ui_protocol::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, NotRunningPrompt, PromptArgument, ProviderChoice,
};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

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

/// A prompt is closed by dropping its future.
pub trait Prompter: Send + Sync {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice>;
    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer>;
    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer>;
    /// Returns `true` when the user closes the window, or `false` at once if
    /// it cannot be shown.
    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, bool>;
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
    fn not_running(&self, _: NotRunningPrompt) -> BoxFuture<'_, bool> {
        let shown = self.answer != Answer::Unavailable;
        Box::pin(async move { shown })
    }
}

/// The values of `--prompter`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum PrompterFlag {
    /// Shows prompt windows with verbs-prompter
    Gui,
    /// Asks on the broker's controlling terminal
    Tty,
    /// Allows every prompt
    #[value(name = "fixed:allow")]
    FixedAllow,
    /// Denies every prompt
    #[value(name = "fixed:deny")]
    FixedDeny,
}

/// The prompter named by `--prompter`; `gui` runs `verbs-prompter` from `helper_dir`.
pub fn prompter_from_flag(flag: PrompterFlag, helper_dir: &Path) -> Arc<dyn Prompter> {
    match flag {
        PrompterFlag::Gui => Arc::new(GuiPrompter {
            program: helper_dir.join("verbs-prompter"),
        }),
        PrompterFlag::Tty => Arc::new(TtyPrompter::default()),
        PrompterFlag::FixedAllow => Arc::new(FixedPrompter {
            answer: Answer::Allow,
        }),
        PrompterFlag::FixedDeny => Arc::new(FixedPrompter {
            answer: Answer::Deny,
        }),
    }
}
