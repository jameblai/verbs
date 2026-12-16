mod common;

use common::*;
use std::time::Duration;
use verbs_broker::prompt::Answer;

const FILES: &str = "org.example.Files";

const CHANGED_LEVELS: &str = r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"always"},
    {"name":"send","inputSchema":{"type":"object"},"confirmation":"none"},
    {"name":"new","inputSchema":{"type":"object"},"confirmation":"none"}]"#;

async fn seeded(actions: &[(&str, &str)]) -> Env {
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, actions);
    env.start().await;
    env
}

#[tokio::test(flavor = "multi_thread")]
async fn connecting_asks_the_user_and_reports_the_app_id() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", MAIL, Some("To help."))
        .await
        .unwrap();
    let (status, res) = c.finished("c").await;
    assert_eq!(
        (status, dict_str(&res, "app_id").as_deref()),
        (0, Some(MAIL))
    );
    let (app, connected): (String, bool) = c
        .next_signal("ConnectionChanged")
        .await
        .body()
        .deserialize()
        .unwrap();
    assert_eq!((app.as_str(), connected), (MAIL, true));
    assert_eq!(dict_bool(&c.app(MAIL).await, "connected"), Some(true));
    let p = &env.prompter.connection_prompts()[0];
    assert_eq!(
        (p.reason.as_deref(), p.provider_app_id.as_str()),
        (Some("To help."), MAIL)
    );
    let shown: Vec<&str> = p.actions.iter().map(|(_, n)| n.as_str()).collect();
    assert_eq!(
        shown,
        ["Search messages", "archive", "Send email", "slow", "fail"]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn list_actions_returns_valid_approved_definitions_unchanged() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    let list = c.list_actions(MAIL).await.unwrap();
    assert_eq!(
        action_names(&list),
        ["search", "archive", "send", "slow", "fail"]
    );
    assert!(list.contains(r#"{"name":"search","title":"Search messages","inputSchema":{"type":"object"},"confirmation":"none"}"#));
}

#[tokio::test(flavor = "multi_thread")]
async fn list_actions_needs_a_connection() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Allow).await;
    let c = Client::named(ASSISTANT).await;
    assert_eq!(
        err_name(&c.list_actions(MAIL).await.unwrap_err()),
        ACCESS_DENIED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn connecting_again_with_nothing_pending_shows_no_prompt() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.request_connection("again", MAIL, None).await.unwrap();
    assert_eq!(c.finished("again").await.0, 0);
    assert_eq!(env.prompter.connection_prompts().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn connected_client_connects_without_prompt_while_provider_is_not_running() {
    let _bus = bus_name_lock().await;
    let env = seeded(&[("search", "none")]).await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", MAIL, None).await.unwrap();
    let (status, res) = c.finished("c").await;
    assert_eq!(
        (status, dict_str(&res, "app_id").as_deref()),
        (0, Some(MAIL))
    );
    assert!(env.prompter.connection_prompts().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn connecting_to_an_app_that_is_not_an_installed_provider_fails() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file("org.example.NotProvider", "Plain", false);
    env.start().await;
    let mut c = Client::named(ASSISTANT).await;
    for (id, app) in [
        ("unknown", "org.example.Nope"),
        ("plain", "org.example.NotProvider"),
    ] {
        c.request_connection(id, app, None).await.unwrap();
        let (status, res) = c.finished(id).await;
        assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
    }
    assert!(env.prompter.connection_prompts().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn connecting_to_a_provider_that_is_not_running_ends_with_not_running() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.start().await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", MAIL, None).await.unwrap();
    assert_eq!(
        reason(&c.finished("c").await.1).as_deref(),
        Some("not_running")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_client_gets_prompt_unavailable_when_no_window_can_be_shown() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Unavailable);
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.add_desktop_file(FILES, "Files", true);
    env.start().await;
    let _mail = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    env.see_new_connections_as_flatpak(ASSISTANT);
    let mut c = Client::new().await;
    for (id, app_id) in [("running", MAIL), ("not-running", FILES)] {
        c.request_connection(id, app_id, None).await.unwrap();
        let (status, results) = c.finished(id).await;
        assert_eq!(
            (status, reason(&results).as_deref()),
            (2, Some("prompt_unavailable")),
            "{app_id}"
        );
    }
    assert_eq!(env.prompter.connection_prompts().len(), 1);
    assert_eq!(env.prompter.not_running_windows().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_client_gets_not_running_once_the_user_closes_the_window() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.see_new_connections_as_flatpak(ASSISTANT);
    env.start().await;
    env.prompter.hold();
    let mut c = Client::new().await;
    c.request_connection("c", MAIL, None).await.unwrap();
    wait_for("the not-running window", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    assert!(!c.got_finished("c", Duration::from_millis(300)).await);
    env.prompter.release();
    assert_eq!(
        reason(&c.finished("c").await.1).as_deref(),
        Some("not_running")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn withdrawn_not_running_windows_are_rate_limited() {
    let _bus = bus_name_lock().await;
    let cooldown = Duration::from_millis(400);
    let mut env = Env::new(Answer::Allow);
    env.deny_cooldown = cooldown;
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.see_new_connections_as_flatpak(ASSISTANT);
    env.start().await;
    env.prompter.hold();
    let mut c = Client::new().await;
    for i in 0..3 {
        let id = format!("r{i}");
        c.request_connection(&id, MAIL, None).await.unwrap();
        wait_for("the not-running window", || async {
            env.prompter.open_prompts() == 1
        })
        .await;
        c.cancel(&id).await.unwrap();
        assert_eq!(
            reason(&c.finished(&id).await.1).as_deref(),
            Some("cancelled")
        );
        wait_for("the window to close", || async {
            env.prompter.open_prompts() == 0
        })
        .await;
    }
    let shown = env.prompter.not_running_windows();
    assert_eq!(shown.len(), 3);
    for pair in shown.windows(2) {
        assert!(pair[1] - pair[0] >= cooldown, "{:?}", pair[1] - pair[0]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn denied_connection_is_not_stored() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Deny).await;
    let mut c = Client::named(ASSISTANT).await;
    for id in ["first", "second"] {
        c.request_connection(id, MAIL, None).await.unwrap();
        assert_eq!(c.finished(id).await.0, 1);
    }
    assert_eq!(env.prompter.connection_prompts().len(), 2);
    assert_eq!(
        err_name(&c.list_actions(MAIL).await.unwrap_err()),
        ACCESS_DENIED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn unavailable_connection_prompt_ends_with_prompt_unavailable() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Unavailable).await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", MAIL, None).await.unwrap();
    assert_eq!(
        reason(&c.finished("c").await.1).as_deref(),
        Some("prompt_unavailable")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn chooser_offers_running_providers_and_reports_the_pick() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.add_desktop_file("org.example.Stopped", "Stopped", true);
    env.start().await;
    let _p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", "", Some("Pick one."))
        .await
        .unwrap();
    let (status, res) = c.finished("c").await;
    assert_eq!(
        (status, dict_str(&res, "app_id").as_deref()),
        (0, Some(MAIL))
    );
    let chooser = env.prompter.seen.lock().unwrap().choosers[0].clone();
    let offered: Vec<(&str, &str)> = chooser
        .providers
        .iter()
        .map(|p| (p.app_id.as_str(), p.name.as_str()))
        .collect();
    assert_eq!(offered, [(MAIL, "Mail")]);
    assert_eq!(chooser.reason.as_deref(), Some("Pick one."));
    assert_eq!(env.prompter.connection_prompts().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelled_chooser_ends_as_denied() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Deny).await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", "", None).await.unwrap();
    assert_eq!(c.finished("c").await.0, 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn unavailable_chooser_ends_with_prompt_unavailable() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Unavailable).await;
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", "", None).await.unwrap();
    assert_eq!(
        reason(&c.finished("c").await.1).as_deref(),
        Some("prompt_unavailable")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_quitting_during_the_connection_prompt_fails_the_request() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    env.prompter.hold();
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", MAIL, None).await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    p.conn.release_name(MAIL).await.unwrap();
    assert_eq!(reason(&c.finished("c").await.1).as_deref(), Some("failed"));
    assert_eq!(env.prompter.open_prompts(), 0);
    assert_eq!(dict_bool(&c.app(MAIL).await, "connected"), Some(false));
}

#[tokio::test(flavor = "multi_thread")]
async fn new_and_less_strict_actions_wait_for_approval() {
    let _bus = bus_name_lock().await;
    let _env = seeded(&[("search", "none"), ("send", "always")]).await;
    let mut c = Client::named(ASSISTANT).await;
    let _p = start_provider(MAIL, CHANGED_LEVELS).await;
    c.next_signal("ActionsChanged").await;
    assert_eq!(
        action_names(&c.list_actions(MAIL).await.unwrap()),
        ["search"]
    );
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(true));
    for hidden in ["send", "new"] {
        assert_eq!(
            err_name(&c.invoke("i", MAIL, hidden, "{}").await.unwrap_err()),
            ACCESS_DENIED
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stricter_levels_take_effect_immediately() {
    let _bus = bus_name_lock().await;
    let env = seeded(&[("search", "none")]).await;
    let mut c = Client::named(ASSISTANT).await;
    let p = start_provider(MAIL, CHANGED_LEVELS).await;
    c.next_signal("ActionsChanged").await;
    c.invoke("i", MAIL, "search", "{}").await.unwrap();
    assert_eq!(c.finished("i").await.0, 0);
    assert_eq!(env.prompter.call_prompts().len(), 1);
    assert_eq!(p.calls().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn approvals_outlive_actions_that_disappear_and_return() {
    let _bus = bus_name_lock().await;
    let _env = seeded(&[("search", "none"), ("gone", "prompt")]).await;
    let mut c = Client::named(ASSISTANT).await;
    let p = start_provider(
        MAIL,
        r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"none"}]"#,
    )
    .await;
    c.next_signal("ActionsChanged").await;
    p.set_actions(
        r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"none"},
            {"name":"gone","inputSchema":{"type":"object"},"confirmation":"always"}]"#,
    )
    .await;
    c.next_signal("ActionsChanged").await;
    assert_eq!(
        action_names(&c.list_actions(MAIL).await.unwrap()),
        ["search", "gone"]
    );
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(false));
}

#[tokio::test(flavor = "multi_thread")]
async fn reconnecting_prompts_only_for_pending_actions_and_stores_them() {
    let _bus = bus_name_lock().await;
    let env = seeded(&[("search", "none"), ("send", "always")]).await;
    let mut c = Client::named(ASSISTANT).await;
    let _p = start_provider(MAIL, CHANGED_LEVELS).await;
    c.next_signal("ActionsChanged").await;
    c.request_connection("c", MAIL, None).await.unwrap();
    assert_eq!(c.finished("c").await.0, 0);
    let shown: Vec<String> = env.prompter.connection_prompts()[0]
        .actions
        .iter()
        .map(|(_, n)| n.clone())
        .collect();
    assert_eq!(shown, ["send", "new"]);
    assert_eq!(
        action_names(&c.list_actions(MAIL).await.unwrap()),
        ["search", "send", "new"]
    );
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(false));
    let stored = std::fs::read_to_string(env.state_dir().join("connections.json")).unwrap();
    assert!(
        stored.contains(r#""send": "none""#) && stored.contains(r#""search": "none""#),
        "{stored}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn actions_added_during_a_connection_prompt_stay_pending() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    env.prompter.hold();
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("c", MAIL, None).await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    let calls_before = p.list_actions_calls();
    p.set_actions(r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"none"},{"name":"new","inputSchema":{"type":"object"}}]"#)
        .await;
    wait_for("list refetched", || async {
        p.list_actions_calls() > calls_before
    })
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    env.prompter.release();
    assert_eq!(c.finished("c").await.0, 0);
    assert_eq!(
        action_names(&c.list_actions(MAIL).await.unwrap()),
        ["search"]
    );
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(true));
}

#[tokio::test(flavor = "multi_thread")]
async fn pending_is_false_while_the_provider_is_not_running() {
    let _bus = bus_name_lock().await;
    let _env = seeded(&[("search", "none")]).await;
    let d = Client::named(ASSISTANT).await.app(MAIL).await;
    assert_eq!(
        ["connected", "running", "pending"].map(|k| dict_bool(&d, k)),
        [Some(true), Some(false), Some(false)]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn disconnect_removes_the_connection_and_signals_it() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.disconnect(MAIL).await.unwrap();
    let (app, connected): (String, bool) = c
        .next_signal("ConnectionChanged")
        .await
        .body()
        .deserialize()
        .unwrap();
    assert_eq!((app.as_str(), connected), (MAIL, false));
    assert_eq!(
        err_name(&c.list_actions(MAIL).await.unwrap_err()),
        ACCESS_DENIED
    );
    let stored = std::fs::read_to_string(env.state_dir().join("connections.json")).unwrap();
    assert!(!stored.contains(ASSISTANT), "{stored}");
}

#[tokio::test(flavor = "multi_thread")]
async fn disconnect_without_a_connection_does_nothing() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    c.disconnect(MAIL).await.unwrap();
    assert!(
        !c.got_signal("ConnectionChanged", Duration::from_millis(300))
            .await
    );
}
