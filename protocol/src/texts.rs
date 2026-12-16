use crate::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, Level, NotRunningPrompt, ProviderChoice, visible,
};

impl ChooserPrompt {
    /// The chooser's question.
    pub fn question(&self) -> String {
        format!(
            "Which app should {} use?",
            visible(&self.client_name, false)
        )
    }

    /// The line under the chooser's question.
    pub fn explanation(&self) -> String {
        format!(
            "{} will ask to use the app you pick.",
            visible(&self.client_name, false)
        )
    }

    /// Whether another provider in the list has the same name, so `choice`
    /// must be shown with its app ID.
    pub fn shares_name(&self, choice: &ProviderChoice) -> bool {
        self.providers
            .iter()
            .filter(|o| o.name == choice.name)
            .count()
            > 1
    }
}

impl ConnectionPrompt {
    /// The connection prompt's question.
    pub fn question(&self) -> String {
        format!(
            "Allow {} to use {}?",
            visible(&self.client_name, false),
            visible(&self.provider_name, false)
        )
    }

    /// The line under the connection prompt's question.
    pub fn explanation(&self) -> &'static str {
        "You can remove the connection later in Verbs Settings."
    }

    /// Shown instead of the level groups when the provider offers nothing.
    pub fn no_actions(&self) -> String {
        format!(
            "{} offers no actions right now.",
            visible(&self.provider_name, false)
        )
    }

    /// [`level_groups`] of this prompt's actions.
    pub fn level_groups(&self) -> Vec<LevelGroup> {
        level_groups(&self.client_name, &self.provider_name, &self.actions)
    }
}

impl CallPrompt {
    /// The call prompt's question.
    pub fn question(&self) -> String {
        format!(
            "Allow {} to use \"{}\" in {}?",
            visible(&self.client_name, false),
            visible(&self.action_name, false),
            visible(&self.provider_name, false)
        )
    }

    /// The line under the call prompt's question.
    pub fn explanation(&self) -> String {
        format!(
            "{} asks you to confirm this action every time.",
            visible(&self.provider_name, false)
        )
    }

    /// The heading of the action's description.
    pub fn description_heading(&self) -> String {
        format!("Description from {}", visible(&self.provider_name, false))
    }

    /// The mark on an argument not declared in the action's input schema.
    pub fn undeclared(&self) -> String {
        format!("(not expected by {})", visible(&self.provider_name, false))
    }
}

impl NotRunningPrompt {
    /// The not-running window's title.
    pub fn title(&self) -> String {
        format!("{} is not open", visible(&self.provider_name, false))
    }

    /// The line under the not-running window's title.
    pub fn explanation(&self) -> String {
        format!(
            "Open {}, then ask {} again.",
            visible(&self.provider_name, false),
            visible(&self.client_name, false)
        )
    }

    /// The not-running text on a terminal.
    pub fn message(&self) -> String {
        format!(
            "{} wants to use {}, which is not open.\n{}",
            visible(&self.client_name, false),
            visible(&self.provider_name, false),
            self.explanation()
        )
    }
}

/// The label of the client's reason, which is the client's claim.
pub fn says(client_name: &str) -> String {
    format!("{} says:", visible(client_name, false))
}

/// The actions at one confirmation level, under their heading.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LevelGroup {
    pub heading: String,
    pub names: Vec<String>,
}

/// Groups action names by level, least strict first, leaving out empty
/// levels. All text is escaped with [`visible`].
pub fn level_groups(client: &str, provider: &str, actions: &[(Level, String)]) -> Vec<LevelGroup> {
    let client = visible(client, false);
    let provider = visible(provider, false);
    [
        (Level::None, "Without asking you:".to_string()),
        (
            Level::Prompt,
            format!("{provider} asks {client} to check with you before:"),
        ),
        (Level::Always, "Asks you every time:".to_string()),
    ]
    .into_iter()
    .map(|(level, heading)| LevelGroup {
        heading,
        names: actions
            .iter()
            .filter(|(l, _)| *l == level)
            .map(|(_, n)| visible(n, false))
            .collect(),
    })
    .filter(|g| !g.names.is_empty())
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_by_level_in_order_and_escapes() {
        let actions = [
            (Level::Always, "Send\u{202e}".to_string()),
            (Level::None, "Search".to_string()),
            (Level::None, "Read".to_string()),
        ];
        assert_eq!(
            level_groups("C", "P", &actions),
            [
                LevelGroup {
                    heading: "Without asking you:".into(),
                    names: vec!["Search".into(), "Read".into()]
                },
                LevelGroup {
                    heading: "Asks you every time:".into(),
                    names: vec!["Send\\u{202e}".into()]
                },
            ]
        );
    }

    #[test]
    fn chooser_flags_shared_names() {
        let choice = |app_id: &str, name: &str| ProviderChoice {
            app_id: app_id.into(),
            name: name.into(),
            icon: None,
        };
        let p = ChooserPrompt {
            client_name: "C\u{1b}".into(),
            providers: vec![
                choice("a.M", "Mail"),
                choice("b.M", "Mail"),
                choice("c.F", "Files"),
            ],
            reason: None,
        };
        let shared: Vec<bool> = p.providers.iter().map(|c| p.shares_name(c)).collect();
        assert_eq!(shared, [true, true, false]);
        assert_eq!(p.question(), "Which app should C\\u{1b} use?");
    }
}
