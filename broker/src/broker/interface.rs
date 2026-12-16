use super::requests::{InvokeCall, InvokeTarget, WaitingForPromptSlot};
use super::{
    INTERFACE_VERSION, Inner, MAX_OPEN_CONNECTION_REQUESTS, MAX_OPEN_REQUESTS, MAX_REASON_CHARS,
    MAX_WAITING_PROMPTS, OpenRequest, Outcome, Reason, RequestHandle, RequestKind, State,
    access_denied,
};
use crate::actions::Level;
use crate::desktop::is_valid_bus_name;
use crate::json::{self, Node};
use crate::store::ClientKey;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use tokio_util::sync::CancellationToken;
use zbus::message::Header;
use zbus::object_server::{ResponseDispatchNotifier, SignalEmitter};
use zbus::zvariant::{OwnedValue, Value};
use zbus::{fdo, interface};

pub struct VerbsInterface {
    pub(super) inner: Arc<Inner>,
}

type Options = HashMap<String, OwnedValue>;

fn sender_of(hdr: &Header<'_>) -> fdo::Result<String> {
    hdr.sender()
        .map(|s| s.to_string())
        .ok_or_else(|| access_denied("no sender"))
}

fn string_option(options: &Options, key: &str) -> fdo::Result<Option<String>> {
    match options.get(key).map(|v| &**v) {
        None => Ok(None),
        Some(Value::Str(s)) => Ok(Some(s.to_string())),
        Some(_) => Err(fdo::Error::InvalidArgs(format!(
            "option {key} must be a string"
        ))),
    }
}

fn reason_option(options: &Options) -> fdo::Result<Option<String>> {
    let reason = string_option(options, "reason")?;
    if reason
        .as_ref()
        .is_some_and(|r| r.chars().count() > MAX_REASON_CHARS)
    {
        return Err(fdo::Error::InvalidArgs(format!(
            "reason is longer than {MAX_REASON_CHARS} characters"
        )));
    }
    Ok(reason)
}

fn owned_value<'a>(v: impl Into<Value<'a>>) -> OwnedValue {
    v.into().try_to_owned().expect("plain values convert")
}

fn add_request(
    st: &mut State,
    sender: &str,
    request_id: &str,
    client: &ClientKey,
    kind: RequestKind,
) -> RequestHandle {
    st.serial += 1;
    let handle = RequestHandle {
        serial: st.serial,
        cancel: CancellationToken::new(),
        prompt_open: Arc::new(AtomicBool::new(false)),
    };
    let request = OpenRequest {
        client: client.clone(),
        kind,
        handle: handle.clone(),
    };
    st.peers
        .get_mut(sender)
        .unwrap()
        .requests
        .insert(request_id.to_string(), request);
    handle
}

fn start_request<T, Run>(
    inner: &Arc<Inner>,
    sender: String,
    request_id: String,
    client: &ClientKey,
    kind: RequestKind,
    prepare: impl FnOnce(&mut State) -> fdo::Result<T>,
    run: impl FnOnce(T, RequestHandle) -> Run,
) -> fdo::Result<ResponseDispatchNotifier<()>>
where
    Run: Future<Output = Outcome> + Send + 'static,
{
    let (prepared, request) = {
        let mut st = inner.state.lock().unwrap();
        let peer = st
            .peers
            .get(&sender)
            .ok_or_else(|| access_denied("unknown caller"))?;
        if peer.requests.contains_key(&request_id) {
            return Err(fdo::Error::InvalidArgs("request ID already in use".into()));
        }
        let open = |kind_only: Option<RequestKind>| {
            st.open_requests(client)
                .filter(|r| kind_only.is_none_or(|k| r.kind == k))
                .count()
        };
        if kind == RequestKind::Connection
            && open(Some(RequestKind::Connection)) >= MAX_OPEN_CONNECTION_REQUESTS
        {
            return Err(fdo::Error::LimitsExceeded(
                "a connection request is already open".into(),
            ));
        }
        if open(None) >= MAX_OPEN_REQUESTS {
            return Err(fdo::Error::LimitsExceeded("too many open requests".into()));
        }
        let prepared = prepare(&mut st)?;
        (
            prepared,
            add_request(&mut st, &sender, &request_id, client, kind),
        )
    };
    let cancel = request.cancel.clone();
    let serial = request.serial;
    let outcome = run(prepared, request);
    let inner = inner.clone();
    let (reply, sent) = ResponseDispatchNotifier::new(());
    tokio::spawn(async move {
        sent.await;
        let outcome = tokio::select! {
            biased;
            _ = cancel.cancelled() => return,
            outcome = outcome => outcome,
        };
        inner
            .finish_if_open(&sender, &request_id, serial, outcome)
            .await;
    });
    Ok(reply)
}

struct PreparedInvoke {
    target: Option<InvokeTarget>,
    parsed: Node,
    reason: Option<String>,
    activation_token: Option<String>,
    waiting_slot: Option<WaitingForPromptSlot>,
}

#[interface(name = "nz.blair.Verbs1")]
impl VerbsInterface {
    async fn set_name(&self, #[zbus(header)] hdr: Header<'_>, app_id: String) -> fdo::Result<()> {
        let sender = sender_of(&hdr)?;
        let inner = &self.inner;
        inner.ensure_peer(&sender).await;
        let mut st = inner.state.lock().unwrap();
        let peer = st
            .peers
            .get_mut(&sender)
            .ok_or_else(|| access_denied("unknown caller"))?;
        if !peer.identity.may_set_name() {
            return Err(access_denied("SetName is only for unsandboxed callers"));
        }
        if !peer.set_name_allowed {
            return Err(access_denied(
                "SetName must be the first method, called at most once",
            ));
        }
        if !is_valid_bus_name(&app_id) || inner.cfg.paths.is_installed_flatpak(&app_id) {
            return Err(fdo::Error::InvalidArgs(
                "not a valid app ID for this caller".into(),
            ));
        }
        peer.set_name = Some(app_id);
        peer.set_name_allowed = false;
        Ok(())
    }

    #[zbus(out_args("apps"))]
    async fn list_apps(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        options: Options,
    ) -> fdo::Result<Vec<(String, Options)>> {
        let _ = options;
        let key = self.inner.caller_with_app_id(&sender_of(&hdr)?).await?;
        let st = self.inner.state.lock().unwrap();
        let mut out = Vec::new();
        for entry in st.index.providers() {
            let mut app = Options::new();
            app.insert(
                "name".into(),
                owned_value(entry.name.clone().unwrap_or_else(|| entry.id.clone())),
            );
            if let Some(icon) = &entry.icon {
                app.insert("icon".into(), owned_value(icon.clone()));
            }
            let connection = st.store.get(&key, &entry.id);
            app.insert("connected".into(), owned_value(connection.is_some()));
            if !key.sandboxed || connection.is_some() {
                let running = st.running(&entry.id);
                let pending = match (running, connection) {
                    (Some(r), Some(c)) => !c.pending(&r.actions).is_empty(),
                    _ => false,
                };
                app.insert("running".into(), owned_value(running.is_some()));
                app.insert("pending".into(), owned_value(pending));
            }
            out.push((entry.id.clone(), app));
        }
        Ok(out)
    }

    async fn request_connection(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        request_id: String,
        app_id: String,
        options: Options,
    ) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let inner = &self.inner;
        let key = inner.caller_with_app_id(&sender).await?;
        let reason = reason_option(&options)?;
        let activation_token = string_option(&options, "activation_token")?;
        let run_inner = inner.clone();
        start_request(
            inner,
            sender,
            request_id,
            &key.clone(),
            RequestKind::Connection,
            |_| Ok(()),
            move |(), request| async move {
                run_inner
                    .run_connection(&key, &app_id, reason, activation_token, &request)
                    .await
            },
        )
    }

    async fn disconnect(&self, #[zbus(header)] hdr: Header<'_>, app_id: String) -> fdo::Result<()> {
        let key = self.inner.caller_with_app_id(&sender_of(&hdr)?).await?;
        self.inner.remove_connection(&key, &app_id).await;
        Ok(())
    }

    #[zbus(out_args("actions"))]
    async fn list_actions(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        app_id: String,
        options: Options,
    ) -> fdo::Result<String> {
        let _ = options;
        let key = self.inner.caller_with_app_id(&sender_of(&hdr)?).await?;
        let st = self.inner.state.lock().unwrap();
        let connection = st
            .store
            .get(&key, &app_id)
            .ok_or_else(|| access_denied("not connected"))?;
        let Some(running) = st.running(&app_id) else {
            return Ok("[]".into());
        };
        let raws: Vec<&str> = connection
            .usable(&running.actions)
            .iter()
            .map(|a| a.raw.as_str())
            .collect();
        Ok(format!("[{}]", raws.join(",")))
    }

    async fn invoke(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        request_id: String,
        app_id: String,
        action: String,
        arguments: String,
        options: Options,
    ) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let inner = &self.inner;
        let key = inner.caller_with_app_id(&sender).await?;
        let parsed = json::check_arguments(&arguments);
        let reason = reason_option(&options);
        let activation_token = string_option(&options, "activation_token");
        let prepare = |st: &mut State| {
            let connection = st
                .store
                .get(&key, &app_id)
                .ok_or_else(|| access_denied("not allowed"))?;
            let target = match st.running(&app_id) {
                Some(running) => {
                    let shown = connection
                        .usable(&running.actions)
                        .into_iter()
                        .find(|a| a.name == action)
                        .cloned()
                        .ok_or_else(|| access_denied("not allowed"))?;
                    Some(InvokeTarget {
                        unique: running.unique.clone(),
                        owner_gone: running.owner_gone.clone(),
                        actions_replaced: running.actions_replaced.clone(),
                        action: shown,
                    })
                }
                None if connection.actions.contains_key(&action) => None,
                None => return Err(access_denied("not allowed")),
            };
            let parsed =
                parsed.map_err(|e| fdo::Error::InvalidArgs(format!("invalid arguments: {e}")))?;
            let (reason, activation_token) = (reason?, activation_token?);
            let mut waiting_slot = None;
            if target
                .as_ref()
                .is_some_and(|t| t.action.level == Level::Always)
            {
                let prompts = st.prompts_by_client.entry(key.clone()).or_default();
                if prompts.calls_waiting_for_prompt >= MAX_WAITING_PROMPTS {
                    return Err(fdo::Error::LimitsExceeded(
                        "too many calls waiting for a prompt".into(),
                    ));
                }
                prompts.calls_waiting_for_prompt += 1;
                waiting_slot = Some(WaitingForPromptSlot {
                    inner: inner.clone(),
                    key: key.clone(),
                    call_denials_when_queued: prompts.call_denials,
                });
            }
            Ok(PreparedInvoke {
                target,
                parsed,
                reason,
                activation_token,
                waiting_slot,
            })
        };
        let run_inner = inner.clone();
        let (call_key, call_app_id, call_action) = (key.clone(), app_id.clone(), action.clone());
        let run = move |prepared: PreparedInvoke, request| {
            let call = InvokeCall {
                key: call_key,
                app_id: call_app_id,
                action: call_action,
                arguments,
                parsed: prepared.parsed,
                reason: prepared.reason,
                activation_token: prepared.activation_token,
                request,
            };
            async move {
                run_inner
                    .run_invoke(call, prepared.target, prepared.waiting_slot)
                    .await
            }
        };
        start_request(
            inner,
            sender,
            request_id,
            &key,
            RequestKind::Invoke,
            prepare,
            run,
        )
    }

    async fn cancel(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        request_id: String,
    ) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let inner = self.inner.clone();
        inner.caller_with_app_id(&sender).await?;
        let serial = {
            let mut st = inner.state.lock().unwrap();
            let Some(r) = st
                .peers
                .get_mut(&sender)
                .and_then(|peer| peer.requests.remove(&request_id))
            else {
                return Ok(ResponseDispatchNotifier::new(()).0);
            };
            let serial = (!r.handle.cancel.is_cancelled()).then_some(r.handle.serial);
            if serial.is_some() {
                inner.withdraw_request(&mut st, &r);
            }
            st.peers
                .get_mut(&sender)
                .unwrap()
                .requests
                .insert(request_id.clone(), r);
            serial
        };
        let (reply, sent) = ResponseDispatchNotifier::new(());
        if let Some(serial) = serial {
            tokio::spawn(async move {
                sent.await;
                inner
                    .emit_finished(&sender, &request_id, &Outcome::ended(Reason::Cancelled))
                    .await;
                let mut st = inner.state.lock().unwrap();
                if let Some(peer) = st.peers.get_mut(&sender)
                    && peer
                        .requests
                        .get(&request_id)
                        .is_some_and(|r| r.handle.serial == serial)
                {
                    peer.requests.remove(&request_id);
                }
            });
        }
        Ok(reply)
    }

    async fn notify_actions_changed(&self, #[zbus(header)] hdr: Header<'_>) -> fdo::Result<()> {
        let sender = sender_of(&hdr)?;
        self.inner.ensure_peer(&sender).await;
        let name = {
            let mut st = self.inner.state.lock().unwrap();
            if let Some(peer) = st.peers.get_mut(&sender) {
                peer.set_name_allowed = false;
            }
            st.providers
                .iter()
                .find(|(_, r)| r.unique == sender)
                .map(|(n, _)| n.clone())
        };
        if let Some(name) = name {
            self.inner.spawn_fetch_actions(&name);
        }
        Ok(())
    }

    async fn open_settings(&self, #[zbus(header)] hdr: Header<'_>) -> fdo::Result<()> {
        self.inner.ensure_peer(&sender_of(&hdr)?).await;
        self.inner
            .open_settings()
            .map_err(|e| fdo::Error::Failed(format!("cannot show the settings window: {e}")))
    }

    #[zbus(signal)]
    pub(super) async fn finished(
        emitter: &SignalEmitter<'_>,
        request_id: &str,
        status: u32,
        results: HashMap<&str, Value<'_>>,
    ) -> zbus::Result<()>;

    #[zbus(signal)]
    pub(super) async fn actions_changed(
        emitter: &SignalEmitter<'_>,
        app_id: &str,
    ) -> zbus::Result<()>;

    #[zbus(signal)]
    pub(super) async fn connection_changed(
        emitter: &SignalEmitter<'_>,
        app_id: &str,
        connected: bool,
    ) -> zbus::Result<()>;

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        INTERFACE_VERSION
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::broker::Peer;
    use crate::identity::{Identity, Kind};
    use crate::store::Store;

    #[test]
    fn requests_count_toward_the_limits_of_their_client_key_only() {
        let dir = tempfile::tempdir().unwrap();
        let mut st = State {
            index: Default::default(),
            store: Store::load(dir.path()),
            peers: HashMap::new(),
            providers: HashMap::new(),
            last_actions: HashMap::new(),
            prompts_by_client: HashMap::new(),
            serial: 0,
            settings_window: None,
        };
        for (unique, kind, set_name) in [
            (":1.1", Kind::Flatpak, None),
            (":1.2", Kind::Host, Some("org.example.A".into())),
        ] {
            let identity = Identity {
                kind,
                app_id: "org.example.A".into(),
            };
            st.peers.insert(
                unique.into(),
                Peer {
                    identity,
                    set_name,
                    set_name_allowed: false,
                    requests: HashMap::new(),
                },
            );
        }
        let [sandboxed, unsandboxed] = [":1.1", ":1.2"].map(|u| st.peers[u].client());
        assert_eq!(
            (
                sandboxed.app_id.as_str(),
                sandboxed.sandboxed,
                unsandboxed.sandboxed
            ),
            ("org.example.A", true, false)
        );
        add_request(&mut st, ":1.1", "r", &sandboxed, RequestKind::Connection);
        assert_eq!(
            [&sandboxed, &unsandboxed].map(|k| st.open_requests(k).count()),
            [1, 0]
        );
    }
}
