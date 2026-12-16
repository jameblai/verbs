//! What the broker sends its prompt helper (`verbs-prompter`) and settings
//! helper (`verbs-settings`), what they answer, and the texts the windows
//! show.

mod escape;
mod level;
mod prompts;
mod settings;
mod texts;

pub use escape::{Newlines, isolated, quoted, shortened, visible};
pub use level::Level;
pub use prompts::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, NotRunningPrompt, PromptArgument, PromptReply,
    PromptRequest, ProviderChoice,
};
pub use settings::{SettingsConnection, SettingsRequest, SettingsUpdate};
pub use texts::{LevelGroup, level_groups, name_order, says};
