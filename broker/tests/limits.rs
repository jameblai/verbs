mod common;

use common::*;
use std::collections::HashMap;
use verbs_broker::prompt::Answer;
use zbus::zvariant::Value;

const MIB: usize = 1024 * 1024;

#[tokio::test(flavor = "multi_thread")]
async fn arguments_may_be_1_mib_and_no_more() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let at_limit = padded_to(MIB, r#"{"s":""#, r#""}"#);
    c.invoke("at", MAIL, "search", &at_limit).await.unwrap();
    assert_eq!(c.finished("at").await.0, 0);
    assert_eq!(p.calls()[0].arguments, at_limit);
    let over = padded_to(MIB + 1, r#"{"s":""#, r#""}"#);
    assert_eq!(
        err_name(&c.invoke("over", MAIL, "search", &over).await.unwrap_err()),
        INVALID_ARGS
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn reason_may_be_256_characters_and_no_more() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let reason = |n: usize| HashMap::from([("reason", Value::from("é".repeat(n)))]);
    c.invoke_opts("at", MAIL, "search", "{}", reason(256))
        .await
        .unwrap();
    assert_eq!(c.finished("at").await.0, 0);
    c.request_connection_opts("at-connect", MAIL, reason(256))
        .await
        .unwrap();
    assert_eq!(c.finished("at-connect").await.0, 0);
    let over = [
        c.invoke_opts("over", MAIL, "search", "{}", reason(257))
            .await,
        c.request_connection_opts("over-connect", MAIL, reason(257))
            .await,
    ];
    for r in over {
        assert_eq!(err_name(&r.unwrap_err()), INVALID_ARGS);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn eight_calls_may_wait_for_a_prompt_per_client() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let other_client = connected_client(&env, "org.example.Other").await;
    env.prompter.hold();
    for n in 0..4 {
        c.invoke(&format!("w{n}"), MAIL, "send", "{}")
            .await
            .unwrap();
        same_client
            .invoke(&format!("w{n}"), MAIL, "send", "{}")
            .await
            .unwrap();
    }
    assert_eq!(
        err_name(&c.invoke("ninth", MAIL, "send", "{}").await.unwrap_err()),
        LIMITS_EXCEEDED
    );
    c.invoke("not-always", MAIL, "search", "{}").await.unwrap();
    other_client
        .invoke("other", MAIL, "send", "{}")
        .await
        .unwrap();

    env.prompter.release();
    for n in 0..4 {
        assert_eq!(c.finished(&format!("w{n}")).await.0, 0);
        assert_eq!(same_client.finished(&format!("w{n}")).await.0, 0);
    }
    c.invoke("after", MAIL, "send", "{}").await.unwrap();
    assert_eq!(c.finished("after").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn sixty_four_requests_may_be_open_per_client() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    let same_client = Client::named(ASSISTANT).await;
    let mut other_client = connected_client(&env, "org.example.Other").await;
    for n in 0..32 {
        c.invoke(&format!("r{n}"), MAIL, "slow", "{}")
            .await
            .unwrap();
        same_client
            .invoke(&format!("r{n}"), MAIL, "slow", "{}")
            .await
            .unwrap();
    }
    assert_eq!(
        err_name(&c.invoke("over", MAIL, "search", "{}").await.unwrap_err()),
        LIMITS_EXCEEDED
    );
    other_client
        .invoke("other", MAIL, "search", "{}")
        .await
        .unwrap();
    assert_eq!(other_client.finished("other").await.0, 0);
    wait_for("calls forwarded", || async { p.calls().len() == 65 }).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn connection_request_counts_toward_the_open_request_limit() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    for n in 0..64 {
        c.invoke(&format!("r{n}"), MAIL, "slow", "{}")
            .await
            .unwrap();
    }
    assert_eq!(
        err_name(&c.request_connection("over", MAIL, None).await.unwrap_err()),
        LIMITS_EXCEEDED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn one_connection_request_may_be_open_per_client() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let other_client = Client::named("org.example.Other").await;
    env.prompter.hold();
    c.request_connection("first", MAIL, None).await.unwrap();
    assert_eq!(
        err_name(
            &same_client
                .request_connection("second", MAIL, None)
                .await
                .unwrap_err()
        ),
        LIMITS_EXCEEDED
    );
    other_client
        .request_connection("other", MAIL, None)
        .await
        .unwrap();
    c.cancel("first").await.unwrap();
    c.finished("first").await;
    same_client
        .request_connection("second", MAIL, None)
        .await
        .unwrap();
    env.prompter.release();
    assert_eq!(same_client.finished("second").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn result_may_be_1_mib_and_no_more() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let at_limit = padded_to(MIB, r#"{"content":[],"pad":""#, r#""}"#);
    *p.state.result.lock().unwrap() = at_limit.clone();
    c.invoke("at", MAIL, "search", "{}").await.unwrap();
    let (status, res) = c.finished("at").await;
    assert_eq!((status, dict_str(&res, "result")), (0, Some(at_limit)));
    *p.state.result.lock().unwrap() = padded_to(MIB + 1, r#"{"content":[],"pad":""#, r#""}"#);
    c.invoke("over", MAIL, "search", "{}").await.unwrap();
    let (status, res) = c.finished("over").await;
    assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
}

#[tokio::test(flavor = "multi_thread")]
async fn action_list_may_be_4_mib_and_counts_as_empty_beyond() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("a", "none")]);
    env.start().await;
    let list = |len| {
        padded_to(
            len,
            r#"[{"name":"a","inputSchema":{"type":"object"},"confirmation":"none","pad":""#,
            r#""}]"#,
        )
    };
    let p = start_provider(MAIL, &list(4 * MIB)).await;
    wait_until_running(MAIL, true).await;
    let c = Client::named(ASSISTANT).await;
    assert_eq!(action_names(&c.list_actions(MAIL).await.unwrap()), ["a"]);
    p.set_actions(&list(4 * MIB + 1)).await;
    wait_for("list treated as empty", || async {
        c.list_actions(MAIL).await.unwrap() == "[]"
    })
    .await;
}
