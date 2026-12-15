#![allow(clippy::await_holding_lock)]

mod common;

use common::*;
use std::collections::HashMap;
use std::time::Duration;
use verbs_broker::prompt::Answer;
use zbus::zvariant::Value;

const MAIL: &str = "org.example.Mail";

async fn mail_env(answer: Answer) -> (Env, Provider) {
    let mut env = Env::new(answer);
    env.add_desktop_file(MAIL, "Mail", true);
    env.start().await;
    let p = start_provider(MAIL, MAIL_ACTIONS).await;
    let probe = Client::named("org.example.Probe").await;
    wait_for("provider running", || async { dict_bool(&probe.app(MAIL).await, "running") == Some(true) }).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    (env, p)
}

#[tokio::test(flavor = "multi_thread")]
async fn identity_and_set_name() {
    let _bus = bus_name_lock();
    let mut env = Env::new(Answer::Allow);
    env.add_installed_flatpak("org.example.Flat");
    env.start().await;

    let c = Client::new().await;
    assert_eq!(err_name(&c.list_apps().await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");
    assert_eq!(err_name(&c.cancel("x").await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");
    assert_eq!(err_name(&c.set_name("org.example.A").await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");

    let c = Client::new().await;
    let v = c
        .conn
        .call_method(Some(BROKER), PATH, Some("org.freedesktop.DBus.Properties"), "Get", &(IFACE, "version"))
        .await
        .unwrap();
    let v: zbus::zvariant::OwnedValue = v.body().deserialize().unwrap();
    assert_eq!(u32::try_from(v).unwrap(), 1);
    c.conn.call_method(Some(BROKER), PATH, Some("org.freedesktop.DBus.Peer"), "Ping", &()).await.unwrap();
    assert_eq!(err_name(&c.set_name("not a name").await.unwrap_err()), "org.freedesktop.DBus.Error.InvalidArgs");
    assert_eq!(err_name(&c.set_name("org.example.Flat").await.unwrap_err()), "org.freedesktop.DBus.Error.InvalidArgs");
    c.set_name("org.example.A").await.unwrap();
    assert_eq!(err_name(&c.set_name("org.example.B").await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");
    assert!(c.list_apps().await.unwrap().is_empty());

    let c = Client::new().await;
    c.call("NotifyActionsChanged", &()).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn connect_list_and_invoke() {
    let _bus = bus_name_lock();
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = Client::named("org.example.Assistant").await;

    let apps = c.list_apps().await.unwrap();
    assert_eq!(apps.len(), 1);
    let d = &apps[0].1;
    assert_eq!(dict_str(d, "name").as_deref(), Some("Mail"));
    assert_eq!(dict_str(d, "icon").as_deref(), Some("icon-org.example.Mail"));
    assert_eq!(dict_bool(d, "connected"), Some(false));
    assert_eq!(dict_bool(d, "running"), Some(true));

    assert_eq!(err_name(&c.list_actions(MAIL).await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");
    assert_eq!(
        err_name(&c.invoke("r0", MAIL, "search", "{}").await.unwrap_err()),
        "org.freedesktop.DBus.Error.AccessDenied"
    );

    c.request_connection("c1", MAIL, Some("To help.")).await.unwrap();
    let (status, res) = c.finished("c1").await;
    assert_eq!(status, 0);
    assert_eq!(dict_str(&res, "app_id").as_deref(), Some(MAIL));
    let m = c.next_signal("ConnectionChanged").await;
    let (app, connected): (String, bool) = m.body().deserialize().unwrap();
    assert_eq!((app.as_str(), connected), (MAIL, true));
    {
        let seen = env.prompter.seen.lock().unwrap();
        let cp = &seen.connections[0];
        assert_eq!(cp.client_name, "org.example.Assistant");
        assert_eq!(cp.provider_name, "Mail");
        assert_eq!(cp.reason.as_deref(), Some("To help."));
        assert_eq!(cp.actions.len(), 5);
    }

    let list = c.list_actions(MAIL).await.unwrap();
    let v: serde_json::Value = serde_json::from_str(&list).unwrap();
    let names: Vec<&str> = v.as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["search", "archive", "send", "slow", "fail"]);
    assert!(list.contains(r#"{"name":"search","title":"Search messages","inputSchema":{"type":"object"},"confirmation":"none"}"#));

    c.request_connection("c2", MAIL, None).await.unwrap();
    assert_eq!(c.finished("c2").await.0, 0);
    assert_eq!(env.prompter.seen.lock().unwrap().connections.len(), 1);

    let args = r#"{"id":123456789012345678901234567890, "x":1e400}"#;
    let mut o = HashMap::new();
    o.insert("activation_token", Value::from("tok"));
    c.invoke_opts("r1", MAIL, "search", args, o).await.unwrap();
    let (status, res) = c.finished("r1").await;
    assert_eq!(status, 0);
    assert_eq!(dict_str(&res, "result").as_deref(), Some(r#"{"content":[{"type":"text","text":"ok"}]}"#));
    {
        let calls = p.state.calls.lock().unwrap();
        let (_, action, a, ctx) = &calls[0];
        assert_eq!((action.as_str(), a.as_str()), ("search", args));
        assert_eq!(dict_str(ctx, "caller_app_id").as_deref(), Some("org.example.Assistant"));
        assert_eq!(dict_str(ctx, "activation_token").as_deref(), Some("tok"));
    }

    for a in ["nope", "bad"] {
        assert_eq!(
            err_name(&c.invoke("r2", MAIL, a, "{}").await.unwrap_err()),
            "org.freedesktop.DBus.Error.AccessDenied"
        );
    }
    for bad in ["[1]", r#"{"a":1,"a":2}"#, r#"{"s":"\ud800"}"#] {
        assert_eq!(
            err_name(&c.invoke("r3", MAIL, "search", bad).await.unwrap_err()),
            "org.freedesktop.DBus.Error.InvalidArgs"
        );
    }
    let big = format!(r#"{{"s":"{}"}}"#, "x".repeat(1024 * 1024));
    assert_eq!(
        err_name(&c.invoke("r3", MAIL, "search", &big).await.unwrap_err()),
        "org.freedesktop.DBus.Error.InvalidArgs"
    );
    let mut o = HashMap::new();
    let long = "r".repeat(257);
    o.insert("reason", Value::from(long.as_str()));
    assert_eq!(
        err_name(&c.invoke_opts("r3", MAIL, "search", "{}", o).await.unwrap_err()),
        "org.freedesktop.DBus.Error.InvalidArgs"
    );

    c.invoke("r4", MAIL, "send", r#"{"to":"a@example.org","n":1.50,"extra":"\u001b[2J"}"#).await.unwrap();
    assert_eq!(c.finished("r4").await.0, 0);
    {
        let seen = env.prompter.seen.lock().unwrap();
        let cp = &seen.calls[0];
        assert_eq!(cp.action_name, "Send email");
        assert_eq!(cp.description.as_deref(), Some("Sends it."));
        let args: Vec<(&str, &str, bool)> = cp.arguments.iter().map(|a| (a.name.as_str(), a.value.as_str(), a.declared)).collect();
        assert_eq!(args, [("to", "\"a@example.org\"", true), ("n", "1.50", true), ("extra", "\"\\u{1b}[2J\"", false)]);
    }

    c.invoke("r5", MAIL, "fail", "{}").await.unwrap();
    let (status, res) = c.finished("r5").await;
    assert_eq!((status, dict_str(&res, "reason").as_deref()), (2, Some("failed")));
    *p.state.result.lock().unwrap() = "[]".into();
    c.invoke("r6", MAIL, "search", "{}").await.unwrap();
    let (status, res) = c.finished("r6").await;
    assert_eq!((status, dict_str(&res, "reason").as_deref()), (2, Some("failed")));

    c.call("Disconnect", &(MAIL,)).await.unwrap();
    let m = c.next_signal("ConnectionChanged").await;
    let (_, connected): (String, bool) = m.body().deserialize().unwrap();
    assert!(!connected);
    assert_eq!(err_name(&c.list_actions(MAIL).await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");
}

#[tokio::test(flavor = "multi_thread")]
async fn request_ids_cancel_and_lifecycle() {
    let _bus = bus_name_lock();
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = Client::named("org.example.Assistant").await;
    c.request_connection("c", MAIL, None).await.unwrap();
    assert_eq!(c.finished("c").await.0, 0);

    c.invoke("same", MAIL, "slow", "{}").await.unwrap();
    assert_eq!(
        err_name(&c.invoke("same", MAIL, "search", "{}").await.unwrap_err()),
        "org.freedesktop.DBus.Error.InvalidArgs"
    );
    let mut c2 = Client::named("org.example.Assistant").await;
    c2.invoke("same", MAIL, "search", "{}").await.unwrap();
    assert_eq!(c2.finished("same").await.0, 0);

    wait_for("slow call forwarded", || async { p.state.calls.lock().unwrap().iter().any(|c| c.1 == "slow") }).await;
    c.cancel("same").await.unwrap();
    let (status, res) = c.finished("same").await;
    assert_eq!((status, dict_str(&res, "reason").as_deref()), (2, Some("cancelled")));
    c.cancel("unknown").await.unwrap();
    p.state.release.notify_one();
    assert!(!c.got_signal("Finished", Duration::from_millis(300)).await);

    env.prompter.set_never_answer(true);
    let before = p.state.calls.lock().unwrap().len();
    c.invoke("p1", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async { !env.prompter.seen.lock().unwrap().calls.is_empty() }).await;
    c.cancel("p1").await.unwrap();
    assert_eq!(dict_str(&c.finished("p1").await.1, "reason").as_deref(), Some("cancelled"));

    for n in 0..4 {
        c.invoke(&format!("w{n}"), MAIL, "send", "{}").await.unwrap();
        c2.invoke(&format!("w{n}"), MAIL, "send", "{}").await.unwrap();
    }
    assert_eq!(
        err_name(&c.invoke("w9", MAIL, "send", "{}").await.unwrap_err()),
        "org.freedesktop.DBus.Error.LimitsExceeded"
    );
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(env.prompter.seen.lock().unwrap().calls.len(), 2);
    c.invoke("s", MAIL, "search", "{}").await.unwrap();
    assert_eq!(c.finished("s").await.0, 0);

    p.conn.release_name(MAIL).await.unwrap();
    for n in 0..4 {
        let (status, res) = c.finished(&format!("w{n}")).await;
        assert_eq!((status, dict_str(&res, "reason").as_deref()), (2, Some("failed")));
    }
    assert_eq!(p.state.calls.lock().unwrap().len(), before + 1, "only the search call reached the provider");

    wait_for("provider gone", || async { dict_bool(&c.app(MAIL).await, "running") == Some(false) }).await;
    assert_eq!(c.list_actions(MAIL).await.unwrap(), "[]");
    c.invoke("nr", MAIL, "search", "{}").await.unwrap();
    assert_eq!(dict_str(&c.finished("nr").await.1, "reason").as_deref(), Some("not_running"));
    c.request_connection("c3", MAIL, None).await.unwrap();
    assert_eq!(c.finished("c3").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn denials_and_connection_requests() {
    let _bus = bus_name_lock();
    let (env, p) = mail_env(Answer::Deny).await;
    let mut c = Client::named("org.example.Assistant").await;
    c.request_connection("c1", MAIL, None).await.unwrap();
    assert_eq!(c.finished("c1").await.0, 1);
    assert_eq!(err_name(&c.list_actions(MAIL).await.unwrap_err()), "org.freedesktop.DBus.Error.AccessDenied");

    for n in 0..20 {
        let id = format!("c2-{n}");
        let reply = c.call("RequestConnection", &(id.as_str(), "org.example.Nope", HashMap::<&str, Value>::new())).await.unwrap();
        let m = c
            .next_matching("Finished", |m| m.body().deserialize::<(String, u32, Dict)>().is_ok_and(|b| b.0 == id))
            .await;
        assert!(m.primary_header().serial_num() > reply.primary_header().serial_num(), "Finished before reply");
        let (_, status, res): (String, u32, Dict) = m.body().deserialize().unwrap();
        assert_eq!((status, dict_str(&res, "reason").as_deref()), (2, Some("failed")));
    }

    c.request_connection("c3", "", None).await.unwrap();
    assert_eq!(c.finished("c3").await.0, 1);
    env.prompter.set(Answer::Unavailable);
    c.request_connection("c4", MAIL, None).await.unwrap();
    assert_eq!(dict_str(&c.finished("c4").await.1, "reason").as_deref(), Some("prompt_unavailable"));
    env.prompter.set(Answer::Allow);
    c.request_connection("c5", "", None).await.unwrap();
    let (status, res) = c.finished("c5").await;
    assert_eq!((status, dict_str(&res, "app_id").as_deref()), (0, Some(MAIL)));

    env.prompter.set_never_answer(true);
    let mut other = Client::named("org.example.Other").await;
    other.request_connection("o1", MAIL, None).await.unwrap();
    assert_eq!(
        err_name(&other.request_connection("o2", MAIL, None).await.unwrap_err()),
        "org.freedesktop.DBus.Error.LimitsExceeded"
    );
    other.cancel("o1").await.unwrap();
    assert_eq!(dict_str(&other.finished("o1").await.1, "reason").as_deref(), Some("cancelled"));
    env.prompter.set_never_answer(false);

    env.prompter.set(Answer::Deny);
    c.invoke("i1", MAIL, "send", "{}").await.unwrap();
    assert_eq!(c.finished("i1").await.0, 1);
    env.prompter.set(Answer::Unavailable);
    c.invoke("i2", MAIL, "send", "{}").await.unwrap();
    assert_eq!(dict_str(&c.finished("i2").await.1, "reason").as_deref(), Some("prompt_unavailable"));
    assert!(p.state.calls.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn action_changes_and_stored_approvals() {
    let _bus = bus_name_lock();
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(
        "org.example.Assistant",
        MAIL,
        &[("search", "none"), ("send", "always"), ("gone", "none")],
    );
    env.start().await;
    let mut c = Client::named("org.example.Assistant").await;
    assert_eq!(dict_bool(&c.app(MAIL).await, "connected"), Some(true));
    assert_eq!(dict_bool(&c.app(MAIL).await, "running"), Some(false));
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(false));

    let p = start_provider(
        MAIL,
        r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"always"},
            {"name":"send","inputSchema":{"type":"object"},"confirmation":"none"},
            {"name":"new","inputSchema":{"type":"object"},"confirmation":"none"}]"#,
    )
    .await;
    c.next_signal("ActionsChanged").await;
    let names = |s: String| -> Vec<String> {
        let v: serde_json::Value = serde_json::from_str(&s).unwrap();
        v.as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(names(c.list_actions(MAIL).await.unwrap()), ["search"]);
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(true));
    assert_eq!(
        err_name(&c.invoke("x", MAIL, "send", "{}").await.unwrap_err()),
        "org.freedesktop.DBus.Error.AccessDenied"
    );

    *p.state.actions.lock().unwrap() = r#"[{"name":"search","inputSchema":{"type":"object"},"confirmation":"always"},
        {"name":"gone","inputSchema":{"type":"object"},"confirmation":"none"},
        {"name":"send","inputSchema":{"type":"object"},"confirmation":"none"}]"#
        .into();
    p.notify_changed().await;
    c.next_signal("ActionsChanged").await;
    assert_eq!(names(c.list_actions(MAIL).await.unwrap()), ["search", "gone"]);

    c.request_connection("c", MAIL, None).await.unwrap();
    assert_eq!(c.finished("c").await.0, 0);
    assert_eq!(names(c.list_actions(MAIL).await.unwrap()), ["search", "gone", "send"]);
    assert_eq!(dict_bool(&c.app(MAIL).await, "pending"), Some(false));
    let stored = std::fs::read_to_string(env.state_dir().join("connections.json")).unwrap();
    assert!(stored.contains("\"send\": \"none\"") && stored.contains("\"search\": \"none\""), "{stored}");
    let shown: Vec<String> =
        env.prompter.seen.lock().unwrap().connections.last().unwrap().actions.iter().map(|(_, n)| n.clone()).collect();
    assert_eq!(shown, ["send"], "a re-approval prompt shows only the actions waiting for approval");

    *p.state.actions.lock().unwrap() = "[]".into();
    let stranger = Client::new().await;
    stranger.call("NotifyActionsChanged", &()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(names(c.list_actions(MAIL).await.unwrap()).len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn providers_and_desktop_files() {
    let _bus = bus_name_lock();
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file("org.example.NotProvider", "Plain", false);
    env.add_installed_flatpak("org.example.Flat");
    env.add_desktop_file("org.example.Flat", "Flat", true);
    env.start().await;
    let c = Client::named("org.example.Assistant").await;
    let ids: Vec<String> = c.list_apps().await.unwrap().into_iter().map(|(id, _)| id).collect();
    assert_eq!(ids, ["org.example.Flat"]);

    let _flat = start_provider("org.example.Flat", "[]").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(dict_bool(&c.app("org.example.Flat").await, "running"), Some(false));

    let _p = start_provider("org.example.Late", "[]").await;
    env.add_desktop_file("org.example.Late", "Late", true);
    wait_for("new provider", || async {
        c.list_apps()
            .await
            .unwrap()
            .iter()
            .any(|(id, d)| id == "org.example.Late" && dict_bool(d, "running") == Some(true))
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn call_prompt_closes_when_the_action_changes() {
    let _bus = bus_name_lock();
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start("org.example.Assistant", MAIL, &[("send", "always")]);
    env.start().await;
    let mut c = Client::named("org.example.Assistant").await;
    let p = start_provider(MAIL, r#"[{"name":"send","inputSchema":{"type":"object"},"confirmation":"always"}]"#).await;
    c.next_signal("ActionsChanged").await;

    env.prompter.set_never_answer(true);
    c.invoke("a", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async { !env.prompter.seen.lock().unwrap().calls.is_empty() }).await;
    *p.state.actions.lock().unwrap() =
        r#"[{"name":"send","description":"Send to everyone","inputSchema":{"type":"object"},"confirmation":"always"}]"#.into();
    p.notify_changed().await;

    let (status, res) = c.finished("a").await;
    assert_eq!((status, dict_str(&res, "reason").as_deref()), (2, Some("failed")));
    assert!(p.state.calls.lock().unwrap().is_empty());
}
