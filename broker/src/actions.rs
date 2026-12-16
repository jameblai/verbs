use crate::json::{self, Mode, Node, Value};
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
    pub fn from_confirmation(v: Option<&Node>) -> Level {
        match v.and_then(Node::as_str) {
            Some("none") => Level::None,
            Some("prompt") => Level::Prompt,
            _ => Level::Always,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Level::None => "none",
            Level::Prompt => "prompt",
            Level::Always => "always",
        }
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
    let Ok(Node {
        value: Value::Array(items),
        ..
    }) = json::parse(text, Mode::Lenient)
    else {
        return Vec::new();
    };
    let mut candidates: Vec<Action> = Vec::new();
    let mut counts = std::collections::HashMap::new();
    for item in &items {
        let Some(name) = item
            .get("name")
            .and_then(Node::as_str)
            .filter(|n| valid_action_name(n))
        else {
            continue;
        };
        *counts.entry(name).or_insert(0usize) += 1;
        let Some(schema) = item
            .get("inputSchema")
            .filter(|s| s.get("type").and_then(Node::as_str) == Some("object"))
        else {
            continue;
        };
        let title = item.get("title").and_then(Node::as_str).or_else(|| {
            item.get("annotations")
                .and_then(|a| a.get("title"))
                .and_then(Node::as_str)
        });
        let declared_args = match schema.get("properties").map(|p| &p.value) {
            Some(Value::Object(m)) => m.iter().map(|(k, _)| k.clone()).collect(),
            _ => Vec::new(),
        };
        candidates.push(Action {
            name: name.to_string(),
            level: Level::from_confirmation(item.get("confirmation")),
            raw: text[item.start..item.end].to_string(),
            display_name: title.unwrap_or(name).to_string(),
            description: item
                .get("description")
                .and_then(Node::as_str)
                .map(str::to_string),
            declared_args,
        });
    }
    candidates.retain(|a| counts[a.name.as_str()] == 1);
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
    fn declared_arguments_come_from_input_schema_properties() {
        let list = parse_action_list(
            r#"[{"name":"a","inputSchema":{"type":"object","properties":{"to":{},"n":{}}}}]"#,
        );
        assert_eq!(list[0].declared_args, ["to", "n"]);
    }
}
