use serde::{Deserialize, Serialize};

/// Confirmation level, ordered from least to most strict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    None,
    Prompt,
    Always,
}

impl Level {
    /// The level as written in an action definition's `confirmation`.
    pub fn as_str(self) -> &'static str {
        match self {
            Level::None => "none",
            Level::Prompt => "prompt",
            Level::Always => "always",
        }
    }
}
