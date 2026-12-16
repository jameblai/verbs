use gtk::pango::WrapMode;
use gtk::prelude::*;

const MAX_LINE_CHARS: i32 = 56;
const MAX_ICON_ASPECT_RATIO: f64 = 3.0;
const LARGEST_FALLBACK_DESIGN: i32 = 64;
const FALLBACK_ICON: &str = "application-x-executable";

const CSS: &str = "
.verbs-title { font-weight: bold; font-size: 1.2em; }
.verbs-heading { font-weight: bold; }
.verbs-small { font-size: 0.85em; }
.verbs-mono { font-family: monospace; }
.verbs-quote { border-left: 3px solid alpha(currentColor, 0.3); padding: 2px 0 2px 10px; margin-left: 2px; }
";

/// Loads the windows' style and lays them out left to right, as their
/// English text reads.
pub fn load_css() {
    gtk::Widget::set_default_direction(gtk::TextDirection::Ltr);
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
    let l = gtk::Label::new(Some(&format!("\u{200e}{s}")));
    l.set_wrap(true);
    l.set_wrap_mode(WrapMode::WordChar);
    l.set_xalign(0.0);
    l.set_max_width_chars(MAX_LINE_CHARS);
    let attrs = gtk::pango::AttrList::new();
    attrs.insert(gtk::pango::AttrInt::new_insert_hyphens(false));
    l.set_attributes(Some(&attrs));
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

pub fn app_id(id: &str) -> gtk::Label {
    styled(id, &["dim-label", "verbs-small", "verbs-mono"])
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

fn theme_name(icon: &str) -> &str {
    [".png", ".svg", ".xpm"]
        .iter()
        .find_map(|ext| icon.strip_suffix(ext))
        .unwrap_or(icon)
}

fn image_file(path: &str, size: i32) -> Option<gtk::Widget> {
    let texture = gtk::gdk::Texture::from_filename(path).ok()?;
    let ratio = f64::from(texture.width()) / f64::from(texture.height());
    let size = f64::from(size);
    let (width, height) = if ratio > MAX_ICON_ASPECT_RATIO {
        (
            size * MAX_ICON_ASPECT_RATIO,
            size * MAX_ICON_ASPECT_RATIO / ratio,
        )
    } else {
        (size * ratio, size)
    };
    let snapshot = gtk::Snapshot::new();
    texture.snapshot(&snapshot, width, height);
    let shown = gtk::graphene::Size::new(width as f32, height as f32);
    let picture = gtk::Picture::for_paintable(&snapshot.to_paintable(Some(&shown))?);
    picture.set_content_fit(gtk::ContentFit::Contain);
    picture.set_size_request(size as i32, -1);
    Some(picture.upcast())
}

fn fallback_icon(theme: Option<gtk::IconTheme>, size: i32) -> gtk::Image {
    let icon = theme.map(|t| {
        t.lookup_icon(
            FALLBACK_ICON,
            &[],
            size.max(LARGEST_FALLBACK_DESIGN),
            1,
            gtk::TextDirection::Ltr,
            gtk::IconLookupFlags::empty(),
        )
    });
    gtk::Image::from_paintable(icon.as_ref())
}

/// The icon named by a desktop file's `Icon` key: a theme icon name or an
/// absolute path, or [`FALLBACK_ICON`] when it cannot be found. An image
/// file keeps its shape, up to three times as wide as high.
pub fn app_icon(icon: Option<&str>, size: i32) -> gtk::Widget {
    let path = icon.filter(|i| i.starts_with('/'));
    if let Some(picture) = path.and_then(|p| image_file(p, size)) {
        return picture;
    }
    let theme = gtk::gdk::Display::default().map(|d| gtk::IconTheme::for_display(&d));
    let image = match icon.map(theme_name) {
        Some(name) if path.is_none() && theme.as_ref().is_some_and(|t| t.has_icon(name)) => {
            gtk::Image::from_icon_name(name)
        }
        _ => fallback_icon(theme, size),
    };
    image.set_pixel_size(size);
    image.upcast()
}

pub fn scrolled(child: &impl IsA<gtk::Widget>, max_height: i32) -> gtk::ScrolledWindow {
    gtk::ScrolledWindow::builder()
        .hscrollbar_policy(gtk::PolicyType::Never)
        .vscrollbar_policy(gtk::PolicyType::Automatic)
        .overlay_scrolling(false)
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

#[cfg(test)]
mod tests {
    use super::theme_name;

    #[test]
    fn strips_image_extensions_for_theme_lookup() {
        assert_eq!(theme_name("thunderbird.png"), "thunderbird");
        assert_eq!(theme_name("org.example.App.svg"), "org.example.App");
        assert_eq!(theme_name("org.example.App"), "org.example.App");
    }
}
