use crate::input_guard::guard_input;
use crate::widgets::{
    app_icon, app_id, column, dim, escape_closes, load_css, margins, quote, row, scrolled,
    separator, styled, text,
};
use gtk::prelude::*;
use verbs_ui_protocol::{
    CallPrompt, ChooserPrompt, ConnectionPrompt, Newlines, NotRunningPrompt, PromptReply,
    PromptRequest, quoted, says, shortened, visible,
};

const WIDTH: i32 = 460;
const SHARE_OF_SCREEN_HEIGHT: f64 = 0.8;
const FALLBACK_BODY_HEIGHT: i32 = 360;
const MIN_BODY_HEIGHT: i32 = 120;
const MAX_NAME_CHARS: usize = 60;
const MAX_ACTION_NAME_CHARS: usize = 80;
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
    icon: gtk::Widget,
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
    let icon = row(0);
    icon.set_margin_bottom(12);
    icon.set_halign(gtk::Align::Center);
    icon.append(&h.icon);
    b.append(&icon);
    b.append(&centred(styled(&h.title, &["verbs-title"])));
    if let Some(id) = &h.app_id {
        b.append(&centred(app_id(&visible(id, Newlines::Escape))));
    }
    b.append(&centred(dim(&h.explanation)));
    b
}

fn name(s: &str) -> String {
    shortened(s, MAX_NAME_CHARS)
}

fn prepend_full_heading_if_shortened(
    body: &gtk::Box,
    h: &Header,
    title: String,
    explanation: String,
) {
    if h.title == title && h.explanation == explanation {
        return;
    }
    let full = column(6);
    full.append(&styled(&title, &["verbs-heading"]));
    if h.explanation != explanation {
        full.append(&dim(&explanation));
    }
    body.prepend(&full);
}

fn max_body_height(fixed: &[&gtk::Widget]) -> i32 {
    let screen = gtk::gdk::Display::default()
        .and_then(|d| d.monitors().item(0))
        .and_then(|m| m.downcast::<gtk::gdk::Monitor>().ok())
        .map(|m| m.geometry().height());
    let Some(screen) = screen else {
        return FALLBACK_BODY_HEIGHT;
    };
    let taken: i32 = fixed
        .iter()
        .map(|w| w.measure(gtk::Orientation::Vertical, WIDTH).1)
        .sum();
    ((f64::from(screen) * SHARE_OF_SCREEN_HEIGHT) as i32 - taken).max(MIN_BODY_HEIGHT)
}

fn section(heading: &str, content: &impl IsA<gtk::Widget>) -> gtk::Box {
    let s = column(6);
    s.append(&dim(heading));
    s.append(content);
    s
}

fn claim(body: &gtk::Box, client_name: &str, reason: &Option<String>) {
    if let Some(r) = reason {
        body.append(&section(
            &says(client_name),
            &quote(&visible(r, Newlines::Keep)),
        ));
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
    let scroller = body.first_child().is_some().then(|| {
        margins(body, 18, 24);
        let scroller = scrolled(body, FALLBACK_BODY_HEIGHT);
        content.append(&separator());
        content.append(&scroller);
        content.append(&separator());
        scroller
    });
    let buttons = row(8);
    buttons.set_halign(gtk::Align::End);
    buttons.set_valign(gtk::Align::End);
    buttons.set_vexpand(scroller.is_none());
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
        .default_width(WIDTH)
        .title(title)
        .titlebar(&titlebar)
        .child(&content)
        .build();
    if let Some(scroller) = scroller {
        let fixed = [
            titlebar.upcast_ref(),
            header.upcast_ref(),
            buttons.upcast_ref(),
        ];
        scroller.set_max_content_height(max_body_height(&fixed));
    }
    escape_closes(&window);
    window.connect_close_request(move |_| send_reply(&on_close));
    window.set_default_widget(Some(safe));
    let inputs = all.iter().map(|b| (*b).clone().upcast()).collect();
    guard_input(&window, inputs, safe.upcast_ref());
    window.present();
}

fn chooser(p: &ChooserPrompt) {
    let body = column(18);
    claim(&body, &p.client_name, &p.reason);
    let list = gtk::ListBox::new();
    for c in &p.providers {
        let r = row(12);
        margins(&r, 6, 6);
        r.append(&app_icon(c.icon.as_deref(), 32));
        let names = column(2);
        names.set_valign(gtk::Align::Center);
        names.append(&text(&visible(&c.name, Newlines::Escape)));
        if p.shares_name(c) {
            names.append(&app_id(&visible(&c.app_id, Newlines::Escape)));
        }
        r.append(&names);
        list.append(&r);
    }
    if p.providers.is_empty() {
        body.append(&text("No apps with actions are running."));
    } else {
        body.append(&list);
    }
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
    let short = ChooserPrompt {
        client_name: name(&p.client_name),
        ..p.clone()
    };
    let header = Header {
        icon: app_icon(Some(CHOOSER_ICON), ICON_SIZE),
        title: short.question(),
        app_id: None,
        explanation: short.explanation(),
    };
    prepend_full_heading_if_shortened(&body, &header, p.question(), p.explanation());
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
    let short = ConnectionPrompt {
        client_name: name(&p.client_name),
        provider_name: name(&p.provider_name),
        ..p.clone()
    };
    let header = Header {
        icon: app_icon(p.provider_icon.as_deref(), ICON_SIZE),
        title: short.question(),
        app_id: Some(p.provider_app_id.clone()),
        explanation: p.explanation().into(),
    };
    prepend_full_heading_if_shortened(&body, &header, p.question(), p.explanation().into());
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
        body.append(&section(
            &p.description_heading(),
            &quote(&visible(d, Newlines::Keep)),
        ));
    }
    if !p.arguments.is_empty() {
        let arguments = column(12);
        for a in &p.arguments {
            let argument = column(2);
            argument.append(&dim(&quoted(&a.name)));
            let value = text(&visible(&a.value, Newlines::Escape));
            value.set_margin_start(12);
            argument.append(&value);
            if !a.declared {
                let mark = undeclared_mark(p);
                mark.set_margin_start(12);
                argument.append(&mark);
            }
            arguments.append(&argument);
        }
        body.append(&section("Arguments", &arguments));
    }
    claim(&body, &p.client_name, &p.reason);
    let short = CallPrompt {
        client_name: name(&p.client_name),
        provider_name: name(&p.provider_name),
        action_name: shortened(&p.action_name, MAX_ACTION_NAME_CHARS),
        ..p.clone()
    };
    let header = Header {
        icon: app_icon(p.provider_icon.as_deref(), ICON_SIZE),
        title: short.question(),
        app_id: p.provider_app_id.clone(),
        explanation: short.explanation(),
    };
    prepend_full_heading_if_shortened(&body, &header, p.question(), p.explanation());
    allow_or_deny(header, &body);
}

fn allow_or_deny(header: Header, body: &gtk::Box) {
    let deny = button("Deny", PromptReply::Deny);
    let allow = button("Allow", PromptReply::Allow);
    present(header, body, &deny, &[&allow], PromptReply::Deny);
}

fn not_running(p: &NotRunningPrompt) {
    let ok = button("OK", PromptReply::Closed);
    let short = NotRunningPrompt {
        client_name: name(&p.client_name),
        provider_name: name(&p.provider_name),
        ..p.clone()
    };
    let header = Header {
        icon: app_icon(p.provider_icon.as_deref(), ICON_SIZE),
        title: short.title(),
        app_id: p.provider_app_id.clone(),
        explanation: short.explanation(),
    };
    let body = column(0);
    prepend_full_heading_if_shortened(&body, &header, p.title(), p.explanation());
    present(header, &body, &ok, &[], PromptReply::Closed);
}
