use crate::input_guard::guard_input;
use crate::widgets::{
    app_icon, app_id, column, dim, escape_closes, load_css, margins, quote, row, scrolled,
    separator, styled, text,
};
use gtk::prelude::*;
use verbs_ui_protocol::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, NotRunningPrompt, PromptReply, PromptRequest,
    quoted, says, visible,
};

const MAX_CONTENT_HEIGHT: i32 = 360;
const ICON_SIZE: i32 = 64;
const CHOOSER_ICON: &str = "system-search-symbolic";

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
    load_css();
    match request {
        PromptRequest::Chooser(p) => chooser(&p),
        PromptRequest::Connection(p) => connection(&p),
        PromptRequest::Call(p) => call(&p),
        PromptRequest::NotRunning(p) => not_running(&p),
    }
}

struct Header {
    icon: gtk::Image,
    title: String,
    app_id: Option<String>,
    explanation: String,
}

fn centred(label: gtk::Label) -> gtk::Label {
    label.set_xalign(0.5);
    label.set_justify(gtk::Justification::Center);
    label
}

fn header(h: Header) -> gtk::Box {
    let b = column(6);
    h.icon.set_margin_bottom(12);
    b.append(&h.icon);
    b.append(&centred(styled(&h.title, &["verbs-title"])));
    if let Some(id) = &h.app_id {
        b.append(&centred(app_id(&visible(id, false), "")));
    }
    b.append(&centred(dim(&h.explanation)));
    b
}

fn section(heading: &str, content: &impl IsA<gtk::Widget>) -> gtk::Box {
    let s = column(6);
    s.append(&dim(heading));
    s.append(content);
    s
}

fn claim(body: &gtk::Box, client_name: &str, reason: &Option<String>) {
    if let Some(r) = reason {
        body.append(&section(&says(client_name), &quote(&visible(r, true))));
    }
}

fn button(label: &str, reply: PromptReply) -> gtk::Button {
    let b = gtk::Button::with_label(label);
    b.connect_clicked(move |_| send_reply(&reply));
    b
}

fn present(
    h: Header,
    body: &gtk::Box,
    safe: &gtk::Button,
    others: &[&gtk::Button],
    on_close: PromptReply,
) {
    let title = h.title.clone();
    let header = header(h);
    let content = column(0);
    margins(&header, 12, 24);
    header.set_margin_bottom(18);
    content.append(&header);
    if body.first_child().is_some() {
        margins(body, 18, 24);
        content.append(&separator());
        content.append(&scrolled(body, MAX_CONTENT_HEIGHT));
        content.append(&separator());
    }
    let buttons = row(8);
    buttons.set_halign(gtk::Align::End);
    margins(&buttons, 18, 24);
    safe.add_css_class("suggested-action");
    let all: Vec<&gtk::Button> = std::iter::once(safe)
        .chain(others.iter().copied())
        .collect();
    for b in &all {
        b.set_width_request(88);
        buttons.append(*b);
    }
    content.append(&buttons);
    let titlebar = gtk::HeaderBar::new();
    titlebar.add_css_class("flat");
    titlebar.set_title_widget(Some(&gtk::Box::new(gtk::Orientation::Horizontal, 0)));
    let window = gtk::Window::builder()
        .default_width(460)
        .resizable(false)
        .title(title)
        .titlebar(&titlebar)
        .child(&content)
        .build();
    escape_closes(&window);
    window.connect_close_request(move |_| send_reply(&on_close));
    window.set_default_widget(Some(safe));
    let inputs = all.iter().map(|b| (*b).clone().upcast()).collect();
    guard_input(&window, inputs, safe.upcast_ref());
    window.present();
}

fn chooser(p: &ChooserPrompt) {
    let body = column(18);
    let list = gtk::ListBox::new();
    for c in &p.providers {
        let r = row(12);
        margins(&r, 6, 6);
        r.append(&app_icon(c.icon.as_deref(), 32));
        let names = column(2);
        names.set_valign(gtk::Align::Center);
        names.append(&text(&visible(&c.name, false)));
        if p.shares_name(c) {
            names.append(&app_id(&visible(&c.app_id, false), ""));
        }
        r.append(&names);
        list.append(&r);
    }
    if p.providers.is_empty() {
        body.append(&text("No apps with actions are running."));
    } else {
        body.append(&list);
    }
    claim(&body, &p.client_name, &p.reason);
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
    let header = Header {
        icon: app_icon(Some(CHOOSER_ICON), ICON_SIZE),
        title: p.question(),
        app_id: None,
        explanation: p.explanation(),
    };
    present(header, &body, &cancel, &[&pick], PromptReply::Cancelled);
}

fn connection(p: &ConnectionPrompt) {
    let body = column(18);
    for g in p.level_groups() {
        let names = column(4);
        for n in &g.names {
            names.append(&text(n));
        }
        body.append(&section(&g.heading, &names));
    }
    if p.actions.is_empty() {
        body.append(&text(&p.no_actions()));
    }
    claim(&body, &p.client_name, &p.reason);
    let header = Header {
        icon: app_icon(p.provider_icon.as_deref(), ICON_SIZE),
        title: p.question(),
        app_id: Some(p.provider_app_id.clone()),
        explanation: p.explanation().into(),
    };
    allow_or_deny(header, &body);
}

fn undeclared_mark(p: &CallPrompt) -> gtk::Box {
    let mark = row(6);
    let icon = gtk::Image::from_icon_name("dialog-warning-symbolic");
    icon.add_css_class("warning");
    icon.set_valign(gtk::Align::Start);
    mark.append(&icon);
    mark.append(&styled(&p.undeclared(), &["warning"]));
    mark
}

fn call(p: &CallPrompt) {
    let body = column(18);
    if let Some(d) = &p.description {
        body.append(&section(&p.description_heading(), &text(&visible(d, true))));
    }
    if !p.arguments.is_empty() {
        let grid = gtk::Grid::builder()
            .column_spacing(18)
            .row_spacing(8)
            .build();
        for (i, a) in (0..).zip(&p.arguments) {
            let name = dim(&quoted(&a.name));
            name.set_valign(gtk::Align::Start);
            name.set_wrap_mode(gtk::pango::WrapMode::Char);
            name.set_max_width_chars(20);
            let value = column(4);
            let shown = text(&a.value);
            shown.set_hexpand(true);
            value.append(&shown);
            if !a.declared {
                value.append(&undeclared_mark(p));
            }
            grid.attach(&name, 0, i, 1, 1);
            grid.attach(&value, 1, i, 1, 1);
        }
        body.append(&section("Arguments", &grid));
    }
    claim(&body, &p.client_name, &p.reason);
    let header = Header {
        icon: app_icon(p.provider_icon.as_deref(), ICON_SIZE),
        title: p.question(),
        app_id: None,
        explanation: p.explanation(),
    };
    allow_or_deny(header, &body);
}

fn allow_or_deny(header: Header, body: &gtk::Box) {
    let deny = button("Deny", PromptReply::Deny);
    let allow = button("Allow", PromptReply::Allow);
    present(header, body, &deny, &[&allow], PromptReply::Deny);
}

fn not_running(p: &NotRunningPrompt) {
    let ok = button("OK", PromptReply::Closed);
    let header = Header {
        icon: app_icon(p.provider_icon.as_deref(), ICON_SIZE),
        title: p.title(),
        app_id: None,
        explanation: p.explanation(),
    };
    present(header, &column(0), &ok, &[], PromptReply::Closed);
}
