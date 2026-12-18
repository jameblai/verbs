mod common;

use common::*;
use verbs_broker::prompt::Answer;
use zbus::zvariant::OwnedValue;

async fn started() -> Env {
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.add_installed_flatpak("org.example.Flat");
    env.start().await;
    env
}

#[tokio::test(flavor = "multi_thread")]
async fn caller_without_app_id_is_denied_every_method() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let c = Client::new().await;
    let results = [
        c.list_apps().await.map(|_| ()),
        c.request_connection("r", MAIL, None).await,
        c.disconnect(MAIL).await,
        c.list_actions(MAIL).await.map(|_| ()),
        c.invoke("i", MAIL, "search", "{}").await,
        c.cancel("r").await,
    ];
    for r in results {
        assert_eq!(err_name(&r.unwrap_err()), ACCESS_DENIED);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn standard_interfaces_work_before_set_name_and_do_not_block_it() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let c = Client::new().await;
    let std_call = |iface: &'static str, method: &'static str| {
        c.conn
            .call_method(Some(BROKER), PATH, Some(iface), method, &())
    };
    let version = c
        .conn
        .call_method(
            Some(BROKER),
            PATH,
            Some("org.freedesktop.DBus.Properties"),
            "Get",
            &(IFACE, "version"),
        )
        .await
        .unwrap();
    assert_eq!(
        u32::try_from(version.body().deserialize::<OwnedValue>().unwrap()).unwrap(),
        1
    );
    std_call("org.freedesktop.DBus.Peer", "Ping").await.unwrap();
    std_call("org.freedesktop.DBus.Introspectable", "Introspect")
        .await
        .unwrap();
    c.set_name(ASSISTANT).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn set_name_after_another_method_is_denied() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let after_list_apps = Client::new().await;
    let _ = after_list_apps.list_apps().await;
    let after_notify = Client::new().await;
    after_notify
        .call("NotifyActionsChanged", &())
        .await
        .unwrap();
    for c in [after_list_apps, after_notify] {
        assert_eq!(
            err_name(&c.set_name(ASSISTANT).await.unwrap_err()),
            ACCESS_DENIED
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn open_settings_does_not_block_set_name() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let c = Client::new().await;
    let _ = c.call("OpenSettings", &()).await;
    c.set_name(ASSISTANT).await.unwrap();
    c.list_apps().await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn set_name_twice_is_denied() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let c = Client::named(ASSISTANT).await;
    assert_eq!(
        err_name(&c.set_name("org.example.Other").await.unwrap_err()),
        ACCESS_DENIED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn set_name_rejects_names_that_are_not_bus_names() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let too_long = format!("org.{}", "a".repeat(252));
    for bad in [
        "",
        "not a name",
        "org",
        ":1.5",
        "org..x",
        "org.1x",
        too_long.as_str(),
    ] {
        let c = Client::new().await;
        assert_eq!(
            err_name(&c.set_name(bad).await.unwrap_err()),
            INVALID_ARGS,
            "{bad:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn set_name_rejects_the_app_id_of_an_installed_flatpak() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let c = Client::new().await;
    assert_eq!(
        err_name(&c.set_name("org.example.Flat").await.unwrap_err()),
        INVALID_ARGS
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn set_name_applies_to_its_own_connection_only() {
    let _bus = bus_name_lock().await;
    let _env = started().await;
    let named = Client::named(ASSISTANT).await;
    named.list_apps().await.unwrap();
    let other = Client::new().await;
    assert_eq!(
        err_name(&other.list_apps().await.unwrap_err()),
        ACCESS_DENIED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn prompts_name_apps_by_desktop_file_name_or_else_app_id() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.add_desktop_file(ASSISTANT, "Assistant", false);
    env.start().await;
    let _p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    for app_id in [ASSISTANT, "org.example.NoDesktopFile"] {
        connected_client(&env, app_id).await;
    }
    let names: Vec<(String, String)> = env
        .prompter
        .connection_prompts()
        .into_iter()
        .map(|p| (p.client_name, p.provider_name))
        .collect();
    assert_eq!(
        names,
        [
            ("Assistant".into(), "Mail".into()),
            ("org.example.NoDesktopFile".into(), "Mail".into())
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_caller_cannot_set_another_name_or_see_which_unconnected_providers_run() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.start().await;
    let _mail = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    env.see_new_connections_as_flatpak(ASSISTANT);
    let c = Client::new().await;
    assert_eq!(
        err_name(&c.set_name("org.example.Other").await.unwrap_err()),
        ACCESS_DENIED
    );
    let mail = c.app(MAIL).await;
    assert_eq!(dict_bool(&mail, "connected"), Some(false));
    assert!(!mail.contains_key("running") && !mail.contains_key("pending"));
}

#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_caller_may_set_its_own_app_id_and_stays_sandboxed() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("search", "none")]);
    env.start().await;
    let _mail = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    env.see_new_connections_as_flatpak(ASSISTANT);
    let c = Client::new().await;
    c.set_name(ASSISTANT).await.unwrap();
    assert_eq!(
        err_name(&c.set_name(ASSISTANT).await.unwrap_err()),
        ACCESS_DENIED
    );
    assert_eq!(
        err_name(&c.list_actions(MAIL).await.unwrap_err()),
        ACCESS_DENIED
    );
    let mail = c.app(MAIL).await;
    assert!(!mail.contains_key("running"));
}

#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_and_unsandboxed_callers_with_one_app_id_are_different_clients() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.see_own_process_as_host_unit("org.example.Unlisted");
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("search", "none")]);
    env.start().await;
    let mut unsandboxed = Client::named(ASSISTANT).await;
    env.see_new_connections_as_flatpak(ASSISTANT);
    let sandboxed = Client::new().await;
    assert_eq!(
        err_name(&sandboxed.list_actions(MAIL).await.unwrap_err()),
        ACCESS_DENIED
    );
    env.prompter.hold();
    sandboxed.request_connection("c", MAIL, None).await.unwrap();
    wait_for("the not-running window", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    unsandboxed
        .request_connection("c", MAIL, None)
        .await
        .unwrap();
    assert_eq!(unsandboxed.finished("c").await.0, 0);
    env.prompter.release();
}
