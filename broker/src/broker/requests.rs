use super::{Inner, Outcome, PROVIDER_INTERFACE};
use crate::actions::Action;
use crate::desktop::object_path_for;
use crate::json::{self, Node, Value as JValue};
use crate::prompt::{
    Answer, CallPrompt, Choice, ChooserPrompt, ConnectionPrompt, NotRunningPrompt, PromptArgument,
    ProviderChoice,
};
use crate::store::{ClientKey, StoredConnection};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio_util::sync::CancellationToken;
use verbs_ui_protocol::name_order;
use zbus::zvariant::Value;

pub(super) struct WaitingForPromptSlot {
    pub(super) inner: Arc<Inner>,
    pub(super) key: ClientKey,
    pub(super) call_denials_when_queued: u64,
}

impl Drop for WaitingForPromptSlot {
    fn drop(&mut self) {
        if let Ok(mut st) = self.inner.state.lock()
            && let Some(p) = st.prompts_by_client.get_mut(&self.key)
        {
            p.calls_waiting_for_prompt = p.calls_waiting_for_prompt.saturating_sub(1);
        }
    }
}

pub(super) struct InvokeTarget {
    pub(super) unique: String,
    pub(super) owner_gone: CancellationToken,
    pub(super) actions_replaced: Arc<tokio::sync::Notify>,
    pub(super) action: Action,
}

pub(super) struct InvokeCall {
    pub(super) key: ClientKey,
    pub(super) app_id: String,
    pub(super) action: String,
    pub(super) arguments: String,
    pub(super) parsed: Node,
    pub(super) reason: Option<String>,
    pub(super) token: Option<String>,
    pub(super) serial: u64,
    pub(super) prompt_open: Arc<AtomicBool>,
}

const APP_QUIT: &str = "the application quit";
const ACTION_CHANGED: &str = "the action or connection changed while the prompt was open";

impl Inner {
    async fn is_installed_provider(self: &Arc<Self>, app_id: &str) -> bool {
        let indexed = |me: &Self| me.state.lock().unwrap().index.provider(app_id).is_some();
        if indexed(self) {
            return true;
        }
        self.rescan_if_stale().await;
        indexed(self)
    }

    pub(super) async fn run_connection(
        self: &Arc<Self>,
        key: &ClientKey,
        app_id: &str,
        reason: Option<String>,
        activation_token: Option<String>,
        prompt_open: &AtomicBool,
    ) -> Outcome {
        let client_name = self.display_name(&key.app_id);
        let mut app_id = app_id.to_string();
        let chosen = app_id.is_empty();
        if chosen {
            let providers: Vec<ProviderChoice> = {
                let st = self.state.lock().unwrap();
                let mut v: Vec<ProviderChoice> = st
                    .providers
                    .iter()
                    .filter(|(_, r)| r.listed)
                    .map(|(id, _)| ProviderChoice {
                        app_id: id.clone(),
                        name: st.index.display_name(id),
                        icon: st.index.icon(id),
                    })
                    .collect();
                v.sort_by(|a, b| {
                    name_order(&a.name, &a.app_id).cmp(&name_order(&b.name, &b.app_id))
                });
                v
            };
            self.wait_out_denial_cooldown(key).await;
            let prompt = ChooserPrompt {
                client_name: client_name.clone(),
                providers,
                reason: reason.clone(),
            };
            prompt_open.store(true, Ordering::SeqCst);
            let choice = self.cfg.prompter.choose(prompt).await;
            prompt_open.store(false, Ordering::SeqCst);
            match choice {
                Choice::Picked(id) => app_id = id,
                Choice::Cancelled => {
                    self.start_denial_cooldown(key);
                    return Outcome::denied();
                }
                Choice::Unavailable => return Outcome::other("prompt_unavailable"),
            }
        }

        if !self.is_installed_provider(&app_id).await {
            return Outcome::failed("not an installed provider");
        }

        let (connected, running) = {
            let st = self.state.lock().unwrap();
            let running = st
                .running(&app_id)
                .map(|r| (r.actions.clone(), r.owner_gone.clone()));
            let to_approve = st.store.get(key, &app_id).map(|c| match &running {
                Some((acts, _)) => c.pending(acts).into_iter().cloned().collect(),
                None => Vec::new(),
            });
            (to_approve, running)
        };
        if connected
            .as_ref()
            .is_some_and(|to_approve: &Vec<Action>| to_approve.is_empty())
        {
            return Outcome::success("app_id", app_id);
        }
        let provider_name = self.display_name(&app_id);
        let Some((all_actions, owner_gone)) = running else {
            if key.sandboxed && !chosen {
                self.cfg
                    .prompter
                    .not_running(NotRunningPrompt {
                        client_name,
                        provider_name,
                        provider_app_id: self.app_id_if_name_shared(&app_id),
                        provider_icon: self.icon(&app_id),
                    })
                    .await;
            }
            return Outcome::other("not_running");
        };

        let actions: Vec<Action> = connected.unwrap_or_else(|| all_actions.to_vec());
        self.wait_out_denial_cooldown(key).await;
        let prompt = ConnectionPrompt {
            client_name,
            provider_name,
            provider_app_id: app_id.clone(),
            provider_icon: self.icon(&app_id),
            actions: actions
                .iter()
                .map(|a| (a.level, a.display_name.clone()))
                .collect(),
            reason,
            activation_token,
        };
        let answer = tokio::select! {
            _ = owner_gone.cancelled() => return Outcome::failed(APP_QUIT),
            a = async {
                prompt_open.store(true, Ordering::SeqCst);
                self.cfg.prompter.connect(prompt).await
            } => a,
        };
        prompt_open.store(false, Ordering::SeqCst);
        match answer {
            Answer::Deny => {
                self.start_denial_cooldown(key);
                Outcome::denied()
            }
            Answer::Unavailable => Outcome::other("prompt_unavailable"),
            Answer::Allow if owner_gone.is_cancelled() => Outcome::failed(APP_QUIT),
            Answer::Allow => {
                self.store_approval(key, &app_id, &actions).await;
                Outcome::success("app_id", app_id)
            }
        }
    }

    async fn store_approval(&self, key: &ClientKey, app_id: &str, shown: &[Action]) {
        let (created, changed, dests) = {
            let mut st = self.state.lock().unwrap();
            let current = st
                .providers
                .get(app_id)
                .map(|r| r.actions.clone())
                .unwrap_or_default();
            let created = st.store.get(key, app_id).is_none();
            if created {
                st.store.connections.push(StoredConnection {
                    client_app_id: key.app_id.clone(),
                    client_sandboxed: key.sandboxed,
                    provider_app_id: app_id.to_string(),
                    actions: Default::default(),
                });
            }
            let c = st.store.get_mut(key, app_id).unwrap();
            let before: Vec<Action> = c.visible(&current).into_iter().cloned().collect();
            c.approve(shown);
            let changed = c.visible(&current).into_iter().ne(before.iter());
            st.store.save_or_log();
            Self::settings_changed(&st);
            (created, changed, Self::peers_of(&st, key))
        };
        if created {
            self.emit_connection_changed(&dests, app_id, true).await;
        }
        if changed {
            self.emit_actions_changed(&dests, app_id).await;
        }
    }

    fn still_as_shown(&self, c: &InvokeCall, unique: &str, shown: &Action) -> bool {
        let st = self.state.lock().unwrap();
        let (Some(conn), Some(r)) = (st.store.get(&c.key, &c.app_id), st.running(&c.app_id)) else {
            return false;
        };
        r.unique == unique
            && conn
                .visible(&r.actions)
                .iter()
                .any(|a| a.name == shown.name && a.raw == shown.raw)
    }

    async fn until_changed(
        &self,
        c: &InvokeCall,
        unique: &str,
        shown: &Action,
        replaced: &tokio::sync::Notify,
    ) {
        loop {
            let next = replaced.notified();
            if !self.still_as_shown(c, unique, shown) {
                return;
            }
            next.await;
        }
    }

    pub(super) async fn run_invoke(
        self: &Arc<Self>,
        c: InvokeCall,
        target: Option<InvokeTarget>,
        waiting_slot: Option<WaitingForPromptSlot>,
    ) -> Outcome {
        let Some(InvokeTarget {
            unique,
            owner_gone,
            actions_replaced,
            action,
        }) = target
        else {
            return Outcome::other("not_running");
        };
        if let Some(waiting_slot) = waiting_slot {
            let turn = {
                let mut st = self.state.lock().unwrap();
                st.prompts_by_client
                    .entry(c.key.clone())
                    .or_default()
                    .call_prompt_turn
                    .clone()
            };
            let answer = tokio::select! {
                biased;
                _ = owner_gone.cancelled() => return Outcome::failed(APP_QUIT),
                _ = self.until_changed(&c, &unique, &action, &actions_replaced) => return Outcome::failed(ACTION_CHANGED),
                a = async {
                    let _permit = turn.acquire_owned().await;
                    if self.call_denials(&c.key) != waiting_slot.call_denials_when_queued {
                        return Answer::Deny;
                    }
                    self.wait_out_denial_cooldown(&c.key).await;
                    c.prompt_open.store(true, Ordering::SeqCst);
                    let a = self.cfg.prompter.call(self.call_prompt(&c, &action)).await;
                    if a == Answer::Deny {
                        self.record_call_denial(&c.key);
                    }
                    a
                } => a,
            };
            c.prompt_open.store(false, Ordering::SeqCst);
            drop(waiting_slot);
            match answer {
                Answer::Allow => {}
                Answer::Deny => return Outcome::denied(),
                Answer::Unavailable => return Outcome::other("prompt_unavailable"),
            }
            if owner_gone.is_cancelled() || !self.still_as_shown(&c, &unique, &action) {
                return Outcome::failed(ACTION_CHANGED);
            }
        }

        let mut context: HashMap<&str, Value<'_>> = HashMap::new();
        context.insert("caller_app_id", c.key.app_id.as_str().into());
        if let Some(t) = &c.token {
            context.insert("activation_token", t.as_str().into());
        }
        let call_id = c.serial.to_string();
        let path = object_path_for(&c.app_id);
        let body = (
            call_id.as_str(),
            c.action.as_str(),
            c.arguments.as_str(),
            context,
        );
        // zbus sets no method timeout by default; spec Section 9.4 wants none.
        let call = self.conn.call_method(
            Some(unique.as_str()),
            path.as_str(),
            Some(PROVIDER_INTERFACE),
            "Invoke",
            &body,
        );
        let reply = tokio::select! {
            r = call => r,
            _ = owner_gone.cancelled() => return Outcome::failed(APP_QUIT),
        };
        let Ok(reply) = reply else {
            return Outcome::failed("the application returned an error");
        };
        let Ok(result) = reply.body().deserialize::<String>() else {
            return Outcome::failed("the application returned an invalid reply");
        };
        if json::check_result(&result).is_err() {
            return Outcome::failed("the application returned an invalid result");
        }
        Outcome::success("result", result)
    }

    fn call_denials(&self, key: &ClientKey) -> u64 {
        self.state
            .lock()
            .unwrap()
            .prompts_by_client
            .get(key)
            .map_or(0, |p| p.call_denials)
    }

    fn record_call_denial(&self, key: &ClientKey) {
        let mut st = self.state.lock().unwrap();
        self.start_denial_cooldown_locked(&mut st, key);
        st.prompts_by_client
            .entry(key.clone())
            .or_default()
            .call_denials += 1;
    }

    fn call_prompt(&self, c: &InvokeCall, action: &Action) -> CallPrompt {
        let arguments = match &c.parsed.value {
            JValue::Object(members) => members
                .iter()
                .map(|(k, v)| PromptArgument {
                    name: k.clone(),
                    value: json::render_argument_for_prompt(v),
                    declared: action.declared_args.contains(k),
                })
                .collect(),
            _ => Vec::new(),
        };
        CallPrompt {
            client_name: self.display_name(&c.key.app_id),
            provider_name: self.display_name(&c.app_id),
            provider_app_id: self.app_id_if_name_shared(&c.app_id),
            provider_icon: self.icon(&c.app_id),
            action_name: action.display_name.clone(),
            description: action.description.clone(),
            arguments,
            reason: c.reason.clone(),
        }
    }
}
