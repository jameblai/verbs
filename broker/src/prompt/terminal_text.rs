use super::{CallPrompt, ChooserPrompt, ConnectionPrompt, NotRunningPrompt};
use crate::json::{Newlines, quoted, visible};

const KEEP_LAST_COLUMN_FREE: usize = 1;
const NARROWEST_WRAP: usize = 20;

fn display_columns(c: char) -> usize {
    if c.is_ascii() { 1 } else { 2 }
}

fn wrap_lines(text: &str, columns: usize) -> Vec<String> {
    let mut lines = vec![String::new()];
    let mut used = 0;
    for word in text.split_inclusive(' ') {
        let word_columns: usize = word
            .trim_end_matches(' ')
            .chars()
            .map(display_columns)
            .sum();
        if used > 0 && used + word_columns > columns {
            lines.push(String::new());
            used = 0;
        }
        for c in word.chars() {
            if used + display_columns(c) > columns {
                if c == ' ' {
                    continue;
                }
                lines.push(String::new());
                used = 0;
            }
            lines.last_mut().unwrap().push(c);
            used += display_columns(c);
        }
    }
    lines
}

fn without_isolates(text: &str) -> String {
    text.replace(['\u{2068}', '\u{2069}'], "")
}

fn push_wrapped(out: &mut String, first: &str, rest: &str, line: &str, columns: usize) {
    let width = columns
        .saturating_sub(first.len().max(rest.len()) + KEEP_LAST_COLUMN_FREE)
        .max(NARROWEST_WRAP);
    for (i, part) in wrap_lines(&without_isolates(line), width)
        .iter()
        .enumerate()
    {
        out.push_str(if i == 0 { first } else { rest });
        out.push_str(part);
        out.push('\n');
    }
}

fn quoted_block(out: &mut String, text: &str, columns: usize) {
    for line in visible(text, Newlines::Keep).lines() {
        push_wrapped(out, "  | ", "  | ", line, columns);
    }
}

fn push_reason(out: &mut String, client_name: &str, reason: &Option<String>, columns: usize) {
    if let Some(r) = reason {
        let label = without_isolates(&verbs_ui_protocol::says(client_name));
        out.push_str(&format!("\n{label}\n"));
        quoted_block(out, r, columns);
    }
}

pub fn chooser_text(p: &ChooserPrompt, columns: usize) -> String {
    let mut s = String::new();
    push_wrapped(&mut s, "", "  ", &p.question(), columns);
    if p.providers.is_empty() {
        s.push_str("  No apps with actions are running.\n");
    }
    for (i, choice) in p.providers.iter().enumerate() {
        let id = if p.shares_name(choice) {
            format!(" ({})", visible(&choice.app_id, Newlines::Escape))
        } else {
            String::new()
        };
        let line = format!("{}. {}{id}", i + 1, visible(&choice.name, Newlines::Escape));
        push_wrapped(&mut s, "  ", "     ", &line, columns);
    }
    push_reason(&mut s, &p.client_name, &p.reason, columns);
    s
}

fn app_id_line(out: &mut String, app_id: &str, columns: usize) {
    push_wrapped(
        out,
        "  ",
        "  ",
        &format!("({})", visible(app_id, Newlines::Escape)),
        columns,
    );
}

pub fn connection_text(p: &ConnectionPrompt, columns: usize) -> String {
    let mut s = String::new();
    push_wrapped(&mut s, "", "  ", &p.question(), columns);
    app_id_line(&mut s, &p.provider_app_id, columns);
    for group in p.level_groups() {
        s.push('\n');
        push_wrapped(&mut s, "", "  ", &group.heading, columns);
        push_wrapped(&mut s, "  ", "  ", &group.names.join(", "), columns);
    }
    if p.actions.is_empty() {
        s.push_str(&format!("\n{}\n", without_isolates(&p.no_actions())));
    }
    push_reason(&mut s, &p.client_name, &p.reason, columns);
    s
}

pub fn call_text(p: &CallPrompt, columns: usize) -> String {
    let mut s = String::new();
    push_wrapped(&mut s, "", "  ", &p.question(), columns);
    if let Some(id) = &p.provider_app_id {
        app_id_line(&mut s, id, columns);
    }
    if let Some(d) = &p.description {
        s.push('\n');
        quoted_block(&mut s, d, columns);
    }
    if !p.arguments.is_empty() {
        s.push('\n');
    }
    for a in &p.arguments {
        let mark = if a.declared {
            String::new()
        } else {
            format!("   {}", p.undeclared())
        };
        let line = format!("{}: {}{mark}", quoted(&a.name), a.value);
        push_wrapped(&mut s, "  ", "      ", &line, columns);
    }
    push_reason(&mut s, &p.client_name, &p.reason, columns);
    s
}

pub fn not_running_text(p: &NotRunningPrompt) -> String {
    let id = p.provider_app_id.as_ref().map_or_else(String::new, |id| {
        format!("({})\n", visible(id, Newlines::Escape))
    });
    format!("{}\n{id}", without_isolates(&p.message()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::Level;
    use crate::prompt::{PromptArgument, ProviderChoice};

    #[test]
    fn call_text_parts() {
        let t = call_text(
            &CallPrompt {
                client_name: "Claude".into(),
                provider_name: "Mail".into(),
                provider_app_id: None,
                provider_icon: None,
                action_name: "Send email".into(),
                description: Some("Sends\u{1b}[2J".into()),
                arguments: vec![
                    PromptArgument {
                        name: "to".into(),
                        value: "\"a@b\"".into(),
                        declared: true,
                    },
                    PromptArgument {
                        name: "x".into(),
                        value: "1e400".into(),
                        declared: false,
                    },
                ],
                reason: Some("because\u{2028}".into()),
            },
            80,
        );
        assert!(t.starts_with("Allow Claude to use \"Send email\" in Mail?"));
        assert!(t.contains("Sends\\u{1b}[2J"));
        assert!(t.contains("  \"to\": \"a@b\"\n"));
        assert!(t.contains("\"x\": 1e400   (not expected by Mail)"));
        assert!(t.contains("  | because\\u{2028}\n"));
        assert!(t.contains("Claude says:\n  | because"));
        assert!(!t.contains('\u{1b}'));
    }

    #[test]
    fn line_feeds_break_lines_only_inside_quoted_blocks() {
        let t = call_text(
            &CallPrompt {
                client_name: "Claude\nX".into(),
                provider_name: "Mail".into(),
                provider_app_id: Some("org.a\n.Mail".into()),
                provider_icon: None,
                action_name: "Send\nemail".into(),
                description: Some("one\ntwo\r\nthree\u{2029}four".into()),
                arguments: vec![PromptArgument {
                    name: "t\no".into(),
                    value: "\"a\\nb\"".into(),
                    declared: true,
                }],
                reason: Some("why\nnot\u{2028}".into()),
            },
            80,
        );
        assert!(t.contains("  | one\n  | two\\u{d}\n  | three\\u{2029}four\n"));
        assert!(t.contains("  | why\n  | not\\u{2028}\n"));
        assert!(t.contains("Claude\\u{a}X"));
        assert!(t.contains("Send\\u{a}email"));
        assert!(t.contains("(org.a\\u{a}.Mail)"));
        assert!(t.contains("\"t\\u{a}o\""));
    }

    #[test]
    fn connection_text_groups() {
        let t = connection_text(
            &ConnectionPrompt {
                client_name: "Claude".into(),
                provider_name: "Evolution".into(),
                provider_app_id: "org.evil.Mail".into(),
                provider_icon: None,
                actions: vec![
                    (Level::None, "Search".into()),
                    (Level::Prompt, "Archive".into()),
                    (Level::Always, "Send email".into()),
                ],
                reason: None,
                activation_token: None,
            },
            80,
        );
        assert!(t.starts_with("Allow Claude to use Evolution?\n  (org.evil.Mail)\n"));
        assert!(t.contains("Without asking you:\n  Search"));
        assert!(t.contains("Evolution asks Claude to check with you before:\n  Archive"));
        assert!(t.contains("Asks you every time:\n  Send email"));
    }

    #[test]
    fn quoted_blocks_mark_every_wrapped_line() {
        let long = format!(
            "{} {}\n{}",
            "word ".repeat(30),
            "x".repeat(100),
            "é".repeat(50)
        );
        let t = call_text(
            &CallPrompt {
                client_name: "Claude".into(),
                provider_name: "Mail".into(),
                provider_app_id: None,
                provider_icon: None,
                action_name: "Send".into(),
                description: Some(long.clone()),
                arguments: vec![],
                reason: Some(long),
            },
            40,
        );
        let quoted: Vec<&str> = t
            .lines()
            .filter(|l| l.contains("word") || l.contains('x') || l.contains('é'))
            .collect();
        assert!(quoted.len() > 10);
        for line in quoted {
            assert!(line.starts_with("  | "), "{line:?}");
            assert!(
                line.chars().map(display_columns).sum::<usize>() < 40,
                "{line:?}"
            );
        }
    }

    #[test]
    fn long_argument_values_wrap_with_an_indent() {
        let t = call_text(
            &CallPrompt {
                client_name: "Claude".into(),
                provider_name: "Mail".into(),
                provider_app_id: None,
                provider_icon: None,
                action_name: "Send".into(),
                description: None,
                arguments: vec![PromptArgument {
                    name: "body".into(),
                    value: format!("\"{}\"", "y ".repeat(40)),
                    declared: true,
                }],
                reason: None,
            },
            40,
        );
        let lines: Vec<&str> = t.lines().filter(|l| l.contains('y')).collect();
        assert!(lines[0].starts_with("  \"body\": \"y y"));
        assert!(lines.len() > 1 && lines[1..].iter().all(|l| l.starts_with("      y")));
    }

    #[test]
    fn chooser_shows_app_ids_only_for_shared_names() {
        let choice = |id: &str, name: &str| ProviderChoice {
            app_id: id.into(),
            name: name.into(),
            icon: None,
        };
        let t = chooser_text(
            &ChooserPrompt {
                client_name: "Claude".into(),
                providers: vec![
                    choice("org.a.Mail", "Mail"),
                    choice("org.b.Mail", "Mail"),
                    choice("org.c.Files", "Files"),
                ],
                reason: None,
            },
            80,
        );
        assert!(t.contains("1. Mail (org.a.Mail)\n  2. Mail (org.b.Mail)\n  3. Files\n"));
    }

    #[test]
    fn terminal_text_has_no_isolates_and_names_shared_providers() {
        let t = not_running_text(&NotRunningPrompt {
            client_name: "Claude".into(),
            provider_name: "Mail".into(),
            provider_app_id: Some("org.b.Mail".into()),
            provider_icon: None,
        });
        assert_eq!(
            t,
            "Claude wants to use Mail, which is not open.\nOpen Mail, then ask Claude again.\n(org.b.Mail)\n"
        );
    }
}
