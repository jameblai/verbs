use crate::json;
use serde_json::Value;
use serde_json::value::RawValue;
pub use verbs_ui_protocol::Level;

fn level_from_confirmation(v: Option<&Value>) -> Level {
    match v.and_then(Value::as_str) {
        Some("none") => Level::None,
        Some("prompt") => Level::Prompt,
        _ => Level::Always,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    pub name: String,
    pub level: Level,
    /// The definition exactly as the provider sent it.
    pub raw: String,
    pub display_name: String,
    pub description: Option<String>,
    pub declared_args: Vec<String>,
}

fn valid_action_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 1024 && !name.contains('\0')
}

pub fn parse_action_list(text: &str) -> Vec<Action> {
    if text.len() > json::MAX_ACTION_LIST_BYTES {
        return Vec::new();
    }
    let Ok(items) = serde_json::from_str::<Vec<&RawValue>>(text) else {
        return Vec::new();
    };
    let mut candidates: Vec<Action> = Vec::new();
    let mut counts = std::collections::HashMap::new();
    for raw in items {
        let Ok(item) = serde_json::from_str::<Value>(raw.get()) else {
            continue;
        };
        let Some(name) = item
            .get("name")
            .and_then(Value::as_str)
            .filter(|n| valid_action_name(n))
        else {
            continue;
        };
        *counts.entry(name.to_string()).or_insert(0usize) += 1;
        let Some(schema) = item
            .get("inputSchema")
            .filter(|s| s.get("type").and_then(Value::as_str) == Some("object"))
        else {
            continue;
        };
        let title = item.get("title").and_then(Value::as_str).or_else(|| {
            item.get("annotations")
                .and_then(|a| a.get("title"))
                .and_then(Value::as_str)
        });
        let declared_args = match schema.get("properties") {
            Some(Value::Object(m)) => m.keys().cloned().collect(),
            _ => Vec::new(),
        };
        candidates.push(Action {
            name: name.to_string(),
            level: level_from_confirmation(item.get("confirmation")),
            raw: raw.get().to_string(),
            display_name: title.unwrap_or(name).to_string(),
            description: item
                .get("description")
                .and_then(Value::as_str)
                .map(str::to_string),
            declared_args,
        });
    }
    candidates.retain(|a| counts[&a.name] == 1);
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_name_is_title_then_annotations_title_then_name() {
        let list = parse_action_list(
            r#"[{"name":"a","title":"Title","annotations":{"title":"Annotated"},"inputSchema":{"type":"object"}},
                {"name":"b","annotations":{"title":"Annotated"},"inputSchema":{"type":"object"}},
                {"name":"c","inputSchema":{"type":"object"}}]"#,
        );
        let shown: Vec<&str> = list.iter().map(|a| a.display_name.as_str()).collect();
        assert_eq!(shown, ["Title", "Annotated", "c"]);
    }

    #[test]
    fn last_duplicate_key_wins() {
        let list = parse_action_list(
            r#"[{"name":"a","confirmation":"none","confirmation":"prompt","inputSchema":{"type":"object"}}]"#,
        );
        assert_eq!(list[0].level, Level::Prompt);
    }
}
