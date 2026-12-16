use serde::de::{Deserialize, Deserializer, Error as _, MapAccess, Visitor};
use serde_json::value::RawValue;
use std::collections::HashSet;
use verbs_ui_protocol::quoted;

pub use serde_json::Error;

pub const MAX_ARGUMENT_DEPTH: usize = 64;
pub const MAX_ARGUMENTS_BYTES: usize = 1024 * 1024;
pub const MAX_RESULT_BYTES: usize = 1024 * 1024;
pub const MAX_ACTION_LIST_BYTES: usize = 4 * 1024 * 1024;

const MAX_PROMPT_VALUE_BYTES: usize = 4096;

struct Members<'a>(Vec<(String, &'a RawValue)>);

impl<'de> Deserialize<'de> for Members<'de> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct MembersVisitor;
        impl<'de> Visitor<'de> for MembersVisitor {
            type Value = Members<'de>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut members = Vec::new();
                while let Some(member) = map.next_entry()? {
                    members.push(member);
                }
                Ok(Members(members))
            }
        }
        d.deserialize_map(MembersVisitor)
    }
}

fn members(raw: &RawValue) -> Result<Vec<(String, &RawValue)>, Error> {
    let Members(members) = serde_json::from_str(raw.get())?;
    let mut seen = HashSet::new();
    if let Some((k, _)) = members.iter().find(|(k, _)| !seen.insert(k)) {
        return Err(Error::custom(format!("duplicate key {}", quoted(k))));
    }
    Ok(members)
}

fn render_checked(raw: &RawValue, depth: usize) -> Result<String, Error> {
    let text = raw.get();
    if depth > MAX_ARGUMENT_DEPTH && text.starts_with(['{', '[']) {
        return Err(Error::custom("nesting deeper than 64 levels"));
    }
    let joined = |parts: Result<Vec<String>, Error>| parts.map(|p| p.join(", "));
    Ok(match text.as_bytes()[0] {
        b'{' => {
            let rendered = members(raw)?
                .into_iter()
                .map(|(k, v)| Ok(format!("{}: {}", quoted(&k), render_checked(v, depth + 1)?)))
                .collect();
            format!("{{{}}}", joined(rendered)?)
        }
        b'[' => {
            let items: Vec<&RawValue> = serde_json::from_str(text)?;
            let rendered = items
                .into_iter()
                .map(|v| render_checked(v, depth + 1))
                .collect();
            format!("[{}]", joined(rendered)?)
        }
        b'"' => quoted(&serde_json::from_str::<String>(text)?),
        _ => text.to_string(),
    })
}

fn shortened_for_prompt(mut s: String) -> String {
    if s.len() > MAX_PROMPT_VALUE_BYTES {
        let cut = s.floor_char_boundary(MAX_PROMPT_VALUE_BYTES);
        let left_out = s.len() - cut;
        s.truncate(cut);
        s.push_str(&format!("… and {left_out} more bytes"));
    }
    s
}

/// Checks a client's arguments as the spec requires: a JSON object of at
/// most 1 MiB with no duplicate keys, no unpaired surrogate escapes and no
/// nesting deeper than [`MAX_ARGUMENT_DEPTH`]. Returns each argument's name
/// and its value as call prompts show it: numbers exactly as written, strings
/// escaped with [`quoted`], cut after 4 KiB with a note of how many bytes of
/// the rendering were left out.
pub fn check_arguments(text: &str) -> Result<Vec<(String, String)>, Error> {
    if text.len() > MAX_ARGUMENTS_BYTES {
        return Err(Error::custom("arguments are larger than 1 MiB"));
    }
    let raw: &RawValue = serde_json::from_str(text)?;
    if !raw.get().starts_with('{') {
        return Err(Error::custom("arguments are not a JSON object"));
    }
    members(raw)?
        .into_iter()
        .map(|(k, v)| Ok((k, shortened_for_prompt(render_checked(v, 2)?))))
        .collect()
}

/// Checks that a provider's result is a JSON object of at most 1 MiB.
pub fn check_result(text: &str) -> Result<(), Error> {
    if text.len() > MAX_RESULT_BYTES {
        return Err(Error::custom("result is larger than 1 MiB"));
    }
    let raw: &RawValue = serde_json::from_str(text)?;
    if !raw.get().starts_with('{') {
        return Err(Error::custom("result is not a JSON object"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_arguments_in_order_with_numbers_as_written() {
        let shown =
            check_arguments(r#" {"b":[1E5, -0.0,{"\u0061":null}], "a":"\u001b"} "#).unwrap();
        assert_eq!(
            shown,
            [
                ("b".into(), r#"[1E5, -0.0, {"a": null}]"#.into()),
                ("a".into(), r#""\u{1b}""#.into())
            ]
        );
    }

    #[test]
    fn shortens_long_argument_values_on_a_char_boundary() {
        let long = check_arguments(&format!("{{\"k\":\"a{}\"}}", "é".repeat(3000))).unwrap();
        assert_eq!(
            long[0].1,
            format!("\"a{}… and 1907 more bytes", "é".repeat(2047))
        );
    }

    #[test]
    fn results_may_repeat_keys_and_hold_unpaired_surrogates() {
        assert!(check_result(r#"{"a":1,"a":2,"s":"\ud800"}"#).is_ok());
        assert!(check_result("[]").is_err());
    }

    #[test]
    fn rejects_bad_json() {
        for bad in [
            "",
            "{",
            "{\"a\":01}",
            "{\"a\":1,}",
            "{\"a\":\"\t\"}",
            "{} x",
            "{\"a\":-}",
            "{\"a\":\"\\x\"}",
        ] {
            assert!(check_result(bad).is_err(), "{bad:?}");
            assert!(check_arguments(bad).is_err(), "{bad:?}");
        }
    }
}
