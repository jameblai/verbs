//! Provider action lists (spec Sections 5 and 7).

use crate::json::{self, Mode, Node, Value};
use serde::{Deserialize, Serialize};

/// Confirmation level (spec Section 7). Ordered from least to most strict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    None,
    Prompt,
    Always,
}

impl Level {
    /// The level for a `confirmation` value. Absent or unknown values are
    /// `always` (spec Section 5.2).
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

/// One valid action definition.
#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    pub name: String,
    pub level: Level,
    /// The definition exactly as the provider sent it.
    pub raw: String,
    /// Name shown to the user: `title`, then `annotations.title`, then
    /// `name` (spec Section 5.1).
    pub display_name: String,
    pub description: Option<String>,
    /// Names in `inputSchema.properties`, to mark undeclared arguments in
    /// call prompts (spec Section 8.2).
    pub declared_args: Vec<String>,
}

fn name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 1024 && !name.contains('\0')
}

/// Parses and filters a provider's `ListActions` reply (spec Section 5.2 and
/// the size limit in Section 10).
// SPEC-QUESTION: Section 5.2 does not say what happens when the reply is
// not JSON or not an array, or nests too deeply to parse safely. The broker
// then treats the provider as having no actions, like an oversized list.
// Duplicate keys inside a definition are not a reason to drop it (5.2 allows
// no other reasons); the last one is used, as in ECMAScript's JSON.parse.
pub fn parse_action_list(text: &str) -> Vec<Action> {
    if text.len() > json::MAX_ACTION_LIST_BYTES {
        return Vec::new();
    }
    let Ok(root) = json::parse(text, Mode::Lenient) else {
        return Vec::new();
    };
    let Value::Array(items) = root.value else {
        return Vec::new();
    };
    let mut candidates: Vec<Action> = Vec::new();
    // SPEC-QUESTION: Section 5.2 says two entries with the same name are both
    // dropped, but not whether an entry already dropped for a bad
    // inputSchema still counts. It does here (the stricter reading).
    let mut counts = std::collections::HashMap::new();
    for item in &items {
        if !matches!(item.value, Value::Object(_)) {
            continue;
        }
        let Some(name) = item.get("name").and_then(Node::as_str) else {
            continue;
        };
        if !name_ok(name) {
            continue;
        }
        *counts.entry(name.to_string()).or_insert(0usize) += 1;
        let Some(schema) = item.get("inputSchema") else {
            continue;
        };
        if !matches!(schema.value, Value::Object(_))
            || schema.get("type").and_then(Node::as_str) != Some("object")
        {
            continue;
        }
        let title = item
            .get("title")
            .and_then(Node::as_str)
            .or_else(|| item.get("annotations").and_then(|a| a.get("title")).and_then(Node::as_str));
        let declared_args = match schema.get("properties").map(|p| &p.value) {
            Some(Value::Object(m)) => m.iter().map(|(k, _)| k.clone()).collect(),
            _ => Vec::new(),
        };
        candidates.push(Action {
            name: name.to_string(),
            level: Level::from_confirmation(item.get("confirmation")),
            raw: text[item.start..item.end].to_string(),
            display_name: title.unwrap_or(name).to_string(),
            description: item.get("description").and_then(Node::as_str).map(str::to_string),
            declared_args,
        });
    }
    candidates.retain(|a| counts[&a.name] == 1);
    candidates
}
