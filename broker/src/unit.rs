//! App IDs from systemd unit names, following xdg-desktop-portal's
//! `shared/xdp-app-info-host.c` (`_xdp_app_info_host_parse_app_id_from_unit_name`
//! and `sd_pid_get_user_unit`).

use regex::Regex;
use std::sync::LazyLock;

static SCOPE_OR_SLICE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^app-(?:[[:alnum:]]+\-)?(.+?)(?:\-[[:alnum:]]*)(?:\.scope|\.slice)$").unwrap()
});
static SERVICE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^app-(?:[[:alnum:]]+\-)?(.+?)(?:@[[:alnum:]]*|\-autostart)?\.service$").unwrap()
});

pub fn app_id_from_unit(unit: &str) -> String {
    let caps = SCOPE_OR_SLICE
        .captures(unit)
        .or_else(|| SERVICE.captures(unit));
    caps.and_then(|c| cunescape_relax(&c[1]))
        .unwrap_or_default()
}

/// systemd's `cunescape(..., UNESCAPE_RELAX, ...)`: C escapes are decoded,
/// invalid ones are kept literally. Fails if the result is not UTF-8 or
/// contains NUL.
fn cunescape_relax(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'\\' || i + 1 >= b.len() {
            out.push(b[i]);
            i += 1;
            continue;
        }
        let e = b[i + 1];
        let simple = match e {
            b'a' => Some(7),
            b'b' => Some(8),
            b'f' => Some(12),
            b'n' => Some(b'\n'),
            b'r' => Some(b'\r'),
            b't' => Some(b'\t'),
            b'v' => Some(11),
            b'\\' => Some(b'\\'),
            b'"' => Some(b'"'),
            b'\'' => Some(b'\''),
            b's' => Some(b' '),
            _ => None,
        };
        if let Some(c) = simple {
            out.push(c);
            i += 2;
            continue;
        }
        let digit = |c: u8, radix: u32| (c as char).to_digit(radix);
        let numeric = match (e, b.get(i + 2), b.get(i + 3)) {
            (b'x', Some(&h), Some(&l)) => digit(h, 16).zip(digit(l, 16)).map(|(h, l)| h * 16 + l),
            (b'0'..=b'3', Some(&m), Some(&l)) => digit(m, 8)
                .zip(digit(l, 8))
                .map(|(m, l)| u32::from(e - b'0') * 64 + m * 8 + l),
            _ => None,
        };
        if let Some(v) = numeric {
            if v == 0 {
                return None;
            }
            out.push(v as u8);
            i += 4;
            continue;
        }
        out.push(b'\\');
        i += 1;
    }
    String::from_utf8(out).ok()
}

/// The user unit of a process from the contents of `/proc/<pid>/cgroup`, as
/// `sd_pid_get_user_unit` finds it: the first unit below the user manager
/// (`user@<uid>.service`) that is not a slice.
pub fn user_unit_from_cgroup(cgroup_file: &str) -> Option<String> {
    let path = cgroup_file
        .lines()
        .find_map(|l| l.strip_prefix("0::"))
        .or_else(|| {
            cgroup_file
                .lines()
                .find_map(|l| l.split_once(":name=systemd:").map(|(_, p)| p))
        })?;
    let mut parts = path.split('/').filter(|p| !p.is_empty());
    parts
        .by_ref()
        .find(|p| p.starts_with("user@") && p.ends_with(".service"))?;
    let unit = parts.find(|p| !p.ends_with(".slice"))?;
    let valid = [
        ".service",
        ".scope",
        ".socket",
        ".target",
        ".timer",
        ".path",
        ".mount",
        ".swap",
        ".device",
        ".automount",
    ]
    .iter()
    .any(|s| unit.ends_with(s));
    valid.then(|| unit.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cgroup_user_unit() {
        let f = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-org.gnome.TextEditor-12.scope\n";
        assert_eq!(
            user_unit_from_cgroup(f).as_deref(),
            Some("app-gnome-org.gnome.TextEditor-12.scope")
        );
        let f = "0::/user.slice/user-1000.slice/session-2.scope\n";
        assert_eq!(user_unit_from_cgroup(f), None);
        let f = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.kde.konsole@x.service/tab-1.scope\n";
        assert_eq!(
            user_unit_from_cgroup(f).as_deref(),
            Some("app-org.kde.konsole@x.service")
        );
    }

    #[test]
    fn unescape() {
        assert_eq!(cunescape_relax(r"a\x2db").as_deref(), Some("a-b"));
        assert_eq!(cunescape_relax(r"a\qb").as_deref(), Some(r"a\qb"));
        assert_eq!(cunescape_relax(r"a\x00"), None);
    }
}
