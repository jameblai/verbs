mod common;

use common::*;
use futures_util::StreamExt;
use std::collections::HashMap;
use std::time::Duration;
use verbs_broker::prompt::Answer;
use zbus::zvariant::Value;
use zbus::{Message, MessageStream};

const QUIET: Duration = Duration::from_millis(300);

#[tokio::test(flavor = "multi_thread")]
async fn request_id_of_an_open_request_is_rejected_for_both_kinds_of_request() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    c.invoke("same", MAIL, "slow", "{}").await.unwrap();
    assert_eq!(
        err_name(&c.invoke("same", MAIL, "search", "{}").await.unwrap_err()),
        INVALID_ARGS
    );
    assert_eq!(
        err_name(&c.request_connection("same", MAIL, None).await.unwrap_err()),
        INVALID_ARGS
    );
    assert_eq!(p.calls().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn request_id_can_be_reused_once_its_request_finished() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    for _ in 0..2 {
        c.invoke("r", MAIL, "search", "{}").await.unwrap();
        assert_eq!(c.finished("r").await.0, 0);
    }
    c.invoke("cancelled", MAIL, "slow", "{}").await.unwrap();
    c.cancel("cancelled").await.unwrap();
    c.finished("cancelled").await;
    c.invoke("cancelled", MAIL, "search", "{}").await.unwrap();
    assert_eq!(c.finished("cancelled").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelled_request_id_stays_in_use_until_its_finished_is_sent() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    let mut incoming = MessageStream::from(&c.conn);
    let call = |method: &'static str| {
        Message::method_call(PATH, method)
            .unwrap()
            .destination(BROKER)
            .unwrap()
            .interface(IFACE)
            .unwrap()
    };
    for n in 0..20 {
        let id = format!("r{n}");
        c.invoke(&id, MAIL, "slow", "{}").await.unwrap();
        let reuse = call("Invoke")
            .build(&(
                id.as_str(),
                MAIL,
                "search",
                "{}",
                HashMap::<&str, Value>::new(),
            ))
            .unwrap();
        c.conn
            .send(&call("Cancel").build(&(id.as_str(),)).unwrap())
            .await
            .unwrap();
        c.conn.send(&reuse).await.unwrap();
        let mut finished_sent = false;
        loop {
            let m = incoming.next().await.unwrap().unwrap();
            let h = m.header();
            if h.member().is_some_and(|x| x == "Finished")
                && m.body().deserialize::<(String, u32, Dict)>().unwrap().0 == id
            {
                finished_sent = true;
            } else if h.reply_serial() == Some(reuse.primary_header().serial_num()) {
                match h.error_name() {
                    Some(e) => assert_eq!(e.as_str(), INVALID_ARGS),
                    None => assert!(
                        finished_sent,
                        "{id} was reused before its Finished was sent"
                    ),
                }
                break;
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn request_ids_belong_to_each_d_bus_connection() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    c.invoke("same", MAIL, "slow", "{}").await.unwrap();
    same_client
        .invoke("same", MAIL, "search", "{}")
        .await
        .unwrap();
    assert_eq!(same_client.finished("same").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn finished_is_sent_after_the_method_reply() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    for n in 0..20 {
        let id = format!("r{n}");
        let reply = c
            .call(
                "RequestConnection",
                &(id.as_str(), "org.example.Nope", Dict::new()),
            )
            .await
            .unwrap();
        let finished = c
            .next_matching("Finished", |m| {
                m.body()
                    .deserialize::<(String, u32, Dict)>()
                    .is_ok_and(|b| b.0 == id)
            })
            .await;
        assert!(finished.primary_header().serial_num() > reply.primary_header().serial_num());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn finished_goes_only_to_the_requesting_connection() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let mut other_client = Client::named("org.example.Other").await;
    c.invoke("r", MAIL, "search", "{}").await.unwrap();
    c.finished("r").await;
    assert!(!same_client.got_signal("Finished", QUIET).await);
    assert!(!other_client.got_signal("Finished", Duration::ZERO).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn finished_is_sent_once_per_request() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("r", MAIL, "slow", "{}").await.unwrap();
    wait_for("slow call forwarded", || async { !p.calls().is_empty() }).await;
    c.cancel("r").await.unwrap();
    c.finished("r").await;
    c.cancel("r").await.unwrap();
    p.state.release.notify_one();
    assert!(!c.got_finished("r", QUIET).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_ends_a_forwarded_call_and_discards_its_result() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    c.invoke("r", MAIL, "slow", "{}").await.unwrap();
    wait_for("slow call forwarded", || async { !p.calls().is_empty() }).await;
    c.cancel("r").await.unwrap();
    let (status, res) = c.finished("r").await;
    assert_eq!((status, reason(&res).as_deref()), (2, Some("cancelled")));
    p.state.release.notify_one();
    assert!(!c.got_signal("Finished", QUIET).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_closes_a_shown_call_prompt_and_drops_a_queued_call() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    env.prompter.hold();
    for id in ["shown", "queued", "next"] {
        c.invoke(id, MAIL, "send", "{}").await.unwrap();
    }
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    for id in ["queued", "shown"] {
        c.cancel(id).await.unwrap();
        assert_eq!(
            reason(&c.finished(id).await.1).as_deref(),
            Some("cancelled")
        );
    }
    wait_for("next prompt shown", || async {
        env.prompter.call_prompts().len() == 2
    })
    .await;
    env.prompter.release();
    assert_eq!(c.finished("next").await.0, 0);
    assert_eq!(p.calls().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_closes_a_connection_prompt() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    env.prompter.hold();
    let mut c = Client::named(ASSISTANT).await;
    c.request_connection("r", MAIL, None).await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    c.cancel("r").await.unwrap();
    assert_eq!(
        reason(&c.finished("r").await.1).as_deref(),
        Some("cancelled")
    );
    assert_eq!(env.prompter.open_prompts(), 0);
    assert_eq!(dict_bool(&c.app(MAIL).await, "connected"), Some(false));
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_of_an_unknown_request_does_nothing() {
    let _bus = bus_name_lock().await;
    let (_env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    c.cancel("unknown").await.unwrap();
    assert!(!c.got_signal("Finished", QUIET).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_cannot_end_another_connections_request() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let mut other_client = Client::named("org.example.Other").await;
    c.invoke("r", MAIL, "slow", "{}").await.unwrap();
    wait_for("slow call forwarded", || async { !p.calls().is_empty() }).await;
    for other in [&same_client, &other_client] {
        other.cancel("r").await.unwrap();
    }
    assert!(!c.got_signal("Finished", QUIET).await);
    p.state.release.notify_one();
    assert_eq!(c.finished("r").await.0, 0);
    assert!(!same_client.got_signal("Finished", Duration::ZERO).await);
    assert!(!other_client.got_signal("Finished", Duration::ZERO).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn connection_changed_goes_to_every_connection_of_the_client_only() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = Client::named(ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let mut other_client = Client::named("org.example.Other").await;
    c.request_connection("r", MAIL, None).await.unwrap();
    c.finished("r").await;
    c.disconnect(MAIL).await.unwrap();
    for conn in [&mut c, &mut same_client] {
        for expected in [true, false] {
            let (app, connected): (String, bool) = conn
                .next_signal("ConnectionChanged")
                .await
                .body()
                .deserialize()
                .unwrap();
            assert_eq!((app.as_str(), connected), (MAIL, expected));
        }
    }
    assert!(!other_client.got_signal("ConnectionChanged", QUIET).await);
    assert_eq!(env.prompter.connection_prompts().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn connection_changed_reaches_a_connection_whose_only_call_was_list_apps() {
    let _bus = bus_name_lock().await;
    let mut env = Env::new(Answer::Allow);
    env.add_desktop_file(ASSISTANT, "Assistant", false);
    env.see_own_process_as_host_unit(ASSISTANT);
    env.add_desktop_file(MAIL, "Mail", true);
    env.start().await;
    let _mail = start_provider(MAIL, MAIL_ACTIONS).await;
    wait_until_running(MAIL, true).await;
    let mut listener = Client::new().await;
    listener.list_apps().await.unwrap();
    let mut other = Client::new().await;
    other.request_connection("c", MAIL, None).await.unwrap();
    assert_eq!(other.finished("c").await.0, 0);
    other.disconnect(MAIL).await.unwrap();
    for expected in [true, false] {
        let (app, connected): (String, bool) = listener
            .next_signal("ConnectionChanged")
            .await
            .body()
            .deserialize()
            .unwrap();
        assert_eq!((app.as_str(), connected), (MAIL, expected));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn actions_changed_goes_to_every_connection_of_connected_clients_only() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    let mut unconnected = Client::named("org.example.Other").await;
    p.set_actions(&MAIL_ACTIONS.replace("Sends it.", "Sends it now."))
        .await;
    for conn in [&mut c, &mut same_client] {
        let (app,): (String,) = conn
            .next_signal("ActionsChanged")
            .await
            .body()
            .deserialize()
            .unwrap();
        assert_eq!(app, MAIL);
    }
    assert!(!unconnected.got_signal("ActionsChanged", QUIET).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn actions_changed_is_not_sent_when_nothing_visible_changed() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    p.set_actions(&format!(
        "{},{{\"name\":\"unapproved\",\"inputSchema\":{{\"type\":\"object\"}}}}]",
        MAIL_ACTIONS.trim_end().trim_end_matches(']')
    ))
    .await;
    wait_for("list refetched", || async { p.list_actions_calls() == 2 }).await;
    assert!(!c.got_signal("ActionsChanged", QUIET).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn client_leaving_the_bus_closes_its_prompts_and_frees_its_turn() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    env.prompter.hold();
    for id in ["shown", "queued"] {
        c.invoke(id, MAIL, "send", "{}").await.unwrap();
    }
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    c.leave_bus().await;
    wait_for("prompt closed", || async {
        env.prompter.open_prompts() == 0
    })
    .await;
    same_client
        .invoke("after", MAIL, "send", "{}")
        .await
        .unwrap();
    wait_for("next prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    env.prompter.release();
    assert_eq!(same_client.finished("after").await.0, 0);
    assert_eq!(env.prompter.call_prompts().len(), 2);
    assert_eq!(p.calls().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn client_leaving_the_bus_closes_its_connection_prompt_and_frees_the_slot() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let c = Client::named(ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    env.prompter.hold();
    c.request_connection("r", MAIL, None).await.unwrap();
    wait_for("prompt shown", || async {
        env.prompter.open_prompts() == 1
    })
    .await;
    c.leave_bus().await;
    wait_for("prompt closed", || async {
        env.prompter.open_prompts() == 0
    })
    .await;
    env.prompter.release();
    same_client
        .request_connection("r", MAIL, None)
        .await
        .unwrap();
    assert_eq!(same_client.finished("r").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn client_leaving_the_bus_lets_forwarded_calls_finish_unreported() {
    let _bus = bus_name_lock().await;
    let (env, p) = mail_env(Answer::Allow).await;
    let c = connected_client(&env, ASSISTANT).await;
    let mut same_client = Client::named(ASSISTANT).await;
    c.invoke("r", MAIL, "slow", "{}").await.unwrap();
    wait_for("slow call forwarded", || async { !p.calls().is_empty() }).await;
    c.leave_bus().await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    p.state.release.notify_one();
    same_client.invoke("r", MAIL, "search", "{}").await.unwrap();
    assert_eq!(same_client.finished("r").await.0, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_options_are_ignored() {
    let _bus = bus_name_lock().await;
    let (env, _p) = mail_env(Answer::Allow).await;
    let mut c = connected_client(&env, ASSISTANT).await;
    let unknown = || HashMap::from([("x-future", Value::from(7u32))]);
    c.call("ListApps", &(unknown(),)).await.unwrap();
    c.call("ListActions", &(MAIL, unknown())).await.unwrap();
    c.request_connection_opts("connect", MAIL, unknown())
        .await
        .unwrap();
    assert_eq!(c.finished("connect").await.0, 0);
    c.invoke_opts("invoke", MAIL, "search", "{}", unknown())
        .await
        .unwrap();
    assert_eq!(c.finished("invoke").await.0, 0);
}
