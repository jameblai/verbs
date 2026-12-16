use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const MAX_APPLICATIONS_DIR_DEPTH: usize = 8;

#[derive(Debug, Clone)]
pub struct Paths {
    pub data_home: PathBuf,
    pub data_dirs: Vec<PathBuf>,
    pub flatpak_installations: Vec<PathBuf>,
    pub proc_root: PathBuf,
}

impl Paths {
    pub fn from_env() -> Paths {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| "/".into());
        let data_home = env_abs("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"));
        let data_dirs: Vec<PathBuf> = std::env::var("XDG_DATA_DIRS")
            .ok()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "/usr/local/share:/usr/share".into())
            .split(':')
            .filter(|p| p.starts_with('/'))
            .map(PathBuf::from)
            .collect();
        let system = env_abs("FLATPAK_SYSTEM_DIR").unwrap_or_else(|| "/var/lib/flatpak".into());
        let user = env_abs("FLATPAK_USER_DIR").unwrap_or_else(|| data_home.join("flatpak"));
        let config = env_abs("FLATPAK_CONFIG_DIR").unwrap_or_else(|| "/etc/flatpak".into());
        let mut flatpak_installations = vec![system, user];
        flatpak_installations.extend(extra_installations(&config.join("installations.d")));
        Paths {
            data_home,
            data_dirs,
            flatpak_installations,
            proc_root: "/proc".into(),
        }
    }

    fn application_dirs(&self) -> Vec<PathBuf> {
        std::iter::once(&self.data_home)
            .chain(self.data_dirs.iter())
            .map(|d| d.join("applications"))
            .collect()
    }

    pub fn is_installed_flatpak(&self, app_id: &str) -> bool {
        if app_id.is_empty() || app_id.contains('/') || app_id.starts_with('.') {
            return false;
        }
        self.flatpak_installations
            .iter()
            .any(|i| i.join("app").join(app_id).is_dir())
    }
}

fn env_abs(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn extra_installations(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "conf"))
        .collect();
    files.sort();
    let texts = files.iter().filter_map(|f| std::fs::read_to_string(f).ok());
    texts
        .flat_map(|text| {
            keyfile_entries(&text)
                .into_iter()
                .filter(|&(group, key, _)| group.starts_with("[Installation ") && key == "Path")
                .map(|(_, _, path)| PathBuf::from(path))
                .filter(|p| p.is_absolute())
                .collect::<Vec<_>>()
        })
        .collect()
}

pub(crate) fn keyfile_entries(text: &str) -> Vec<(&str, &str, &str)> {
    let mut group = "";
    let mut out = Vec::new();
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            group = line;
        } else if !line.starts_with('#')
            && let Some((k, v)) = line.split_once('=')
        {
            out.push((group, k.trim(), v.trim()));
        }
    }
    out
}

pub fn is_valid_bus_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 255 || name.starts_with(':') || name.starts_with('.') {
        return false;
    }
    let elements: Vec<&str> = name.split('.').collect();
    elements.len() >= 2
        && elements.iter().all(|e| {
            !e.is_empty()
                && !e.as_bytes()[0].is_ascii_digit()
                && e.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
}

pub fn object_path_for(app_id: &str) -> String {
    format!("/{}", app_id.replace('.', "/").replace('-', "_"))
}

#[derive(Debug, Clone, PartialEq)]
pub struct DesktopEntry {
    pub id: String,
    pub name: Option<String>,
    pub icon: Option<String>,
    pub implements: Vec<String>,
}

impl DesktopEntry {
    pub fn is_provider(&self) -> bool {
        self.implements
            .iter()
            .any(|i| i == "nz.blair.VerbsProvider1")
            && is_valid_bus_name(&self.id)
    }
}

#[derive(Debug, Clone, Default)]
pub struct DesktopIndex {
    entries: HashMap<String, DesktopEntry>,
    fingerprint: Vec<(PathBuf, Option<SystemTime>)>,
}

impl DesktopIndex {
    pub fn scan(paths: &Paths) -> DesktopIndex {
        let mut entries = HashMap::new();
        let mut ids_seen_in_earlier_dirs = std::collections::HashSet::new();
        let files = desktop_files(paths);
        for (id, path) in &files {
            if !ids_seen_in_earlier_dirs.insert(id.clone()) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(path) else {
                continue;
            };
            if let Some(entry) = parse_desktop_entry(id, &text) {
                entries.insert(id.clone(), entry);
            }
        }
        DesktopIndex {
            entries,
            fingerprint: fingerprint(files),
        }
    }

    pub fn is_stale(&self, paths: &Paths) -> bool {
        fingerprint(desktop_files(paths)) != self.fingerprint
    }

    pub fn has_desktop_file(&self, app_id: &str) -> bool {
        self.entries.contains_key(app_id)
    }

    pub fn provider(&self, app_id: &str) -> Option<&DesktopEntry> {
        self.entries.get(app_id).filter(|e| e.is_provider())
    }

    pub fn providers(&self) -> Vec<&DesktopEntry> {
        let mut v: Vec<&DesktopEntry> = self.entries.values().filter(|e| e.is_provider()).collect();
        v.sort_by(|a, b| a.id.cmp(&b.id));
        v
    }

    pub fn icon(&self, app_id: &str) -> Option<String> {
        self.entries.get(app_id).and_then(|e| e.icon.clone())
    }

    pub fn display_name(&self, app_id: &str) -> String {
        self.entries
            .get(app_id)
            .and_then(|e| e.name.clone())
            .unwrap_or_else(|| app_id.to_string())
    }

    /// Whether another installed app has `app_id`'s display name.
    pub fn shares_name(&self, app_id: &str) -> bool {
        let name = self.display_name(app_id);
        self.entries
            .keys()
            .any(|id| id != app_id && self.display_name(id) == name)
    }
}

fn desktop_files(paths: &Paths) -> Vec<(String, PathBuf)> {
    let mut all = Vec::new();
    for dir in paths.application_dirs() {
        let mut files = Vec::new();
        collect_desktop_files(&dir, &dir, &mut files, 0);
        files.sort();
        all.extend(files);
    }
    all
}

fn fingerprint(files: Vec<(String, PathBuf)>) -> Vec<(PathBuf, Option<SystemTime>)> {
    files
        .into_iter()
        .map(|(_, path)| {
            let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
            (path, mtime)
        })
        .collect()
}

fn collect_desktop_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>, depth: usize) {
    if depth > MAX_APPLICATIONS_DIR_DEPTH {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for e in rd.flatten() {
        let path = e.path();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() || (ft.is_symlink() && path.is_dir()) {
            collect_desktop_files(root, &path, out, depth + 1);
        } else if path.extension().is_some_and(|x| x == "desktop") {
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let Some(rel) = rel.to_str() else { continue };
            let id = rel.trim_end_matches(".desktop").replace('/', "-");
            out.push((id, path));
        }
    }
}

fn locale_keys() -> Vec<String> {
    let raw = ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .find_map(|v| std::env::var(v).ok().filter(|s| !s.is_empty()))
        .unwrap_or_default();
    let base = raw
        .split('.')
        .next()
        .unwrap_or("")
        .split('@')
        .next()
        .unwrap_or("");
    let mut keys = Vec::new();
    if !base.is_empty() && base != "C" && base != "POSIX" {
        keys.push(base.to_string());
        if let Some((lang, _)) = base.split_once('_') {
            keys.push(lang.to_string());
        }
    }
    keys
}

fn parse_desktop_entry(id: &str, text: &str) -> Option<DesktopEntry> {
    let mut kv: HashMap<String, String> = HashMap::new();
    for (_, k, v) in keyfile_entries(text)
        .into_iter()
        .filter(|&(group, _, _)| group == "[Desktop Entry]")
    {
        kv.entry(k.to_string()).or_insert_with(|| unescape_value(v));
    }
    if kv.is_empty() || kv.get("Hidden").is_some_and(|v| v == "true") {
        return None;
    }
    let name = locale_keys()
        .iter()
        .find_map(|l| kv.get(&format!("Name[{l}]")).cloned())
        .or_else(|| kv.get("Name").cloned());
    let implements = kv
        .get("Implements")
        .map(|v| {
            v.split(';')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    Some(DesktopEntry {
        id: id.to_string(),
        name,
        icon: kv.get("Icon").cloned().filter(|s| !s.is_empty()),
        implements,
    })
}

fn unescape_value(v: &str) -> String {
    let mut out = String::new();
    let mut chars = v.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('s') => out.push(' '),
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('\\') => out.push('\\'),
                Some(o) => {
                    out.push('\\');
                    out.push(o);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bus_names() {
        assert!(is_valid_bus_name("org.example.Mail"));
        assert!(is_valid_bus_name("com.example.My-App"));
        assert!(!is_valid_bus_name("firefox"));
        assert!(!is_valid_bus_name("org..x"));
        assert!(!is_valid_bus_name("org.1x"));
        assert!(!is_valid_bus_name(":1.2"));
        assert_eq!(object_path_for("org.example.My-App"), "/org/example/My_App");
    }

    #[test]
    fn desktop_entry() {
        let e = parse_desktop_entry(
            "org.example.Mail",
            "[Desktop Entry]\nName=Mail\nIcon=mail\nImplements=org.freedesktop.Foo;nz.blair.VerbsProvider1;\n[Desktop Action x]\nName=X\n",
        )
        .unwrap();
        assert!(e.is_provider());
        assert_eq!(e.icon.as_deref(), Some("mail"));
        assert!(parse_desktop_entry("a.b", "[Desktop Entry]\nHidden=true\n").is_none());
    }

    #[test]
    fn shared_names() {
        let entry = |id: &str, name: &str| {
            let text = format!("[Desktop Entry]\nName={name}\n");
            (id.to_string(), parse_desktop_entry(id, &text).unwrap())
        };
        let index = DesktopIndex {
            entries: [
                entry("a.Mail", "Mail"),
                entry("b.Mail", "Mail"),
                entry("c.F", "Files"),
            ]
            .into_iter()
            .collect(),
            fingerprint: Vec::new(),
        };
        assert!(index.shares_name("a.Mail"));
        assert!(!index.shares_name("c.F"));
        assert!(!index.shares_name("d.Unknown"));
    }
}
