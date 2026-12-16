#![allow(dead_code, unused_imports, clippy::type_complexity)]

mod client;
mod env;
mod prompter;
mod provider;

pub use client::*;
pub use env::*;
pub use prompter::*;
pub use provider::*;

use std::time::Duration;
use tokio::sync::{Mutex, MutexGuard};
use verbs_broker::prompt::Answer;

pub const BROKER: &str = "nz.blair.Verbs";
pub const PATH: &str = "/nz/blair/Verbs";
pub const IFACE: &str = "nz.blair.Verbs1";
pub const MAIL: &str = "org.example.Mail";
pub const ASSISTANT: &str = "org.example.Assistant";
pub const ACCESS_DENIED: &str = "org.freedesktop.DBus.Error.AccessDenied";
pub const INVALID_ARGS: &str = "org.freedesktop.DBus.Error.InvalidArgs";
pub const LIMITS_EXCEEDED: &str = "org.freedesktop.DBus.Error.LimitsExceeded";

pub const MAIL_ACTIONS: &str = r#"[
  {"name":"search","title":"Search messages","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"archive","inputSchema":{"type":"object"},"confirmation":"prompt"},
  {"name":"send","title":"Send email","description":"Sends it.","inputSchema":{"type":"object","properties":{"to":{"type":"string"},"n":{"type":"number"}},"required":["to"]}},
  {"name":"slow","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"fail","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"bad"},
  "junk"
]"#;

static BUS_NAME_LOCK: Mutex<()> = Mutex::const_new(());

pub async fn bus_name_lock() -> MutexGuard<'static, ()> {
    BUS_NAME_LOCK.lock().await
}

pub async fn wait_for<F, Fut>(what: &str, mut f: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for _ in 0..100 {
        if f().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

pub async fn wait_until_running(app_id: &str, running: bool) {
    let probe = Client::named("org.example.Probe").await;
    wait_for("provider running state", || async {
        let apps = probe.list_apps().await.unwrap();
        apps.iter()
            .any(|(id, d)| id == app_id && dict_bool(d, "running") == Some(running))
    })
    .await;
}

/// A started broker with Mail installed, and Mail running with [`MAIL_ACTIONS`].
pub async fn mail_env(answer: Answer) -> (Env, Provider) {
    let mut env = Env::new(answer);
    env.add_desktop_file(MAIL, "Mail", true);
    env.start().await;
    let p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    (env, p)
}

/// A client named `app_id` that the user has connected to Mail, with the signals of connecting consumed.
pub async fn connected_client(env: &Env, app_id: &str) -> Client {
    let mut c = Client::named(app_id).await;
    let answer = *env.prompter.answer.lock().unwrap();
    env.prompter.set(Answer::Allow);
    c.request_connection("connect", MAIL, None).await.unwrap();
    assert_eq!(c.finished("connect").await.0, 0);
    c.forget_signals(Duration::ZERO).await;
    env.prompter.set(answer);
    c
}

pub fn action_names(list: &str) -> Vec<String> {
    let v: serde_json::Value = serde_json::from_str(list).unwrap();
    v.as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap().to_string())
        .collect()
}

pub fn padded_to(len: usize, prefix: &str, suffix: &str) -> String {
    format!(
        "{prefix}{}{suffix}",
        "x".repeat(len - prefix.len() - suffix.len())
    )
}
