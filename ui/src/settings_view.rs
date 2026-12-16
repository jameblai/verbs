use verbs_ui_protocol::{SettingsConnection, visible};

/// The connections of one client, as the settings window lists them.
#[derive(Debug, PartialEq)]
pub struct ClientGroup<'a> {
    pub name: String,
    /// The app ID, and whether the client is sandboxed.
    pub caption: String,
    pub connections: Vec<&'a SettingsConnection>,
}

fn same_client(a: &SettingsConnection, b: &SettingsConnection) -> bool {
    a.client_app_id == b.client_app_id && a.client_sandboxed == b.client_sandboxed
}

fn caption(c: &SettingsConnection) -> String {
    let id = visible(&c.client_app_id, false);
    if c.client_sandboxed {
        format!("({id}, sandboxed)")
    } else {
        format!("({id})")
    }
}

/// Groups connections by client (app ID and whether sandboxed), sorted by
/// client and then provider name, with text escaped.
pub fn by_client(list: &[SettingsConnection]) -> Vec<ClientGroup<'_>> {
    let mut sorted: Vec<&SettingsConnection> = list.iter().collect();
    sorted.sort_by_key(|c| {
        (
            &c.client_name,
            &c.client_app_id,
            c.client_sandboxed,
            &c.provider_name,
        )
    });
    let mut groups: Vec<ClientGroup> = Vec::new();
    for c in sorted {
        match groups.last_mut() {
            Some(g) if same_client(g.connections[0], c) => g.connections.push(c),
            _ => groups.push(ClientGroup {
                name: visible(&c.client_name, false),
                caption: caption(c),
                connections: vec![c],
            }),
        }
    }
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn(client: &str, sandboxed: bool, provider: &str) -> SettingsConnection {
        SettingsConnection {
            client_name: client.into(),
            client_app_id: format!("org.{client}"),
            client_sandboxed: sandboxed,
            provider_name: provider.into(),
            provider_app_id: format!("org.{provider}"),
            actions: vec![],
        }
    }

    #[test]
    fn groups_by_client_and_sandboxing_in_name_order() {
        let list = [
            conn("Zed", false, "Mail"),
            conn("Claude", false, "Mail"),
            conn("Claude", true, "Files"),
            conn("Claude", false, "Files"),
        ];
        let groups: Vec<(String, String, Vec<&str>)> = by_client(&list)
            .into_iter()
            .map(|g| {
                let providers = g
                    .connections
                    .iter()
                    .map(|c| c.provider_name.as_str())
                    .collect();
                (g.name, g.caption, providers)
            })
            .collect();
        assert_eq!(
            groups,
            [
                (
                    "Claude".into(),
                    "(org.Claude)".into(),
                    vec!["Files", "Mail"]
                ),
                (
                    "Claude".into(),
                    "(org.Claude, sandboxed)".into(),
                    vec!["Files"]
                ),
                ("Zed".into(), "(org.Zed)".into(), vec!["Mail"]),
            ]
        );
    }

    #[test]
    fn escapes_client_text() {
        let list = [conn("C\u{202e}", false, "P")];
        let groups = by_client(&list);
        assert_eq!(
            (groups[0].name.as_str(), groups[0].caption.as_str()),
            ("C\\u{202e}", "(org.C\\u{202e})")
        );
    }
}
