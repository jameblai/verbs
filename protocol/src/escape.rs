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

/// Whether [`visible`] keeps line feeds as line breaks or escapes them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Newlines {
    Keep,
    Escape,
}

/// `text` with Unicode control, format, line and paragraph separator
/// characters (Cc, Cf, Zl, Zp) shown as `\u{...}` escapes, except line feeds
/// with [`Newlines::Keep`].
pub fn visible(text: &str, newlines: Newlines) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if newlines == Newlines::Keep && c == '\n' {
            out.push(c);
        } else {
            push_visible(&mut out, c);
        }
    }
    out
}

/// `text` escaped with [`visible`] and set apart from the surrounding text
/// as a Unicode bidirectional isolate, for inserting into a sentence.
pub fn isolated(text: &str) -> String {
    format!("\u{2068}{}\u{2069}", visible(text, Newlines::Escape))
}

/// `text` cut to at most `max` grapheme clusters, ending with "…" when cut.
pub fn shortened(text: &str, max: usize) -> String {
    use unicode_segmentation::UnicodeSegmentation;
    let mut starts = text.grapheme_indices(true).skip(max.saturating_sub(1));
    match (starts.next(), starts.next()) {
        (Some((cut, _)), Some(_)) => format!("{}…", &text[..cut]),
        _ => text.to_string(),
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_control_format_and_separator_characters() {
        assert_eq!(
            visible("a\u{1b}[31m\u{202e}b", Newlines::Escape),
            "a\\u{1b}[31m\\u{202e}b"
        );
        assert_eq!(
            visible("a\u{2028}b\u{2029}\r\n", Newlines::Keep),
            "a\\u{2028}b\\u{2029}\\u{d}\n"
        );
        assert_eq!(visible("a\nb", Newlines::Escape), "a\\u{a}b");
        assert_eq!(quoted("t\u{2028}o\""), "\"t\\u{2028}o\\\"\"");
    }

    #[test]
    fn visible_is_idempotent() {
        for s in ["a\u{1b}[31m\u{202e}b\n\u{2068}", "\\u{1b}", "plain"] {
            let once = visible(s, Newlines::Escape);
            assert_eq!(visible(&once, Newlines::Escape), once);
            assert_eq!(visible(&once, Newlines::Keep), once);
        }
    }

    #[test]
    fn isolates_after_escaping() {
        assert_eq!(isolated("a\u{2069}"), "\u{2068}a\\u{2069}\u{2069}");
    }

    #[test]
    fn shortens_on_grapheme_boundaries() {
        assert_eq!(shortened("abc", 3), "abc");
        assert_eq!(shortened("abcd", 3), "ab…");
        assert_eq!(shortened("e\u{301}e\u{301}e\u{301}", 2), "e\u{301}…");
        assert_eq!(shortened("👩\u{200d}💻👩\u{200d}💻x", 2), "👩\u{200d}💻…");
    }
}
