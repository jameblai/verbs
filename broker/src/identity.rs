//! Caller identity (spec Section 3), following xdg-desktop-portal's
//! `xdp_app_info_new`: Flatpak, then Snap, then Linyaps, then the host.

use crate::desktop::{DesktopIndex, Paths};
use crate::unit;
use std::io::ErrorKind;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Not in any sandbox the broker knows.
    Host,
    /// In a Flatpak sandbox. Only this counts as "sandboxed" in the spec.
    Flatpak,
    /// In another sandbox (Snap, Linyaps): app ID is always empty.
    OtherSandbox,
    /// The process could not be identified. Treated like `OtherSandbox`.
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub kind: Kind,
    pub app_id: String,
}

impl Identity {
    pub fn unknown() -> Identity {
        Identity { kind: Kind::Unknown, app_id: String::new() }
    }

    /// Sandboxed in the sense of the spec (Section 1): Flatpak.
    pub fn sandboxed(&self) -> bool {
        self.kind == Kind::Flatpak
    }

    /// Unsandboxed callers may use `SetName`. Callers in other sandboxes or
    /// that could not be identified may not.
    // SPEC-QUESTION: Section 3 only says SetName is rejected for "sandboxed"
    // (Flatpak) callers. Callers in other sandboxes, and callers whose
    // process could not be inspected, are rejected too: otherwise a Snap could
    // pick any app ID, which the rationale ("Why only Flatpak") rules out.
    pub fn may_set_name(&self) -> bool {
        self.kind == Kind::Host
    }
}

enum Probe<T> {
    Yes(T),
    No,
    Error,
}

/// Identifies the process `pid`. `index` is used for the desktop-file
/// requirement on unit-derived app IDs.
pub fn identify_pid(paths: &Paths, index: &DesktopIndex, pid: u32) -> Identity {
    let proc_dir = paths.proc_root.join(pid.to_string());
    match probe_flatpak(&proc_dir) {
        Probe::Yes(app_id) => return Identity { kind: Kind::Flatpak, app_id },
        Probe::Error => return Identity::unknown(),
        Probe::No => {}
    }
    let cgroup = std::fs::read_to_string(proc_dir.join("cgroup"));
    let Ok(cgroup) = cgroup else { return Identity::unknown() };
    if is_snap_cgroup(&cgroup) {
        return Identity { kind: Kind::OtherSandbox, app_id: String::new() };
    }
    match probe_linyaps(&proc_dir) {
        Probe::Yes(()) => return Identity { kind: Kind::OtherSandbox, app_id: String::new() },
        Probe::Error => return Identity::unknown(),
        Probe::No => {}
    }
    let app_id = host_app_id(paths, index, &cgroup);
    Identity { kind: Kind::Host, app_id }
}

/// The app ID of an unsandboxed process from its cgroup file: from the
/// systemd unit, only if a desktop file has that ID and it is not an
/// installed Flatpak (spec Section 3).
pub fn host_app_id(paths: &Paths, index: &DesktopIndex, cgroup: &str) -> String {
    let Some(unit) = unit::user_unit_from_cgroup(cgroup) else { return String::new() };
    let app_id = unit::app_id_from_unit(&unit);
    if app_id.is_empty() || !index.has_desktop_file(&app_id) || paths.is_installed_flatpak(&app_id) {
        return String::new();
    }
    app_id
}

fn is_fuse(path: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return false };
        let mut buf: libc::statfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statfs(c.as_ptr(), &mut buf) } == 0 {
            return buf.f_type as i64 == 0x65735546;
        }
        false
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = path;
        false
    }
}

/// Opens `<proc>/root/<file>` like xdg-desktop-portal: a root that cannot be
/// opened because it is on FUSE means "not this kind"; ENOENT for the file
/// means "not this kind"; other errors are errors.
fn read_in_root(proc_dir: &Path, file: &str) -> Probe<String> {
    let root = proc_dir.join("root");
    if let Err(e) = std::fs::read_dir(&root) {
        if e.kind() == ErrorKind::PermissionDenied && is_fuse(&root) {
            return Probe::No;
        }
        return Probe::Error;
    }
    match std::fs::read(root.join(file)) {
        Ok(bytes) => Probe::Yes(String::from_utf8_lossy(&bytes).into_owned()),
        Err(e) if e.kind() == ErrorKind::NotFound => Probe::No,
        // A directory named like the file still marks the sandbox.
        Err(e) if e.kind() == ErrorKind::IsADirectory => Probe::Yes(String::new()),
        Err(_) => Probe::Error,
    }
}

fn probe_flatpak(proc_dir: &Path) -> Probe<String> {
    match read_in_root(proc_dir, ".flatpak-info") {
        Probe::Yes(text) => Probe::Yes(keyfile_get(&text, "Application", "name").unwrap_or_default()),
        Probe::No => Probe::No,
        Probe::Error => Probe::Error,
    }
}

fn probe_linyaps(proc_dir: &Path) -> Probe<()> {
    match read_in_root(proc_dir, ".linyaps") {
        Probe::Yes(_) => Probe::Yes(()),
        Probe::No => Probe::No,
        Probe::Error => Probe::Error,
    }
}

/// xdg-desktop-portal's Snap check: a freezer, named systemd or unified
/// cgroup line whose path contains `/snap.`.
pub fn is_snap_cgroup(cgroup: &str) -> bool {
    cgroup.lines().any(|line| {
        let mut parts = line.splitn(3, ':');
        let (_, Some(controller), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            return false;
        };
        matches!(controller, "freezer" | "name=systemd" | "") && path.contains("/snap.")
    })
}

/// Reads `key` in `[group]` of a GKeyFile-style file.
pub fn keyfile_get(text: &str, group: &str, key: &str) -> Option<String> {
    let header = format!("[{group}]");
    let mut in_group = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_group = line == header;
        } else if in_group
            && let Some((k, v)) = line.split_once('=')
                && k.trim() == key {
                    return Some(v.trim().to_string());
                }
    }
    None
}

/// The PID behind a pidfd, from `/proc/self/fdinfo`.
pub fn pid_from_pidfd(fd: i32) -> Option<u32> {
    let info = std::fs::read_to_string(format!("/proc/self/fdinfo/{fd}")).ok()?;
    let pid: i64 = info.lines().find_map(|l| l.strip_prefix("Pid:"))?.trim().parse().ok()?;
    (pid > 0).then_some(pid as u32)
}

/// True if the process behind the pidfd is still alive, so that the PID read
/// from it was not reused while the broker looked at `/proc`.
pub fn pidfd_alive(fd: i32) -> bool {
    #[cfg(target_os = "linux")]
    {
        let r = unsafe { libc::syscall(libc::SYS_pidfd_send_signal, fd, 0, std::ptr::null::<libc::siginfo_t>(), 0) };
        r == 0
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = fd;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snap_detection() {
        assert!(is_snap_cgroup("0::/user.slice/user-1000.slice/user@1000.service/app.slice/snap.firefox.firefox-1.scope\n"));
        assert!(!is_snap_cgroup("0::/user.slice/user-1000.slice/session-2.scope\n"));
        assert!(!is_snap_cgroup("5:cpu:/snap.x\n"));
    }

    #[test]
    fn keyfile() {
        let t = "[Application]\nname=org.example.Mail\nruntime=x\n[Instance]\nname=nope\n";
        assert_eq!(keyfile_get(t, "Application", "name").as_deref(), Some("org.example.Mail"));
    }
}
