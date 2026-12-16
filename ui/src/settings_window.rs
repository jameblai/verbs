use crate::settings_view::{ClientGroup, by_client};
use crate::widgets::{
    app_icon, app_id, column, dim, escape_closes, load_css, margins, row, scrolled, separator,
    styled, text,
};
use gtk::glib;
use gtk::prelude::*;
use verbs_ui_protocol::{
    SettingsConnection, SettingsRequest, SettingsUpdate, level_groups, visible,
};

fn send_request(request: &SettingsRequest) {
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let sent = serde_json::to_writer(&mut out, request).is_ok()
        && out.write_all(b"\n").and_then(|()| out.flush()).is_ok();
    if !sent {
        std::process::exit(1);
    }
}

fn connection_row(c: &SettingsConnection) -> gtk::Box {
    let r = row(12);
    let icon = app_icon(c.provider_icon.as_deref(), 32);
    icon.set_valign(gtk::Align::Start);
    r.append(&icon);
    let body = column(4);
    body.set_hexpand(true);
    let provider = visible(&c.provider_name, false);
    body.append(&styled(&provider, &["verbs-heading"]));
    body.append(&app_id(&visible(&c.provider_app_id, false), ""));
    for g in level_groups(&c.client_name, &c.provider_name, &c.actions) {
        let heading = dim(&g.heading);
        heading.set_margin_top(6);
        body.append(&heading);
        body.append(&text(&g.names.join(", ")));
    }
    if c.actions.is_empty() {
        let none = dim("No actions approved yet.");
        none.set_margin_top(6);
        body.append(&none);
    }
    r.append(&body);
    let remove = gtk::Button::with_label("Remove");
    remove.set_valign(gtk::Align::Start);
    let client = visible(&c.client_name, false);
    remove.update_property(&[gtk::accessible::Property::Label(&format!(
        "Remove the connection of {client} to {provider}"
    ))]);
    let request = SettingsRequest::Remove {
        client_app_id: c.client_app_id.clone(),
        client_sandboxed: c.client_sandboxed,
        provider_app_id: c.provider_app_id.clone(),
    };
    remove.connect_clicked(move |b| {
        b.set_sensitive(false);
        send_request(&request);
    });
    r.append(&remove);
    r
}

fn client_heading(g: &ClientGroup) -> gtk::Box {
    let first = g.connections[0];
    let r = row(12);
    r.append(&app_icon(first.client_icon.as_deref(), 48));
    let names = column(2);
    names.set_valign(gtk::Align::Center);
    names.append(&styled(&g.name, &["verbs-title"]));
    let sandboxed = if first.client_sandboxed {
        ", sandboxed"
    } else {
        ""
    };
    names.append(&app_id(&g.app_id, sandboxed));
    r.append(&names);
    r
}

fn fill(content: &gtk::Box, list: &[SettingsConnection]) {
    while let Some(child) = content.first_child() {
        content.remove(&child);
    }
    if list.is_empty() {
        content.append(&dim("No apps are connected."));
    }
    for g in by_client(list) {
        let client = column(12);
        client.append(&client_heading(&g));
        for c in &g.connections {
            client.append(&separator());
            let r = connection_row(c);
            r.set_margin_start(12);
            client.append(&r);
        }
        content.append(&client);
    }
}

/// Shows the settings window, which lists the connections in each
/// [`SettingsUpdate`] and asks for removals on stdout. Closing it exits.
pub fn show_settings(updates: async_channel::Receiver<SettingsUpdate>) {
    load_css();
    let content = column(36);
    margins(&content, 24, 24);
    let window = gtk::Window::builder()
        .title("Verbs Settings")
        .default_width(560)
        .default_height(720)
        .child(&scrolled(&content, i32::MAX))
        .build();
    escape_closes(&window);
    window.connect_close_request(|_| std::process::exit(0));
    window.present();
    glib::spawn_future_local(async move {
        while let Ok(update) = updates.recv().await {
            match update {
                SettingsUpdate::Connections(list) => fill(&content, &list),
                SettingsUpdate::Present => window.present(),
            }
        }
    });
}
