use crate::settings_view::by_client;
use crate::widgets::{bold, column, escape_closes, padded, scrolled, section, styled, text};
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

fn connection_frame(c: &SettingsConnection) -> gtk::Frame {
    let body = column(6);
    body.append(&styled(
        &format!("({})", visible(&c.provider_app_id, false)),
        "dim-label",
    ));
    for g in level_groups(&c.client_name, &c.provider_name, &c.actions) {
        body.append(&text(&g.heading));
        let names = text(&g.names.join(", "));
        names.set_margin_start(12);
        body.append(&names);
    }
    if c.actions.is_empty() {
        body.append(&text("No actions approved yet."));
    }
    let remove = gtk::Button::with_label("Remove");
    remove.set_halign(gtk::Align::End);
    let client = visible(&c.client_name, false);
    let provider = visible(&c.provider_name, false);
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
    body.append(&remove);
    section(&provider, &body)
}

fn fill(content: &gtk::Box, list: &[SettingsConnection]) {
    while let Some(child) = content.first_child() {
        content.remove(&child);
    }
    if list.is_empty() {
        content.append(&text("No apps are connected."));
    }
    for g in by_client(list) {
        let client = column(8);
        client.append(&bold(&g.name));
        client.append(&styled(&g.caption, "dim-label"));
        for c in g.connections {
            client.append(&connection_frame(c));
        }
        content.append(&client);
    }
}

/// Shows the settings window, which lists the connections in each
/// [`SettingsUpdate`] and asks for removals on stdout. Closing it exits.
pub fn show_settings(updates: async_channel::Receiver<SettingsUpdate>) {
    let content = column(24);
    padded(&content, 18);
    let window = gtk::Window::builder()
        .title("Verbs Settings")
        .default_width(560)
        .default_height(520)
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
