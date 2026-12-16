//! Caller identity, following xdg-desktop-portal's
//! `xdp_app_info_new`: Flatpak, then Snap, then Linyaps, then the host.

use crate::desktop::{DesktopIndex, Paths};
use crate::unit;
use freedesktop_desktop_entry::GenericEntry;
use std::io::{self, ErrorKind};
use std::os::fd::{AsRawFd, BorrowedFd};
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
        let app_id = keyfile_get(&info, "Application", "name").unwrap_or_default();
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

pub fn identify_pidfd(paths: &Paths, index: &DesktopIndex, fd: BorrowedFd<'_>) -> Identity {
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
    const FUSE_SUPER_MAGIC: rustix::fs::FsWord = 0x65735546;
    rustix::fs::statfs(path).is_ok_and(|s| s.f_type == FUSE_SUPER_MAGIC)
}

#[cfg(not(target_os = "linux"))]
fn is_fuse(_: &Path) -> bool {
    false
}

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
    let entry = GenericEntry::from_str("", text).ok()?;
    entry.group(group)?.entry(key).map(String::from)
}

fn pid_from_pidfd(fd: BorrowedFd<'_>) -> Option<u32> {
    let info = std::fs::read_to_string(format!("/proc/self/fdinfo/{}", fd.as_raw_fd())).ok()?;
    let pid: i64 = info
        .lines()
        .find_map(|l| l.strip_prefix("Pid:"))?
        .trim()
        .parse()
        .ok()?;
    (pid > 0).then_some(pid as u32)
}

#[cfg(target_os = "linux")]
fn pidfd_alive(fd: BorrowedFd<'_>) -> bool {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};
    let mut fds = [PollFd::new(&fd, PollFlags::IN)];
    poll(&mut fds, Some(&Timespec::default())) == Ok(0)
}

#[cfg(not(target_os = "linux"))]
fn pidfd_alive(_: BorrowedFd<'_>) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::fd::AsFd;

    #[cfg(target_os = "linux")]
    fn pidfd_open(pid: u32) -> std::os::fd::OwnedFd {
        use rustix::process::{Pid, PidfdFlags, pidfd_open};
        pidfd_open(Pid::from_raw(pid as i32).unwrap(), PidfdFlags::empty()).unwrap()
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
        assert_eq!(identify_pidfd(&paths, &index, me.as_fd()).kind, Kind::Host);
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let fd = pidfd_open(child.id());
        child.wait().unwrap();
        assert_eq!(
            identify_pidfd(&paths, &index, fd.as_fd()),
            Identity::unknown()
        );
    }
}
