mod common;

use common::*;
use std::time::Duration;
use verbs_broker::prompt::Answer;

const SEARCH_ONLY: &str =
    r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"none"}]"#;

async fn mail_installed_and_connected_to_assistant() -> Env {
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("search", "none")]);
    env.start().await;
    env
}

#[tokio::test(flavor = "multi_thread")]
async fn list_apps_lists_installed_providers_only() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.add_desktop_file("org.example.NotProvider", "Plain", false);
    env.add_desktop_file("firefox", "Not a bus name", true);
    env.start().await;
    let apps = Client::named(ASSISTANT).await.list_apps().await.unwrap();
    assert_eq!(apps.len(), 1);
    let (id, d) = &apps[0];
    assert_eq!(id, MAIL);
    assert_eq!(dict_str(d, "name").as_deref(), Some("Mail"));
    assert_eq!(
        dict_str(d, "icon").as_deref(),
        Some("icon-org.example.Mail")
    );
    let flags = ["connected", "running", "pending"].map(|k| dict_bool(d, k));
    assert_eq!(flags, [Some(false); 3]);
}

#[tokio::test(flavor = "multi_thread")]
async fn unsandboxed_owner_of_an_installed_flatpak_name_is_ignored() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_installed_flatpak("org.example.Flat");
    env.add_desktop_file("org.example.Flat", "Flat", true);
    env.start().await;
    let p = start_provider("org.example.Flat", "[]").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(p.list_actions_calls(), 0);
    assert_eq!(
        dict_bool(
            &Client::named(ASSISTANT).await.app("org.example.Flat").await,
            "running"
        ),
        Some(false)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_owner_is_the_provider_only_if_its_app_id_is_the_name() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.start().await;
    let probe = Client::named(ASSISTANT).await;
    env.see_new_connections_as_flatpak("org.example.Other");
    let impostor = start_provider(MAIL, "[]").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(impostor.list_actions_calls(), 0);
    assert_eq!(dict_bool(&probe.app(MAIL).await, "running"), Some(false));
    env.see_new_connections_as_flatpak(MAIL);
    let _mail = start_provider(MAIL, "[]").await;
    wait_for("the Flatpak provider running", || async {
        dict_bool(&probe.app(MAIL).await, "running") == Some(true)
    })
    .await;
    assert_eq!(impostor.list_actions_calls(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn providers_are_found_when_desktop_files_appear() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.start().await;
    let _p = start_provider("org.example.Late", "[]").await;
    env.add_desktop_file("org.example.Late", "Late", true);
    wait_until_running("org.example.Late", true).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn providers_are_dropped_when_desktop_files_disappear() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    env.remove_desktop_file(MAIL);
    wait_for("provider unlisted", || async {
        c.list_apps().await.unwrap().is_empty()
    })
    .await;
    c.request_connection("r", MAIL, None).await.unwrap();
    assert_eq!(reason(&c.finished("r").await.1).as_deref(), Some("failed"));
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_is_not_running_until_its_first_list_actions_replies() {
    let _bus = bus_name_lock().await;
    let env = mail_installed_and_connected_to_assistant().await;
    let p = start_provider_holding_list_actions(MAIL, SEARCH_ONLY).await;
    wait_for("ListActions called", || async {
        p.list_actions_calls() == 1
    })
    .await;
    let mut connected = Client::named(ASSISTANT).await;
    let mut other = Client::named("org.example.Other").await;

    assert_eq!(
        dict_bool(&connected.app(MAIL).await, "running"),
        Some(false)
    );
    assert_eq!(connected.list_actions(MAIL).await.unwrap(), "[]");
    connected.invoke("i", MAIL, "search", "{}").await.unwrap();
    assert_eq!(
        reason(&connected.finished("i").await.1).as_deref(),
        Some("not_running")
    );
    other.request_connection("named", MAIL, None).await.unwrap();
    assert_eq!(
        reason(&other.finished("named").await.1).as_deref(),
        Some("not_running")
    );
    other.request_connection("chooser", "", None).await.unwrap();
    assert_eq!(other.finished("chooser").await.0, 1);
    assert!(
        env.prompter.seen.lock().unwrap().choosers[0]
            .providers
            .is_empty()
    );
    assert!(p.calls().is_empty());

    p.release_list_actions();
    wait_until_running(MAIL, true).await;
    assert_eq!(
        action_names(&connected.list_actions(MAIL).await.unwrap()),
        ["search"]
    );
    connected.invoke("j", MAIL, "search", "{}").await.unwrap();
    assert_eq!(connected.finished("j").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "waits out the 25-second ListActions timeout"]
async fn provider_that_never_lists_runs_with_no_actions_after_25_seconds() {
    let _bus = bus_name_lock().await;
    let _env = mail_installed_and_connected_to_assistant().await;
    let p = start_provider_holding_list_actions(MAIL, SEARCH_ONLY).await;
    let c = Client::named(ASSISTANT).await;
    tokio::time::sleep(Duration::from_secs(24)).await;
    assert_eq!(dict_bool(&c.app(MAIL).await, "running"), Some(false));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(dict_bool(&c.app(MAIL).await, "running"), Some(true));
    assert_eq!(c.list_actions(MAIL).await.unwrap(), "[]");

    p.release_list_actions();
    p.notify_changed().await;
    wait_for("actions listed", || async {
        c.list_actions(MAIL).await.unwrap() != "[]"
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn malformed_action_lists_count_as_no_actions() {
    let _bus = bus_name_lock().await;
    let _env = mail_installed_and_connected_to_assistant().await;
    let p = start_provider(MAIL, SEARCH_ONLY).await;
    let c = Client::named(ASSISTANT).await;
    for bad in [
        "",
        "not json",
        "{}",
        r#"{"name":"search"}"#,
        "[",
        "null",
        r#"[{"name":"search","inputSchema":{"type":"object"}}] x"#,
    ] {
        p.set_actions(SEARCH_ONLY).await;
        wait_for("valid list", || async {
            c.list_actions(MAIL).await.unwrap() != "[]"
        })
        .await;
        p.set_actions(bad).await;
        wait_for(&format!("{bad:?} treated as empty"), || async {
            c.list_actions(MAIL).await.unwrap() == "[]"
        })
        .await;
    }
    assert_eq!(dict_bool(&c.app(MAIL).await, "running"), Some(true));
}

#[tokio::test(flavor = "multi_thread")]
async fn list_actions_error_counts_as_running_with_no_actions() {
    let _bus = bus_name_lock().await;
    let _env = mail_installed_and_connected_to_assistant().await;
    let p = start_provider_holding_list_actions(MAIL, SEARCH_ONLY).await;
    p.state
        .list_actions_fails
        .store(true, std::sync::atomic::Ordering::SeqCst);
    p.release_list_actions();
    wait_until_running(MAIL, true).await;
    assert_eq!(
        Client::named(ASSISTANT)
            .await
            .list_actions(MAIL)
            .await
            .unwrap(),
        "[]"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_actions_changed_during_a_list_actions_call_fetches_once_more_after_it() {
    let _bus = bus_name_lock().await;
    let _env = mail_installed_and_connected_to_assistant().await;
    let p = start_provider_holding_list_actions(MAIL, SEARCH_ONLY).await;
    wait_for("ListActions called", || async {
        p.list_actions_calls() == 1
    })
    .await;
    *p.state.actions.lock().unwrap() =
        SEARCH_ONLY.replace("search\"", "search\",\"title\":\"Latest\"");
    for _ in 0..3000 {
        p.notify_changed().await;
    }
    assert_eq!(p.list_actions_calls(), 1);
    p.release_list_actions();
    let c = Client::named(ASSISTANT).await;
    wait_for("latest list applied", || async {
        c.list_actions(MAIL).await.unwrap().contains("Latest")
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(p.list_actions_calls(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_actions_changed_from_anyone_but_the_provider_is_ignored() {
    let _bus = bus_name_lock().await;
    let _env = mail_installed_and_connected_to_assistant().await;
    let p = start_provider(MAIL, SEARCH_ONLY).await;
    wait_until_running(MAIL, true).await;
    let stranger = Client::new().await;
    let named = Client::named(ASSISTANT).await;
    for c in [&stranger, &named] {
        c.call("NotifyActionsChanged", &()).await.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(p.list_actions_calls(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn calls_go_to_the_owners_unique_name() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "search", "{}").await.unwrap();
    c.finished("i").await;
    let unique = p.unique_name();
    assert_eq!(p.calls()[0].destination, unique);
    assert_eq!(*p.state.list_actions_destinations.lock().unwrap(), [unique]);
}

#[tokio::test(flavor = "multi_thread")]
async fn new_owner_of_a_provider_name_takes_over_and_ends_calls_to_the_old_one() {
    let _bus = bus_name_lock().await;
    let (env, old) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("in-flight", MAIL, "slow", "{}").await.unwrap();
    wait_for("slow call forwarded", || async { !old.calls().is_empty() }).await;

    let new = start_provider(MAIL, MAIL_ACTIONS).await;
    let (status, res) = c.finished("in-flight").await;
    assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
    wait_for("new owner listed", || async {
        new.list_actions_calls() == 1
    })
    .await;
    wait_until_running(MAIL, true).await;
    c.invoke("after", MAIL, "search", "{}").await.unwrap();
    assert_eq!(c.finished("after").await.0, 0);
    assert_eq!(old.calls().len(), 1);
    assert_eq!(new.calls()[0].destination, new.unique_name());
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_leaving_the_bus_ends_forwarded_calls_with_failed() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("in-flight", MAIL, "slow", "{}").await.unwrap();
    wait_for("slow call forwarded", || async { !p.calls().is_empty() }).await;
    p.conn.clone().close().await.unwrap();
    let (status, res) = c.finished("in-flight").await;
    assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
    wait_until_running(MAIL, false).await;
}
