use crate::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, Level, Newlines, NotRunningPrompt, ProviderChoice,
    isolated, visible,
};

impl ChooserPrompt {
    /// The chooser's question.
    pub fn question(&self) -> String {
        format!("Which app should {} use?", isolated(&self.client_name))
    }

    /// The line under the chooser's question.
    pub fn explanation(&self) -> String {
        format!(
            "{} will ask to use the app you pick.",
            isolated(&self.client_name)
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
            isolated(&self.client_name),
            isolated(&self.provider_name)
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
            isolated(&self.provider_name)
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
            isolated(&self.client_name),
            isolated(&self.action_name),
            isolated(&self.provider_name)
        )
    }

    /// The line under the call prompt's question.
    pub fn explanation(&self) -> String {
        format!(
            "{} asks you to confirm this action every time.",
            isolated(&self.provider_name)
        )
    }

    /// The heading of the action's description.
    pub fn description_heading(&self) -> String {
        format!("Description from {}", isolated(&self.provider_name))
    }

    /// The mark on an argument not declared in the action's input schema.
    pub fn undeclared(&self) -> String {
        format!("(not expected by {})", isolated(&self.provider_name))
    }
}

impl NotRunningPrompt {
    /// The not-running window's title.
    pub fn title(&self) -> String {
        format!("{} is not open", isolated(&self.provider_name))
    }

    /// The line under the not-running window's title.
    pub fn explanation(&self) -> String {
        format!(
            "Open {}, then ask {} again.",
            isolated(&self.provider_name),
            isolated(&self.client_name)
        )
    }

    /// The not-running text on a terminal.
    pub fn message(&self) -> String {
        format!(
            "{} wants to use {}, which is not open.\n{}",
            isolated(&self.client_name),
            isolated(&self.provider_name),
            self.explanation()
        )
    }
}

/// The label of the client's reason, which is the client's claim.
pub fn says(client_name: &str) -> String {
    format!("{} says:", isolated(client_name))
}

/// The order in which the chooser and the settings window list apps: by
/// name ignoring case, then by app ID.
pub fn name_order<'a>(name: &str, app_id: &'a str) -> (String, &'a str) {
    (name.to_lowercase(), app_id)
}

/// The actions at one confirmation level, under their heading.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LevelGroup {
    pub heading: String,
    pub names: Vec<String>,
}

/// Groups action names by level, least strict first, leaving out empty
/// levels. Names are escaped with [`visible`] and inserted names with [`isolated`].
pub fn level_groups(client: &str, provider: &str, actions: &[(Level, String)]) -> Vec<LevelGroup> {
    let client = isolated(client);
    let provider = isolated(provider);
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
            .map(|(_, n)| visible(n, Newlines::Escape))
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
        assert_eq!(
            p.question(),
            "Which app should \u{2068}C\\u{1b}\u{2069} use?"
        );
    }

    #[test]
    fn isolates_inserted_names() {
        let p = NotRunningPrompt {
            client_name: "C".into(),
            provider_name: "بريد".into(),
            provider_app_id: None,
            provider_icon: None,
        };
        assert_eq!(p.title(), "\u{2068}بريد\u{2069} is not open");
        assert_eq!(
            level_groups("C", "P", &[(Level::Prompt, "A".into())])[0].heading,
            "\u{2068}P\u{2069} asks \u{2068}C\u{2069} to check with you before:"
        );
    }

    #[test]
    fn orders_names_ignoring_case_then_app_id() {
        let mut apps = [
            ("mail", "b"),
            ("Mail", "a"),
            ("Zed", "z"),
            ("akregator", "k"),
        ];
        apps.sort_by(|x, y| name_order(x.0, x.1).cmp(&name_order(y.0, y.1)));
        assert_eq!(
            apps,
            [
                ("akregator", "k"),
                ("Mail", "a"),
                ("mail", "b"),
                ("Zed", "z")
            ]
        );
    }
}
