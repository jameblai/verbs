use std::path::PathBuf;
use std::time::Duration;
use verbs_broker::desktop::Paths;
use verbs_broker::prompt::prompter_from_flag;
use verbs_broker::{Broker, Config};

const USAGE: &str = "\
Usage: verbs-broker [--prompter tty|fixed:allow|fixed:deny] [--state-dir DIR]

  --prompter NAME   How the broker asks the user (default: tty).
                    tty          asks on the broker's controlling terminal
                    fixed:allow  allows every prompt (automated tests only)
                    fixed:deny   denies every prompt (automated tests only)
  --state-dir DIR   Where connections are stored
                    (default: $XDG_STATE_HOME/verbs, or ~/.local/state/verbs)
";

fn default_state_dir() -> PathBuf {
    let state_home = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| "/".into()))
                .join(".local/state")
        });
    state_home.join("verbs")
}

#[tokio::main]
async fn main() {
    let mut prompter_name = "tty".to_string();
    let mut state_dir = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let (flag, inline) = match a.split_once('=') {
            Some((f, v)) => (f.to_string(), Some(v.to_string())),
            None => (a.clone(), None),
        };
        let mut value = || {
            inline
                .clone()
                .or_else(|| args.next())
                .unwrap_or_else(|| fail(&format!("{flag} needs a value")))
        };
        match flag.as_str() {
            "--prompter" => prompter_name = value(),
            "--state-dir" => state_dir = Some(PathBuf::from(value())),
            "-h" | "--help" => {
                print!("{USAGE}");
                return;
            }
            _ => fail(&format!("unknown argument {a}")),
        }
    }
    let Some(prompter) = prompter_from_flag(&prompter_name) else {
        fail(&format!("unknown prompter {prompter_name}"))
    };
    let cfg = Config {
        paths: Paths::from_env(),
        state_dir: state_dir.unwrap_or_else(default_state_dir),
        prompter,
        deny_cooldown: Duration::from_secs(5),
        desktop_rescan_interval: Duration::from_secs(2),
    };
    let conn = zbus::Connection::session()
        .await
        .unwrap_or_else(|e| fail(&format!("cannot connect to the session bus: {e}")));
    let broker = Broker::start(conn, cfg)
        .await
        .unwrap_or_else(|e| fail(&format!("cannot start: {e}")));
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("signal handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
    broker.shutdown().await;
}

fn fail(msg: &str) -> ! {
    eprintln!("verbs-broker: {msg}\n{USAGE}");
    std::process::exit(2);
}
