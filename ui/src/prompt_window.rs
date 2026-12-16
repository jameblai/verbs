use crate::input_guard::guard_input;
use crate::widgets::{
    bold, button_row, column, escape_closes, padded, scrolled, section, styled, text,
};
use gtk::prelude::*;
use verbs_ui_protocol::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, NotRunningPrompt, PromptReply, PromptRequest,
    quoted, says, visible,
};

const MAX_CONTENT_HEIGHT: i32 = 420;

/// Writes `reply` to stdout as one JSON line and exits.
pub fn send_reply(reply: &PromptReply) -> ! {
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let written = serde_json::to_writer(&mut out, reply).is_ok()
        && out.write_all(b"\n").and_then(|()| out.flush()).is_ok();
    std::process::exit(if written { 0 } else { 1 })
}

/// Shows the window for `request`. Its buttons answer with [`send_reply`];
/// closing it denies, cancels or dismisses.
pub fn show_prompt(request: PromptRequest) {
    match request {
        PromptRequest::Chooser(p) => chooser(&p),
        PromptRequest::Connection(p) => connection(&p),
        PromptRequest::Call(p) => call(&p),
        PromptRequest::NotRunning(p) => not_running(&p),
    }
}

fn claim(content: &gtk::Box, client_name: &str, reason: &Option<String>) {
    if let Some(r) = reason {
        content.append(&section(&says(client_name), &text(&visible(r, true))));
    }
}

fn button(label: &str, reply: PromptReply) -> gtk::Button {
    let b = gtk::Button::with_label(label);
    b.connect_clicked(move |_| send_reply(&reply));
    b
}

fn present(
    question: &str,
    content: &gtk::Box,
    safe: &gtk::Button,
    others: &[&gtk::Button],
    on_close: PromptReply,
) {
    let body = column(12);
    padded(&body, 18);
    body.append(&bold(question));
    body.append(&scrolled(content, MAX_CONTENT_HEIGHT));
    let buttons: Vec<&gtk::Button> = std::iter::once(safe)
        .chain(others.iter().copied())
        .collect();
    body.append(&button_row(&buttons));
    let window = gtk::Window::builder()
        .title(question)
        .default_width(520)
        .child(&body)
        .build();
    escape_closes(&window);
    window.connect_close_request(move |_| send_reply(&on_close));
    window.set_default_widget(Some(safe));
    let inputs = buttons.iter().map(|b| (*b).clone().upcast()).collect();
    guard_input(&window, inputs, safe.upcast_ref());
    window.present();
}

fn chooser(p: &ChooserPrompt) {
    let content = column(12);
    let list = gtk::ListBox::new();
    for c in &p.providers {
        let row = column(2);
        padded(&row, 6);
        row.append(&text(&visible(&c.name, false)));
        if p.shares_name(c) {
            row.append(&styled(
                &format!("({})", visible(&c.app_id, false)),
                "dim-label",
            ));
        }
        list.append(&row);
    }
    if p.providers.is_empty() {
        content.append(&text("No apps with actions are running."));
    } else {
        content.append(&list);
    }
    claim(&content, &p.client_name, &p.reason);
    let cancel = button("Cancel", PromptReply::Cancelled);
    let pick = gtk::Button::with_label("Continue");
    let ids: Vec<String> = p.providers.iter().map(|c| c.app_id.clone()).collect();
    pick.connect_clicked(move |_| {
        let picked = list
            .selected_row()
            .and_then(|r| ids.get(usize::try_from(r.index()).ok()?));
        if let Some(id) = picked {
            send_reply(&PromptReply::Picked(id.clone()));
        }
    });
    present(
        &p.question(),
        &content,
        &cancel,
        &[&pick],
        PromptReply::Cancelled,
    );
}

fn connection(p: &ConnectionPrompt) {
    let content = column(12);
    content.append(&styled(
        &format!("({})", visible(&p.provider_app_id, false)),
        "dim-label",
    ));
    for g in p.level_groups() {
        let group = column(4);
        group.append(&bold(&g.heading));
        let names = text(&g.names.join(", "));
        names.set_margin_start(12);
        group.append(&names);
        content.append(&group);
    }
    if p.actions.is_empty() {
        content.append(&text(&p.no_actions()));
    }
    claim(&content, &p.client_name, &p.reason);
    allow_or_deny(&p.question(), &content);
}

fn call(p: &CallPrompt) {
    let content = column(12);
    if let Some(d) = &p.description {
        let title = format!("Description from {}", visible(&p.provider_name, false));
        content.append(&section(&title, &text(&visible(d, true))));
    }
    if !p.arguments.is_empty() {
        let grid = gtk::Grid::builder()
            .column_spacing(12)
            .row_spacing(6)
            .build();
        for (row, a) in (0..).zip(&p.arguments) {
            let name = text(&quoted(&a.name));
            name.set_valign(gtk::Align::Start);
            let value = column(2);
            value.append(&text(&a.value));
            if !a.declared {
                value.append(&styled(&p.undeclared(), "warning"));
            }
            grid.attach(&name, 0, row, 1, 1);
            grid.attach(&value, 1, row, 1, 1);
        }
        content.append(&section("Arguments", &grid));
    }
    claim(&content, &p.client_name, &p.reason);
    allow_or_deny(&p.question(), &content);
}

fn allow_or_deny(question: &str, content: &gtk::Box) {
    let deny = button("Deny", PromptReply::Deny);
    let allow = button("Allow", PromptReply::Allow);
    present(question, content, &deny, &[&allow], PromptReply::Deny);
}

fn not_running(p: &NotRunningPrompt) {
    let content = column(12);
    content.append(&text(&p.message()));
    let ok = button("OK", PromptReply::Closed);
    let title = format!("{} is not open", visible(&p.provider_name, false));
    present(&title, &content, &ok, &[], PromptReply::Closed);
}
