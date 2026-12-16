//! A small JSON parser (RFC 8259) that keeps what the broker needs and
//! serde_json does not give: the raw text of every number, the byte span of
//! every value, and the checks of spec Section 9.3 (duplicate keys after
//! unescaping, unpaired surrogate escapes, nesting depth).

// Spec §9.3 and §10.
pub const MAX_ARGUMENT_DEPTH: usize = 64;
pub const MAX_ARGUMENTS_BYTES: usize = 1024 * 1024;
pub const MAX_RESULT_BYTES: usize = 1024 * 1024;
pub const MAX_ACTION_LIST_BYTES: usize = 4 * 1024 * 1024;

const STACK_GUARD_DEPTH: usize = 512;
const HIGH_SURROGATES: std::ops::Range<u32> = 0xD800..0xDC00;
const LOW_SURROGATES: std::ops::Range<u32> = 0xDC00..0xE000;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    /// The number exactly as written.
    Number(String),
    String(String),
    Array(Vec<Node>),
    Object(Vec<(String, Node)>),
}

/// A value with its byte span in the source text.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub value: Value,
    pub start: usize,
    pub end: usize,
}

impl Node {
    /// Looks up a member of an object. With duplicate keys (lenient mode
    /// only), the last one wins, as in ECMAScript's `JSON.parse`.
    pub fn get(&self, key: &str) -> Option<&Node> {
        match &self.value {
            Value::Object(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match &self.value {
            Value::String(s) => Some(s),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Client arguments: duplicate keys, unpaired surrogates and nesting
    /// deeper than `max_depth` are errors.
    Strict { max_depth: usize },
    /// Provider data: duplicate keys are kept (last wins on lookup) and
    /// unpaired surrogates become U+FFFD. Nesting is bounded only to protect
    /// the stack.
    Lenient,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError(pub String);

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

pub fn parse(text: &str, mode: Mode) -> Result<Node, ParseError> {
    let mut p = Parser {
        s: text.as_bytes(),
        text,
        i: 0,
        mode,
    };
    p.ws();
    let v = p.value(1)?;
    p.ws();
    if p.i != p.s.len() {
        return Err(p.err("trailing characters"));
    }
    Ok(v)
}

pub fn check_arguments(text: &str) -> Result<Node, ParseError> {
    if text.len() > MAX_ARGUMENTS_BYTES {
        return Err(ParseError("arguments are larger than 1 MiB".into()));
    }
    let node = parse(
        text,
        Mode::Strict {
            max_depth: MAX_ARGUMENT_DEPTH,
        },
    )?;
    if !matches!(node.value, Value::Object(_)) {
        return Err(ParseError("arguments are not a JSON object".into()));
    }
    Ok(node)
}

pub fn check_result(text: &str) -> Result<(), ParseError> {
    if text.len() > MAX_RESULT_BYTES {
        return Err(ParseError("result is larger than 1 MiB".into()));
    }
    let node = parse(text, Mode::Lenient)?;
    if !matches!(node.value, Value::Object(_)) {
        return Err(ParseError("result is not a JSON object".into()));
    }
    Ok(())
}

struct Parser<'a> {
    s: &'a [u8],
    text: &'a str,
    i: usize,
    mode: Mode,
}

impl<'a> Parser<'a> {
    fn err(&self, msg: &str) -> ParseError {
        ParseError(format!("{msg} at byte {}", self.i))
    }

    fn ws(&mut self) {
        while self.i < self.s.len() && matches!(self.s[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }

    fn max_depth(&self) -> usize {
        match self.mode {
            Mode::Strict { max_depth } => max_depth,
            Mode::Lenient => STACK_GUARD_DEPTH,
        }
    }

    fn value(&mut self, depth: usize) -> Result<Node, ParseError> {
        if depth > self.max_depth() && matches!(self.peek(), Some(b'{' | b'[')) {
            return Err(self.err("nesting too deep"));
        }
        let start = self.i;
        let value = match self.peek() {
            Some(b'{') => self.object(depth)?,
            Some(b'[') => self.array(depth)?,
            Some(b'"') => Value::String(self.string()?),
            Some(b't') => self.literal("true", Value::Bool(true))?,
            Some(b'f') => self.literal("false", Value::Bool(false))?,
            Some(b'n') => self.literal("null", Value::Null)?,
            Some(b'-' | b'0'..=b'9') => self.number()?,
            _ => return Err(self.err("expected a value")),
        };
        Ok(Node {
            value,
            start,
            end: self.i,
        })
    }

    fn literal(&mut self, word: &str, v: Value) -> Result<Value, ParseError> {
        if self.s[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Ok(v)
        } else {
            Err(self.err("invalid literal"))
        }
    }

    fn number(&mut self) -> Result<Value, ParseError> {
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        match self.peek() {
            Some(b'0') => self.i += 1,
            Some(b'1'..=b'9') => self.digits(),
            _ => return Err(self.err("invalid number")),
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.err("invalid number"));
            }
            self.digits();
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.err("invalid number"));
            }
            self.digits();
        }
        Ok(Value::Number(self.text[start..self.i].to_string()))
    }

    fn digits(&mut self) {
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.i += 1;
        }
    }

    fn hex4(&mut self) -> Result<u32, ParseError> {
        let h = self
            .text
            .get(self.i..self.i + 4)
            .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
        let h = h.ok_or_else(|| self.err("invalid \\u escape"))?;
        self.i += 4;
        Ok(u32::from_str_radix(h, 16).unwrap())
    }

    fn string(&mut self) -> Result<String, ParseError> {
        self.i += 1;
        let mut out = String::new();
        loop {
            let run_start = self.i;
            while let Some(b) = self.peek() {
                if b == b'"' || b == b'\\' || b < 0x20 {
                    break;
                }
                self.i += 1;
            }
            out.push_str(&self.text[run_start..self.i]);
            match self.peek() {
                None => return Err(self.err("unterminated string")),
                Some(b'"') => {
                    self.i += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.i += 1;
                    let e = self.peek().ok_or_else(|| self.err("unterminated escape"))?;
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let cu = self.hex4()?;
                            if HIGH_SURROGATES.contains(&cu) {
                                let save = self.i;
                                let mut paired = None;
                                if self.s[self.i..].starts_with(b"\\u") {
                                    self.i += 2;
                                    let lo = self.hex4()?;
                                    if LOW_SURROGATES.contains(&lo) {
                                        paired =
                                            Some(0x10000 + ((cu - 0xD800) << 10) + (lo - 0xDC00));
                                    } else {
                                        self.i = save;
                                    }
                                }
                                match paired {
                                    Some(c) => out.push(char::from_u32(c).unwrap()),
                                    None => self.unpaired(&mut out)?,
                                }
                            } else if LOW_SURROGATES.contains(&cu) {
                                self.unpaired(&mut out)?;
                            } else {
                                out.push(char::from_u32(cu).unwrap());
                            }
                        }
                        _ => return Err(self.err("invalid escape")),
                    }
                }
                Some(_) => return Err(self.err("unescaped control character in string")),
            }
        }
    }

    fn unpaired(&self, out: &mut String) -> Result<(), ParseError> {
        match self.mode {
            Mode::Strict { .. } => Err(self.err("unpaired surrogate escape")),
            Mode::Lenient => {
                out.push('\u{FFFD}');
                Ok(())
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, ParseError> {
        self.i += 1;
        let mut items = Vec::new();
        self.ws();
        if self.peek() == Some(b']') {
            self.i += 1;
            return Ok(Value::Array(items));
        }
        loop {
            self.ws();
            items.push(self.value(depth + 1)?);
            self.ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b']') => {
                    self.i += 1;
                    return Ok(Value::Array(items));
                }
                _ => return Err(self.err("expected ',' or ']'")),
            }
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, ParseError> {
        self.i += 1;
        let mut members: Vec<(String, Node)> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        self.ws();
        if self.peek() == Some(b'}') {
            self.i += 1;
            return Ok(Value::Object(members));
        }
        loop {
            self.ws();
            if self.peek() != Some(b'"') {
                return Err(self.err("expected a member name"));
            }
            let key = self.string()?;
            if matches!(self.mode, Mode::Strict { .. }) && !seen.insert(key.clone()) {
                return Err(self.err("duplicate key"));
            }
            self.ws();
            if self.peek() != Some(b':') {
                return Err(self.err("expected ':'"));
            }
            self.i += 1;
            self.ws();
            let v = self.value(depth + 1)?;
            members.push((key, v));
            self.ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b'}') => {
                    self.i += 1;
                    return Ok(Value::Object(members));
                }
                _ => return Err(self.err("expected ',' or '}'")),
            }
        }
    }
}

fn shown_escaped(c: char) -> bool {
    if c.is_control() {
        return true;
    }
    const CF_ZL_ZP: &[(u32, u32)] = &[
        (0x00AD, 0x00AD),
        (0x0600, 0x0605),
        (0x061C, 0x061C),
        (0x06DD, 0x06DD),
        (0x070F, 0x070F),
        (0x0890, 0x0891),
        (0x08E2, 0x08E2),
        (0x180E, 0x180E),
        (0x200B, 0x200F),
        (0x2028, 0x202E),
        (0x2060, 0x2064),
        (0x2066, 0x206F),
        (0xFEFF, 0xFEFF),
        (0xFFF9, 0xFFFB),
        (0x110BD, 0x110BD),
        (0x110CD, 0x110CD),
        (0x13430, 0x1343F),
        (0x1BCA0, 0x1BCA3),
        (0x1D173, 0x1D17A),
        (0xE0001, 0xE0001),
        (0xE0020, 0xE007F),
    ];
    let u = c as u32;
    CF_ZL_ZP.iter().any(|&(lo, hi)| (lo..=hi).contains(&u))
}

fn push_visible(out: &mut String, c: char) {
    if shown_escaped(c) {
        out.push_str(&format!("\\u{{{:x}}}", c as u32));
    } else {
        out.push(c);
    }
}

pub fn visible(text: &str, keep_newlines: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if keep_newlines && c == '\n' {
            out.push(c);
        } else {
            push_visible(&mut out, c);
        }
    }
    out
}

/// `s` in double quotes, escaped like a JSON string but with [`visible`]'s escapes.
pub fn quoted(s: &str) -> String {
    let mut out = String::from('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c => push_visible(&mut out, c),
        }
    }
    out.push('"');
    out
}

pub fn render_for_prompt(node: &Node) -> String {
    match &node.value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.clone(),
        Value::String(s) => quoted(s),
        Value::Array(items) => format!(
            "[{}]",
            items
                .iter()
                .map(render_for_prompt)
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Value::Object(members) => {
            let members: Vec<String> = members
                .iter()
                .map(|(k, v)| format!("{}: {}", quoted(k), render_for_prompt(v)))
                .collect();
            format!("{{{}}}", members.join(", "))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lenient_keeps_duplicates_last_wins() {
        let n = parse("{\"a\":1,\"a\":2,\"s\":\"\\ud800\"}", Mode::Lenient).unwrap();
        assert_eq!(n.get("a").unwrap().value, Value::Number("2".into()));
        assert_eq!(n.get("s").unwrap().as_str(), Some("\u{FFFD}"));
    }

    #[test]
    fn visible_escapes() {
        assert_eq!(
            visible("a\u{1b}[31m\u{202e}b", false),
            "a\\u{1b}[31m\\u{202e}b"
        );
        assert_eq!(
            visible("a\u{2028}b\u{2029}\n", true),
            "a\\u{2028}b\\u{2029}\n"
        );
        assert_eq!(quoted("t\u{2028}o\""), "\"t\\u{2028}o\\\"\"");
        assert_eq!(
            render_for_prompt(&parse("{\"k\":\"x\\n\"}", Mode::Lenient).unwrap()),
            "{\"k\": \"x\\u{a}\"}"
        );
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
        ] {
            assert!(parse(bad, Mode::Lenient).is_err(), "{bad:?}");
        }
    }
}
