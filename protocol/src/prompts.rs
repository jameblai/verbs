use crate::Level;
use serde::{Deserialize, Serialize};

/// A running provider the user can pick in the chooser.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderChoice {
    pub app_id: String,
    pub name: String,
    pub icon: Option<String>,
}

/// Asks which running provider a client should connect to (spec Section 6.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChooserPrompt {
    pub client_name: String,
    pub providers: Vec<ProviderChoice>,
    pub reason: Option<String>,
}

/// Asks whether a client may connect to a provider (spec Section 8.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectionPrompt {
    pub client_name: String,
    pub provider_name: String,
    pub provider_app_id: String,
    /// The `Icon` key of the provider's desktop file.
    pub provider_icon: Option<String>,
    /// Each action's level and display name.
    pub actions: Vec<(Level, String)>,
    pub reason: Option<String>,
    /// The client's activation token, given to the prompt window by its
    /// environment rather than in the message.
    #[serde(skip)]
    pub activation_token: Option<String>,
}

/// One argument of a call, as the call prompt shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromptArgument {
    pub name: String,
    /// The value, numbers exactly as written, with control, format and
    /// line or paragraph separator characters escaped. The broker may
    /// shorten a long value, saying how many bytes it left out.
    pub value: String,
    pub declared: bool,
}

/// Asks whether a client may call an `always` action (spec Section 8.2).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallPrompt {
    pub client_name: String,
    pub provider_name: String,
    /// The provider's app ID, given only when another installed app has the
    /// provider's name.
    pub provider_app_id: Option<String>,
    /// The `Icon` key of the provider's desktop file.
    pub provider_icon: Option<String>,
    pub action_name: String,
    pub description: Option<String>,
    pub arguments: Vec<PromptArgument>,
    pub reason: Option<String>,
}

/// Tells the user to open a provider a sandboxed client asked for (spec Section 6.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotRunningPrompt {
    pub client_name: String,
    pub provider_name: String,
    /// The provider's app ID, given only when another installed app has the
    /// provider's name.
    pub provider_app_id: Option<String>,
    /// The `Icon` key of the provider's desktop file.
    pub provider_icon: Option<String>,
}

/// The one JSON line the broker writes to `verbs-prompter`'s stdin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptRequest {
    Chooser(ChooserPrompt),
    Connection(ConnectionPrompt),
    Call(CallPrompt),
    NotRunning(NotRunningPrompt),
}

/// The one JSON line `verbs-prompter` writes to stdout before it exits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptReply {
    Allow,
    Deny,
    /// The app ID the user picked in the chooser.
    Picked(String),
    Cancelled,
    /// The user closed the not-running window.
    Closed,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_format() {
        let r = PromptRequest::NotRunning(NotRunningPrompt {
            client_name: "C".into(),
            provider_name: "P".into(),
            provider_app_id: None,
            provider_icon: None,
        });
        assert_eq!(
            serde_json::to_string(&r).unwrap(),
            r#"{"not_running":{"client_name":"C","provider_name":"P","provider_app_id":null,"provider_icon":null}}"#
        );
        assert_eq!(
            serde_json::from_str::<PromptRequest>(
                r#"{"not_running":{"client_name":"C","provider_name":"P"}}"#
            )
            .unwrap(),
            r
        );
        assert_eq!(
            serde_json::to_string(&PromptReply::Picked("a.b".into())).unwrap(),
            r#"{"picked":"a.b"}"#
        );
        assert_eq!(
            serde_json::from_str::<PromptReply>(r#""allow""#).unwrap(),
            PromptReply::Allow
        );
    }
}
