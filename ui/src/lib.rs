//! The windows that the Verbs broker shows through `verbs-prompter` and
//! `verbs-settings`.

mod input_guard;
mod prompt_window;
mod settings_view;
mod settings_window;
mod widgets;

pub use input_guard::{IGNORE_INPUT_FOR, InputGuard};
pub use prompt_window::{send_reply, show_prompt};
pub use settings_view::{ClientGroup, by_client};
pub use settings_window::show_settings;
