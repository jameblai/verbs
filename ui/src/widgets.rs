use gtk::pango::WrapMode;
use gtk::prelude::*;

const MAX_LINE_CHARS: i32 = 56;
pub const FALLBACK_ICON: &str = "application-x-executable-symbolic";

const CSS: &str = "
.verbs-title { font-weight: bold; font-size: 1.2em; }
.verbs-heading { font-weight: bold; }
.verbs-small { font-size: 0.85em; }
.verbs-quote { border-left: 3px solid alpha(currentColor, 0.3); padding: 2px 0 2px 10px; margin-left: 2px; }
";

pub fn load_css() {
    let provider = gtk::CssProvider::new();
    provider.load_from_data(CSS);
    if let Some(display) = gtk::gdk::Display::default() {
        gtk::style_context_add_provider_for_display(
            &display,
            &provider,
            gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
        );
    }
}

pub fn text(s: &str) -> gtk::Label {
    let l = gtk::Label::new(Some(s));
    l.set_wrap(true);
    l.set_wrap_mode(WrapMode::WordChar);
    l.set_xalign(0.0);
    l.set_max_width_chars(MAX_LINE_CHARS);
    l
}

pub fn styled(s: &str, classes: &[&str]) -> gtk::Label {
    let l = text(s);
    for c in classes {
        l.add_css_class(c);
    }
    l
}

pub fn dim(s: &str) -> gtk::Label {
    styled(s, &["dim-label"])
}

pub fn app_id(id: &str, note: &str) -> gtk::Label {
    let l = styled("", &["dim-label", "verbs-small"]);
    l.set_markup(&format!(
        "<tt>{}</tt>{}",
        gtk::glib::markup_escape_text(id),
        gtk::glib::markup_escape_text(note)
    ));
    l
}

pub fn quote(s: &str) -> gtk::Label {
    styled(s, &["verbs-quote"])
}

pub fn column(spacing: i32) -> gtk::Box {
    gtk::Box::new(gtk::Orientation::Vertical, spacing)
}

pub fn row(spacing: i32) -> gtk::Box {
    gtk::Box::new(gtk::Orientation::Horizontal, spacing)
}

pub fn margins(w: &impl IsA<gtk::Widget>, vertical: i32, horizontal: i32) {
    w.set_margin_top(vertical);
    w.set_margin_bottom(vertical);
    w.set_margin_start(horizontal);
    w.set_margin_end(horizontal);
}

pub fn separator() -> gtk::Separator {
    gtk::Separator::new(gtk::Orientation::Horizontal)
}

/// The icon named by a desktop file's `Icon` key: a theme icon name or an
/// absolute path, or [`FALLBACK_ICON`] when it cannot be found.
pub fn app_icon(icon: Option<&str>, size: i32) -> gtk::Image {
    let in_theme = |name: &str| {
        gtk::gdk::Display::default().is_some_and(|d| gtk::IconTheme::for_display(&d).has_icon(name))
    };
    let image = match icon {
        Some(path) if path.starts_with('/') && std::path::Path::new(path).is_file() => {
            gtk::Image::from_file(path)
        }
        Some(name) if !name.starts_with('/') && in_theme(name) => gtk::Image::from_icon_name(name),
        _ => gtk::Image::from_icon_name(FALLBACK_ICON),
    };
    image.set_pixel_size(size);
    image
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

pub fn escape_closes(window: &gtk::Window) {
    let escape = gtk::KeyvalTrigger::new(gtk::gdk::Key::Escape, gtk::gdk::ModifierType::empty());
    let shortcuts = gtk::ShortcutController::new();
    shortcuts.add_shortcut(gtk::Shortcut::new(
        Some(escape),
        Some(gtk::NamedAction::new("window.close")),
    ));
    window.add_controller(shortcuts);
}
