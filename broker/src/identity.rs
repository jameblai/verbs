//! Caller identity (spec Section 3), following xdg-desktop-portal's
//! `xdp_app_info_new`: Flatpak, then Snap, then Linyaps, then the host.

use crate::desktop::{DesktopIndex, Paths, keyfile_entries};
use crate::unit;
use std::io::{self, ErrorKind};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Host,
    Flatpak,
    OtherSandbox,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub kind: Kind,
    pub app_id: String,
}

impl Identity {
    pub fn unknown() -> Identity {
        Identity {
            kind: Kind::Unknown,
            app_id: String::new(),
        }
    }

    pub fn sandboxed(&self) -> bool {
        self.kind == Kind::Flatpak
    }

    pub fn may_set_name(&self) -> bool {
        self.kind == Kind::Host
    }
}

pub fn identify_pid(paths: &Paths, index: &DesktopIndex, pid: u32) -> Identity {
    try_identify(paths, index, &paths.proc_root.join(pid.to_string()))
        .unwrap_or_else(|_| Identity::unknown())
}

fn try_identify(paths: &Paths, index: &DesktopIndex, proc_dir: &Path) -> io::Result<Identity> {
    if let Some(info) = read_in_root(proc_dir, ".flatpak-info")? {
        let app_id = keyfile_get(&info, "[Application]", "name").unwrap_or_default();
        return Ok(Identity {
            kind: Kind::Flatpak,
            app_id,
        });
    }
    let cgroup = std::fs::read_to_string(proc_dir.join("cgroup"))?;
    if is_snap_cgroup(&cgroup) || read_in_root(proc_dir, ".linyaps")?.is_some() {
        return Ok(Identity {
            kind: Kind::OtherSandbox,
            app_id: String::new(),
        });
    }
    Ok(Identity {
        kind: Kind::Host,
        app_id: host_app_id(paths, index, &cgroup),
    })
}

pub fn identify_pidfd(paths: &Paths, index: &DesktopIndex, fd: i32) -> Identity {
    let Some(pid) = pid_from_pidfd(fd) else {
        return Identity::unknown();
    };
    let id = identify_pid(paths, index, pid);
    // The PID may have been reused if the process exited while /proc was read.
    if pidfd_alive(fd) {
        id
    } else {
        Identity::unknown()
    }
}

pub fn host_app_id(paths: &Paths, index: &DesktopIndex, cgroup: &str) -> String {
    let Some(unit) = unit::user_unit_from_cgroup(cgroup) else {
        return String::new();
    };
    let app_id = unit::app_id_from_unit(&unit);
    if app_id.is_empty() || !index.has_desktop_file(&app_id) || paths.is_installed_flatpak(&app_id)
    {
        return String::new();
    }
    app_id
}

#[cfg(target_os = "linux")]
fn is_fuse(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    const FUSE_SUPER_MAGIC: i64 = 0x65735546;
    let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut buf: libc::statfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statfs(c.as_ptr(), &mut buf) }) == 0 && buf.f_type as i64 == FUSE_SUPER_MAGIC
}

#[cfg(not(target_os = "linux"))]
fn is_fuse(_: &Path) -> bool {
    false
}

/// Reads `<proc>/root/<file>` like xdg-desktop-portal: a root that cannot be
/// opened because it is on FUSE means "not this kind"; ENOENT for the file
/// means "not this kind"; other errors are errors.
fn read_in_root(proc_dir: &Path, file: &str) -> io::Result<Option<String>> {
    let root = proc_dir.join("root");
    if let Err(e) = std::fs::read_dir(&root) {
        return if e.kind() == ErrorKind::PermissionDenied && is_fuse(&root) {
            Ok(None)
        } else {
            Err(e)
        };
    }
    match std::fs::read(root.join(file)) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) if e.kind() == ErrorKind::IsADirectory => Ok(Some(String::new())),
        Err(e) => Err(e),
    }
}

/// xdg-desktop-portal's Snap check.
pub fn is_snap_cgroup(cgroup: &str) -> bool {
    cgroup.lines().any(|line| {
        let mut parts = line.splitn(3, ':');
        let (_, Some(controller), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            return false;
        };
        matches!(controller, "freezer" | "name=systemd" | "") && path.contains("/snap.")
    })
}

fn keyfile_get(text: &str, group: &str, key: &str) -> Option<String> {
    keyfile_entries(text)
        .into_iter()
        .find(|&(g, k, _)| g == group && k == key)
        .map(|(_, _, v)| v.to_string())
}

fn pid_from_pidfd(fd: i32) -> Option<u32> {
    let info = std::fs::read_to_string(format!("/proc/self/fdinfo/{fd}")).ok()?;
    let pid: i64 = info
        .lines()
        .find_map(|l| l.strip_prefix("Pid:"))?
        .trim()
        .parse()
        .ok()?;
    (pid > 0).then_some(pid as u32)
}

#[cfg(target_os = "linux")]
fn pidfd_alive(fd: i32) -> bool {
    unsafe {
        libc::syscall(
            libc::SYS_pidfd_send_signal,
            fd,
            0,
            std::ptr::null::<libc::siginfo_t>(),
            0,
        ) == 0
    }
}

#[cfg(not(target_os = "linux"))]
fn pidfd_alive(_: i32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snap_detection() {
        assert!(is_snap_cgroup(
            "0::/user.slice/user-1000.slice/user@1000.service/app.slice/snap.firefox.firefox-1.scope\n"
        ));
        assert!(!is_snap_cgroup(
            "0::/user.slice/user-1000.slice/session-2.scope\n"
        ));
        assert!(!is_snap_cgroup("5:cpu:/snap.x\n"));
    }

    #[cfg(target_os = "linux")]
    fn pidfd_open(pid: u32) -> i32 {
        (unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) }) as i32
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn pidfd_identifies_a_live_process_and_not_an_exited_one() {
        let paths = Paths {
            data_home: "/nonexistent".into(),
            data_dirs: vec![],
            flatpak_installations: vec![],
            proc_root: "/proc".into(),
        };
        let index = DesktopIndex::default();
        let me = pidfd_open(std::process::id());
        assert_eq!(identify_pidfd(&paths, &index, me).kind, Kind::Host);
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let fd = pidfd_open(child.id());
        child.wait().unwrap();
        assert_eq!(identify_pidfd(&paths, &index, fd), Identity::unknown());
        unsafe { libc::close(me) };
        unsafe { libc::close(fd) };
    }
}
