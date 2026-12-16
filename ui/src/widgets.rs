use gtk::pango::{AttrInt, AttrList, Weight, WrapMode};
use gtk::prelude::*;

const MAX_LINE_CHARS: i32 = 64;

pub fn text(s: &str) -> gtk::Label {
    let l = gtk::Label::new(Some(s));
    l.set_wrap(true);
    l.set_wrap_mode(WrapMode::WordChar);
    l.set_xalign(0.0);
    l.set_max_width_chars(MAX_LINE_CHARS);
    l
}

pub fn bold(s: &str) -> gtk::Label {
    let l = text(s);
    let attrs = AttrList::new();
    attrs.insert(AttrInt::new_weight(Weight::Bold));
    l.set_attributes(Some(&attrs));
    l
}

pub fn styled(s: &str, class: &str) -> gtk::Label {
    let l = text(s);
    l.add_css_class(class);
    l
}

pub fn column(spacing: i32) -> gtk::Box {
    gtk::Box::new(gtk::Orientation::Vertical, spacing)
}

pub fn padded(w: &impl IsA<gtk::Widget>, margin: i32) {
    w.set_margin_top(margin);
    w.set_margin_bottom(margin);
    w.set_margin_start(margin);
    w.set_margin_end(margin);
}

pub fn section(title: &str, child: &impl IsA<gtk::Widget>) -> gtk::Frame {
    padded(child, 8);
    let f = gtk::Frame::new(Some(title));
    f.set_child(Some(child));
    f
}

pub fn scrolled(child: &impl IsA<gtk::Widget>, max_height: i32) -> gtk::ScrolledWindow {
    gtk::ScrolledWindow::builder()
        .hscrollbar_policy(gtk::PolicyType::Never)
        .propagate_natural_height(true)
        .max_content_height(max_height)
        .vexpand(true)
        .child(child)
        .build()
}

pub fn button_row(buttons: &[&gtk::Button]) -> gtk::Box {
    let row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    row.set_halign(gtk::Align::End);
    for b in buttons {
        row.append(*b);
    }
    row
}

pub fn escape_closes(window: &gtk::Window) {
    let escape = gtk::KeyvalTrigger::new(gtk::gdk::Key::Escape, gtk::gdk::ModifierType::empty());
    let shortcuts = gtk::ShortcutController::new();
    shortcuts.add_shortcut(gtk::Shortcut::new(
        Some(escape),
        Some(gtk::NamedAction::new("window.close")),
    ));
    window.add_controller(shortcuts);
}
