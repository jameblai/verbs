mod common;

use common::*;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use verbs_broker::prompt::Answer;
use zbus::zvariant::Value;

const FAKE_PROMPTER: &str = r#"read -r request
printf '%s\n' "$request" > "$0.request"
printf '%s' "${XDG_ACTIVATION_TOKEN-none}" > "$0.token"
echo $$ > "$0.pid"
case "$(cat "$0.mode")" in
  crash) exit 3 ;;
  hang) exec sleep 600 ;;
  *) cat "$0.mode" ;;
esac"#;

const FAKE_SETTINGS: &str = r#"echo $$ >> "$0.pids"
read -r update
printf '%s\n' "$update" >> "$0.updates"
cat "$0.remove"
while read -r update; do printf '%s\n' "$update" >> "$0.updates"; done"#;

const OTHER: &str = "org.example.Other";

fn sidecar(env: &Env, helper: &str, ext: &str) -> PathBuf {
    env.bin_dir().join(format!("{helper}.{ext}"))
}

fn read(path: PathBuf) -> String {
    std::fs::read_to_string(path).unwrap_or_default()
}

fn prompt_request(env: &Env) -> serde_json::Value {
    serde_json::from_str(&read(sidecar(env, "verbs-prompter", "request"))).unwrap()
}

async fn gui_env(mode: &str) -> (Env, Provider) {
    let mut env = Env::new(Answer::Deny);
    env.gui = true;
    env.add_helper("verbs-prompter", FAKE_PROMPTER);
    std::fs::write(sidecar(&env, "verbs-prompter", "mode"), mode).unwrap();
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("send", "always")]);
    env.start().await;
    let p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    (env, p)
}

fn with_token(reason: Option<&str>) -> HashMap<&'static str, Value<'static>> {
    let mut o = HashMap::from([("activation_token", Value::from("token-1"))]);
    if let Some(r) = reason {
        o.insert("reason", Value::from(r.to_string()));
    }
    o
}

#[tokio::test(flavor = "multi_thread")]
async fn connection_prompt_window_allows_with_the_client_activation_token() {
    let _bus = bus_name_lock().await;
    let (env, _p) = gui_env(r#""allow""#).await;
    let mut c = Client::named(OTHER).await;
    c.request_connection_opts("c", MAIL, with_token(Some("To help.")))
        .await
        .unwrap();
    assert_eq!(c.finished("c").await.0, 0);
    let shown = &prompt_request(&env)["connection"];
    assert_eq!(
        (
            &shown["provider_app_id"],
            &shown["reason"],
            &shown["actions"][0]
        ),
        (
            &json!(MAIL),
            &json!("To help."),
            &json!(["none", "Search messages"])
        )
    );
    assert_eq!(read(sidecar(&env, "verbs-prompter", "token")), "token-1");
}

#[tokio::test(flavor = "multi_thread")]
async fn denied_call_prompt_window_gets_no_activation_token() {
    let _bus = bus_name_lock().await;
    let (env, p) = gui_env(r#""deny""#).await;
    let mut c = Client::named(ASSISTANT).await;
    c.invoke_opts("i", MAIL, "send", r#"{"to":"a","x":1}"#, with_token(None))
        .await
        .unwrap();
    assert_eq!(c.finished("i").await.0, 1);
    assert_eq!(
        prompt_request(&env)["call"]["arguments"][1],
        json!({"name": "x", "value": "1", "declared": false})
    );
    assert_eq!(read(sidecar(&env, "verbs-prompter", "token")), "none");
    assert!(p.state.calls.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn crashed_prompt_window_means_the_prompt_cannot_be_shown() {
    let _bus = bus_name_lock().await;
    let (_env, p) = gui_env("crash").await;
    let mut c = Client::named(ASSISTANT).await;
    c.invoke("i", MAIL, "send", r#"{"to":"a"}"#).await.unwrap();
    let (status, res) = c.finished("i").await;
    assert_eq!(
        (status, reason(&res).as_deref()),
        (2, Some("prompt_unavailable"))
    );
    assert!(p.state.calls.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_request_kills_its_prompt_window() {
    let _bus = bus_name_lock().await;
    let (env, _p) = gui_env("hang").await;
    let mut c = Client::named(ASSISTANT).await;
    c.invoke("i", MAIL, "send", r#"{"to":"a"}"#).await.unwrap();
    let pid_file = sidecar(&env, "verbs-prompter", "pid");
    wait_for("the prompt window", || async {
        !read(pid_file.clone()).is_empty()
    })
    .await;
    let stat = format!("/proc/{}/stat", read(pid_file).trim());
    c.cancel("i").await.unwrap();
    assert_eq!(
        reason(&c.finished("i").await.1).as_deref(),
        Some("cancelled")
    );
    wait_for("the prompt window to be killed", || async {
        std::fs::read_to_string(&stat).map_or(true, |s| s.contains(") Z "))
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn open_settings_starts_one_window_that_can_remove_connections() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Deny);
    env.add_helper("verbs-settings", FAKE_SETTINGS);
    let remove = json!({"remove": {"client_app_id": ASSISTANT, "client_sandboxed": false, "provider_app_id": MAIL}});
    std::fs::write(
        sidecar(&env, "verbs-settings", "remove"),
        format!("{remove}\n"),
    )
    .unwrap();
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("send", "always")]);
    env.start().await;
    let mut assistant = Client::named(ASSISTANT).await;
    let anonymous = Client::new().await;
    anonymous.call("OpenSettings", &()).await.unwrap();
    let (app, connected): (String, bool) = assistant
        .next_signal("ConnectionChanged")
        .await
        .body()
        .deserialize()
        .unwrap();
    assert_eq!((app.as_str(), connected), (MAIL, false));
    anonymous.call("OpenSettings", &()).await.unwrap();
    let updates_file = sidecar(&env, "verbs-settings", "updates");
    wait_for(
        "the updated list and the request to come forward",
        || async { read(updates_file.clone()).lines().count() == 3 },
    )
    .await;
    let updates: Vec<serde_json::Value> = read(updates_file)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(
        (
            &updates[0]["connections"][0]["provider_name"],
            &updates[0]["connections"][0]["actions"]
        ),
        (&json!("Mail"), &json!([["always", "send"]]))
    );
    assert_eq!(updates[1..], [json!({"connections": []}), json!("present")]);
    assert_eq!(
        read(sidecar(&env, "verbs-settings", "pids"))
            .lines()
            .count(),
        1
    );
    assert_eq!(
        err_name(&assistant.list_actions(MAIL).await.unwrap_err()),
        ACCESS_DENIED
    );
    assert!(!read(env.state_dir().join("connections.json")).contains(MAIL));
}

#[tokio::test(flavor = "multi_thread")]
async fn settings_window_shows_titles_from_the_last_action_list() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Deny);
    env.add_helper("verbs-settings", FAKE_SETTINGS);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(
        ASSISTANT,
        MAIL,
        &[("send", "always"), ("archive", "prompt")],
    );
    env.start().await;
    let p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    p.conn.clone().close().await.unwrap();
    wait_until_running(MAIL, false).await;
    Client::new().await.call("OpenSettings", &()).await.unwrap();
    let updates_file = sidecar(&env, "verbs-settings", "updates");
    wait_for("the settings window's list", || async {
        !read(updates_file.clone()).is_empty()
    })
    .await;
    let update: serde_json::Value =
        serde_json::from_str(read(updates_file).lines().next().unwrap()).unwrap();
    let shown = &update["connections"][0];
    assert_eq!(
        (&shown["actions"], &shown["provider_icon"]),
        (
            &json!([["prompt", "archive"], ["always", "Send email"]]),
            &json!("icon-org.example.Mail")
        )
    );
}
