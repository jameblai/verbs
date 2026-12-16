use crate::Level;
use serde::{Deserialize, Serialize};

/// A stored connection as the settings window shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SettingsConnection {
    pub client_name: String,
    pub client_app_id: String,
    pub client_sandboxed: bool,
    pub provider_name: String,
    pub provider_app_id: String,
    /// Each approved action's level and name.
    pub actions: Vec<(Level, String)>,
}

/// A JSON line the broker writes to `verbs-settings`'s stdin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingsUpdate {
    /// Every stored connection; replaces what the window shows.
    Connections(Vec<SettingsConnection>),
    /// Bring the window to the front.
    Present,
}

/// A JSON line `verbs-settings` writes to stdout while it is open.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingsRequest {
    Remove {
        client_app_id: String,
        client_sandboxed: bool,
        provider_app_id: String,
    },
}
