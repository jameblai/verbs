use std::path::Path;
use std::process::Stdio;
use tokio::process::{Child, Command};

/// Starts a helper window process with piped stdin and stdout. It is killed
/// when the returned child is dropped, and gets `activation_token` (or none)
/// in `XDG_ACTIVATION_TOKEN`.
pub(crate) fn spawn_helper(
    program: &Path,
    activation_token: Option<&str>,
) -> std::io::Result<Child> {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .env_remove("XDG_ACTIVATION_TOKEN")
        .env_remove("DESKTOP_STARTUP_ID");
    if let Some(t) = activation_token {
        cmd.env("XDG_ACTIVATION_TOKEN", t);
    }
    cmd.spawn()
}
