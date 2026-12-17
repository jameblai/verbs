mod common;

use common::*;
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use verbs_broker::prompt::Answer;
use zbus::zvariant::Value;

#[tokio::test(flavor = "multi_thread")]
async fn invoke_forwards_the_arguments_unchanged_with_the_callers_context() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let args = r#"{"id":123456789012345678901234567890, "x":1e400,"s":"é"}"#;
    let options = HashMap::from([("activation_token", Value::from("tok"))]);
    c.invoke_opts("i", MAIL, "search", args, options)
        .await
        .unwrap();
    let (status, res) = c.finished("i").await;
    assert_eq!(
        (status, dict_str(&res, "result").as_deref()),
        (0, Some(OK_RESULT))
    );
    let call = &p.calls()[0];
    assert_eq!(
        (call.action.as_str(), call.arguments.as_str()),
        ("search", args)
    );
    assert_eq!(
        dict_str(&call.context, "caller_app_id").as_deref(),
        Some(ASSISTANT)
    );
    assert_eq!(
        dict_str(&call.context, "activation_token").as_deref(),
        Some("tok")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn context_has_no_activation_token_unless_the_client_gave_one() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "search", "{}").await.unwrap();
    c.finished("i").await;
    assert!(!p.calls()[0].context.contains_key("activation_token"));
}

#[tokio::test(flavor = "multi_thread")]
async fn each_forwarded_call_gets_a_new_call_id() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    for _ in 0..2 {
        c.invoke("same-request-id", MAIL, "search", "{}")
            .await
            .unwrap();
        c.finished("same-request-id").await;
    }
    let ids: Vec<String> = p.calls().into_iter().map(|c| c.call_id).collect();
    assert_ne!(ids[0], ids[1]);
}

#[tokio::test(flavor = "multi_thread")]
async fn invoke_needs_a_connection() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Allow).await;
    let c = Client::named(ASSISTANT).await;
    assert_eq!(
        err_name(&c.invoke("i", MAIL, "search", "{}").await.unwrap_err()),
        ACCESS_DENIED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn invoke_of_an_unknown_or_dropped_action_is_denied_like_an_unapproved_one() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    for action in ["nope", "bad", ""] {
        assert_eq!(
            err_name(&c.invoke("i", MAIL, action, "{}").await.unwrap_err()),
            ACCESS_DENIED,
            "{action}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn invoke_checks_arguments_against_the_conformance_cases() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../interfaces/conformance/arguments.json");
    let doc: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    for (n, case) in doc["cases"].as_array().unwrap().iter().enumerate() {
        let args = case["arguments"].as_str().unwrap();
        let id = format!("case-{n}");
        match c.invoke(&id, MAIL, "search", args).await {
            Ok(()) if case["ok"] == true => {
                assert_eq!(c.finished(&id).await.0, 0, "{}", case["name"]);
                assert_eq!(
                    p.calls().last().unwrap().arguments,
                    args,
                    "{}",
                    case["name"]
                );
            }
            Err(e) if case["ok"] == false => {
                assert_eq!(err_name(&e), INVALID_ARGS, "{}", case["name"])
            }
            other => panic!("{}: {other:?}", case["name"]),
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn arguments_are_not_checked_against_the_input_schema() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "send", r#"{"n":"not a number"}"#)
        .await
        .unwrap();
    assert_eq!(c.finished("i").await.0, 0);
    assert_eq!(p.calls()[0].arguments, r#"{"n":"not a number"}"#);
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_error_ends_the_call_with_failed() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "fail", "{}").await.unwrap();
    let (status, res) = c.finished("i").await;
    assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
}

#[tokio::test(flavor = "multi_thread")]
async fn result_that_is_not_a_json_object_ends_the_call_with_failed() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    for (n, bad) in ["[]", "", "not json", r#"{"content":[]} x"#, "null"]
        .into_iter()
        .enumerate()
    {
        *p.state.result.lock().unwrap() = bad.into();
        let id = format!("i{n}");
        c.invoke(&id, MAIL, "search", "{}").await.unwrap();
        let (status, res) = c.finished(&id).await;
        assert_eq!(
            (status, reason(&res).as_deref()),
            (2, Some("failed")),
            "{bad:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn result_with_is_error_is_passed_on_unchanged() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let result =
        r#"{ "content": [{"type":"text","text":"no such message"}], "isError": true, "n": 1.0 }"#;
    *p.state.result.lock().unwrap() = result.into();
    c.invoke("i", MAIL, "search", "{}").await.unwrap();
    let (status, res) = c.finished("i").await;
    assert_eq!(
        (status, dict_str(&res, "result").as_deref()),
        (0, Some(result))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn none_and_prompt_actions_run_without_a_broker_prompt() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Deny).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    for action in ["search", "archive"] {
        c.invoke(action, MAIL, action, "{}").await.unwrap();
        assert_eq!(c.finished(action).await.0, 0);
    }
    assert!(env.prompter.call_prompts().is_empty());
    assert_eq!(p.calls().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn always_action_asks_before_every_call() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    for id in ["first", "second"] {
        c.invoke(id, MAIL, "send", "{}").await.unwrap();
        assert_eq!(c.finished(id).await.0, 0);
    }
    assert_eq!(env.prompter.call_prompts().len(), 2);
    assert_eq!(p.calls().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn call_prompt_shows_the_action_the_arguments_as_written_and_the_reason() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let options = HashMap::from([
        ("reason", Value::from("Because.")),
        ("activation_token", Value::from("tok")),
    ]);
    c.invoke_opts(
        "i",
        MAIL,
        "send",
        r#"{"to":"a@example.org","n":1.50,"extra":"\u001b[2J\u200b"}"#,
        options,
    )
    .await
    .unwrap();
    assert_eq!(c.finished("i").await.0, 0);
    let p = env.prompter.call_prompts().pop().unwrap();
    assert_eq!(
        (p.client_name.as_str(), p.provider_name.as_str()),
        (ASSISTANT, "Mail")
    );
    assert_eq!(
        (p.action_name.as_str(), p.description.as_deref()),
        ("Send email", Some("Sends it."))
    );
    let args: Vec<(&str, &str, bool)> = p
        .arguments
        .iter()
        .map(|a| (a.name.as_str(), a.value.as_str(), a.declared))
        .collect();
    assert_eq!(
        args,
        [
            ("to", "\"a@example.org\"", true),
            ("n", "1.50", true),
            ("extra", "\"\\u{1b}[2J\\u{200b}\"", false)
        ]
    );
    assert_eq!(p.reason.as_deref(), Some("Because."));
}

#[tokio::test(flavor = "multi_thread")]
async fn denied_call_never_reaches_the_provider() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Deny).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "send", "{}").await.unwrap();
    assert_eq!(c.finished("i").await.0, 1);
    assert!(p.calls().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn unavailable_call_prompt_ends_with_prompt_unavailable() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Unavailable).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "send", "{}").await.unwrap();
    assert_eq!(
        reason(&c.finished("i").await.1).as_deref(),
        Some("prompt_unavailable")
    );
    assert!(p.calls().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn call_prompts_are_shown_one_at_a_time_per_client() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let mut other_client = connected_client(&env, "org.example.Other").await;
    env.prompter.hold();
    c.invoke("a", MAIL, "send", "{}").await.unwrap();
    same_client.invoke("b", MAIL, "send", "{}").await.unwrap();
    other_client.invoke("c", MAIL, "send", "{}").await.unwrap();
    wait_for("two prompts", || async { env.prompter.open_prompts() == 2 }).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(env.prompter.open_prompts(), 2);
    env.prompter.release();
    assert_eq!(c.finished("a").await.0, 0);
    assert_eq!(same_client.finished("b").await.0, 0);
    assert_eq!(other_client.finished("c").await.0, 0);
    assert_eq!(env.prompter.call_prompts().len(), 3);
    assert_eq!(p.calls().len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn call_prompt_closes_when_the_action_definition_changes() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    env.prompter.hold();
    c.invoke("i", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    p.set_actions(&MAIL_ACTIONS.replace("Sends it.", "Sends it to everyone."))
        .await;
    let (status, res) = c.finished("i").await;
    assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
    assert_eq!(env.prompter.open_prompts(), 0);
    assert!(p.calls().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn call_prompt_stays_open_when_other_actions_change() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    env.prompter.hold();
    c.invoke("i", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    p.set_actions(&MAIL_ACTIONS.replace("Search messages", "Find messages"))
        .await;
    c.next_signal("ActionsChanged").await;
    assert_eq!(env.prompter.open_prompts(), 1);
    env.prompter.release();
    assert_eq!(c.finished("i").await.0, 0);
    assert_eq!(p.calls()[0].action, "send");
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_leaving_closes_shown_and_queued_call_prompts() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    env.prompter.hold();
    for id in ["shown", "queued"] {
        c.invoke(id, MAIL, "send", "{}").await.unwrap();
    }
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    p.conn.release_name(MAIL).await.unwrap();
    for id in ["shown", "queued"] {
        let (status, res) = c.finished(id).await;
        assert_eq!((status, reason(&res).as_deref()), (2, Some("failed")));
    }
    assert_eq!(env.prompter.open_prompts(), 0);
    assert_eq!(env.prompter.call_prompts().len(), 1);
    assert!(p.calls().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn approved_call_fails_if_the_client_disconnected_from_the_provider_meanwhile() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    env.prompter.hold();
    c.invoke("i", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    c.disconnect(MAIL).await.unwrap();
    env.prompter.release();
    assert_eq!(reason(&c.finished("i").await.1).as_deref(), Some("failed"));
    assert!(p.calls().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn calls_to_a_connected_provider_that_is_not_running_end_with_not_running() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("send", "always")]);
    env.start().await;
    let mut c = Client::named(ASSISTANT).await;
    c.invoke("i", MAIL, "send", "{}").await.unwrap();
    assert_eq!(
        reason(&c.finished("i").await.1).as_deref(),
        Some("not_running")
    );
    assert!(env.prompter.call_prompts().is_empty());
    assert_eq!(
        err_name(
            &c.invoke("j", MAIL, "never-approved", "{}")
                .await
                .unwrap_err()
        ),
        ACCESS_DENIED
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn prompts_wait_out_a_cooldown_after_a_denial() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Deny);
    env.deny_cooldown = Duration::from_millis(500);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("send", "always")]);
    env.start().await;
    let _p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    let mut c = Client::named(ASSISTANT).await;
    for id in ["first", "second"] {
        c.invoke(id, MAIL, "send", "{}").await.unwrap();
        assert_eq!(c.finished(id).await.0, 1);
    }
    let seen = env.prompter.seen.lock().unwrap();
    assert!(seen.calls[1].0 - seen.calls[0].0 >= Duration::from_millis(500));
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_or_leaving_a_shown_prompt_starts_the_cooldown_like_a_denial() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.deny_cooldown = Duration::from_millis(500);
    env.add_desktop_file(MAIL, "Mail", true);
    env.seed_connection_before_start(ASSISTANT, MAIL, &[("send", "always")]);
    env.start().await;
    let _p = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    let mut c = Client::named(ASSISTANT).await;
    env.prompter.hold();
    c.invoke("shown", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    let cancelled_at = Instant::now();
    c.cancel("shown").await.unwrap();
    c.finished("shown").await;
    env.prompter.release();
    c.invoke("next", MAIL, "send", "{}").await.unwrap();
    assert_eq!(c.finished("next").await.0, 0);

    env.prompter.hold();
    let leaving = Client::named(ASSISTANT).await;
    leaving.invoke("shown", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    let left_at = Instant::now();
    leaving.leave_bus().await;
    wait_for("prompt closed", || async {
        env.prompter.open_prompts() == 0
    })
    .await;
    env.prompter.release();
    c.invoke("after-leaving", MAIL, "send", "{}").await.unwrap();
    assert_eq!(c.finished("after-leaving").await.0, 0);

    let seen = env.prompter.seen.lock().unwrap();
    assert!(seen.calls[1].0 - cancelled_at >= Duration::from_millis(500));
    assert!(seen.calls[3].0 - left_at >= Duration::from_millis(500));
}

#[tokio::test(flavor = "multi_thread")]
async fn denying_a_call_prompt_denies_the_clients_queued_calls_too() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Deny).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    env.prompter.hold();
    c.invoke("shown", MAIL, "send", "{}").await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    c.invoke("queued", MAIL, "send", "{}").await.unwrap();
    same_client
        .invoke("queued", MAIL, "send", "{}")
        .await
        .unwrap();
    env.prompter.release();
    for id in ["shown", "queued"] {
        assert_eq!(c.finished(id).await.0, 1);
    }
    assert_eq!(same_client.finished("queued").await.0, 1);
    assert_eq!(env.prompter.call_prompts().len(), 1);

    env.prompter.set(Answer::Allow);
    c.invoke("later", MAIL, "send", "{}").await.unwrap();
    assert_eq!(c.finished("later").await.0, 0);
    assert_eq!(env.prompter.call_prompts().len(), 2);
    assert_eq!(p.calls().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "holds a call for longer than the usual 25-second D-Bus timeout"]
async fn forwarded_calls_wait_without_a_timeout() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("i", MAIL, "slow", "{}").await.unwrap();
    tokio::time::sleep(Duration::from_secs(30)).await;
    p.state.release.notify_one();
    assert_eq!(c.finished("i").await.0, 0);
}
