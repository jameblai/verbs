use clap::Parser;
use std::path::PathBuf;
use std::time::Duration;
use verbs_broker::desktop::Paths;
use verbs_broker::prompt::{PrompterFlag, prompter_from_flag};
use verbs_broker::{Broker, Config};

#[derive(Parser)]
struct Args {
    /// How the broker asks the user
    ///
    /// tty and fixed:* are for development and tests only; they do not meet
    /// the spec's requirements for prompts.
    #[arg(long, value_enum, value_name = "NAME", default_value = "gui")]
    prompter: PrompterFlag,
    /// Where connections are stored
    /// [default: $XDG_STATE_HOME/verbs, or ~/.local/state/verbs]
    #[arg(long, value_name = "DIR")]
    state_dir: Option<PathBuf>,
    /// Where verbs-prompter and verbs-settings are [default: the directory of
    /// verbs-broker if they are there, otherwise ../libexec/verbs from it]
    #[arg(long, value_name = "DIR")]
    helper_dir: Option<PathBuf>,
}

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

fn default_helper_dir() -> PathBuf {
    let bin = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_else(|| fail("cannot find the broker's own directory; pass --helper-dir"));
    let libexec = bin.join("../libexec/verbs");
    if !bin.join("verbs-prompter").exists() && libexec.is_dir() {
        libexec
    } else {
        bin
    }
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    let helper_dir = args.helper_dir.unwrap_or_else(default_helper_dir);
    let prompter = prompter_from_flag(args.prompter, &helper_dir);
    let cfg = Config {
        paths: Paths::from_env(),
        state_dir: args.state_dir.unwrap_or_else(default_state_dir),
        prompter,
        deny_cooldown: Duration::from_secs(5),
        desktop_rescan_interval: Duration::from_secs(2),
        settings_helper: helper_dir.join("verbs-settings"),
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
    eprintln!("verbs-broker: {msg}");
    std::process::exit(2);
}
