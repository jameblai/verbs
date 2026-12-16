use verbs_ui_protocol::{Newlines, SettingsConnection, name_order, visible};

/// The connections of one client, as the settings window lists them.
#[derive(Debug, PartialEq)]
pub struct ClientGroup<'a> {
    pub name: String,
    pub app_id: String,
    pub connections: Vec<&'a SettingsConnection>,
}

fn same_client(a: &SettingsConnection, b: &SettingsConnection) -> bool {
    a.client_app_id == b.client_app_id && a.client_sandboxed == b.client_sandboxed
}

fn order(c: &SettingsConnection) -> ((String, &str), bool, (String, &str)) {
    (
        name_order(&c.client_name, &c.client_app_id),
        c.client_sandboxed,
        name_order(&c.provider_name, &c.provider_app_id),
    )
}

/// Groups connections by client (app ID and whether sandboxed), sorted by
/// client and then provider, each by [`name_order`], with text escaped.
pub fn by_client(list: &[SettingsConnection]) -> Vec<ClientGroup<'_>> {
    let mut sorted: Vec<&SettingsConnection> = list.iter().collect();
    sorted.sort_by(|a, b| order(a).cmp(&order(b)));
    let mut groups: Vec<ClientGroup> = Vec::new();
    for c in sorted {
        match groups.last_mut() {
            Some(g) if same_client(g.connections[0], c) => g.connections.push(c),
            _ => groups.push(ClientGroup {
                name: visible(&c.client_name, Newlines::Escape),
                app_id: visible(&c.client_app_id, Newlines::Escape),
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
            client_icon: None,
            provider_name: provider.into(),
            provider_app_id: format!("org.{provider}"),
            provider_icon: None,
            actions: vec![],
        }
    }

    #[test]
    fn groups_by_client_and_sandboxing_in_name_order() {
        let list = [
            conn("Zed", false, "Mail"),
            conn("alpha", false, "Mail"),
            conn("Claude", true, "Files"),
            conn("Claude", false, "mail"),
            conn("Claude", false, "Files"),
        ];
        let groups: Vec<(String, String, bool, Vec<&str>)> = by_client(&list)
            .into_iter()
            .map(|g| {
                let providers = g
                    .connections
                    .iter()
                    .map(|c| c.provider_name.as_str())
                    .collect();
                let sandboxed = g.connections[0].client_sandboxed;
                (g.name, g.app_id, sandboxed, providers)
            })
            .collect();
        assert_eq!(
            groups,
            [
                ("alpha".into(), "org.alpha".into(), false, vec!["Mail"]),
                (
                    "Claude".into(),
                    "org.Claude".into(),
                    false,
                    vec!["Files", "mail"]
                ),
                ("Claude".into(), "org.Claude".into(), true, vec!["Files"]),
                ("Zed".into(), "org.Zed".into(), false, vec!["Mail"]),
            ]
        );
    }

    #[test]
    fn escapes_client_text() {
        let list = [conn("C\u{202e}", false, "P")];
        let groups = by_client(&list);
        assert_eq!(
            (groups[0].name.as_str(), groups[0].app_id.as_str()),
            ("C\\u{202e}", "org.C\\u{202e}")
        );
    }
}
