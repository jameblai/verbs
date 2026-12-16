use super::requests::{InvokeCall, InvokeTarget, WaitingForPromptSlot};
use super::{
    INTERFACE_VERSION, Inner, MAX_OPEN_CONNECTION_REQUESTS, MAX_OPEN_REQUESTS, MAX_REASON_CHARS,
    MAX_WAITING_PROMPTS, OpenRequest, Outcome, State, access_denied,
};
use crate::actions::Level;
use crate::desktop::is_valid_bus_name;
use crate::json;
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
    let r = string_option(options, "reason")?;
    if r.as_ref()
        .is_some_and(|r| r.chars().count() > MAX_REASON_CHARS)
    {
        return Err(fdo::Error::InvalidArgs(
            "reason is longer than 256 characters".into(),
        ));
    }
    Ok(r)
}

fn ov<'a>(v: impl Into<Value<'a>>) -> OwnedValue {
    v.into().try_to_owned().expect("plain values convert")
}

fn check_request_id_free(st: &State, sender: &str, request_id: &str) -> fdo::Result<()> {
    let peer = st
        .peers
        .get(sender)
        .ok_or_else(|| access_denied("unknown caller"))?;
    if peer.requests.contains_key(request_id) {
        return Err(fdo::Error::InvalidArgs("request ID already in use".into()));
    }
    Ok(())
}

fn add_request(
    st: &mut State,
    sender: &str,
    request_id: &str,
    client: &ClientKey,
    connection_request: bool,
) -> (u64, CancellationToken, Arc<AtomicBool>) {
    st.serial += 1;
    let cancel = CancellationToken::new();
    let prompt_open = Arc::new(AtomicBool::new(false));
    let request = OpenRequest {
        serial: st.serial,
        client: client.clone(),
        connection_request,
        cancel: cancel.clone(),
        prompt_open: prompt_open.clone(),
    };
    st.peers
        .get_mut(sender)
        .unwrap()
        .requests
        .insert(request_id.to_string(), request);
    (st.serial, cancel, prompt_open)
}

fn spawn_request(
    inner: Arc<Inner>,
    sender: String,
    request_id: String,
    serial: u64,
    cancel: CancellationToken,
    outcome: impl Future<Output = Outcome> + Send + 'static,
) -> ResponseDispatchNotifier<()> {
    let (reply, sent) = ResponseDispatchNotifier::new(());
    tokio::spawn(async move {
        sent.await;
        let outcome = tokio::select! {
            biased;
            _ = cancel.cancelled() => return,
            o = outcome => o,
        };
        inner
            .finish_if_open(&sender, &request_id, serial, outcome)
            .await;
    });
    reply
}

#[interface(name = "nz.blair.Verbs1")]
impl VerbsInterface {
    async fn set_name(&self, #[zbus(header)] hdr: Header<'_>, app_id: String) -> fdo::Result<()> {
        let sender = sender_of(&hdr)?;
        let i = &self.inner;
        i.ensure_peer(&sender).await;
        let mut st = i.state.lock().unwrap();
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
        if !is_valid_bus_name(&app_id) || i.cfg.paths.is_installed_flatpak(&app_id) {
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
        for e in st.index.providers() {
            let mut d = Options::new();
            d.insert(
                "name".into(),
                ov(e.name.clone().unwrap_or_else(|| e.id.clone())),
            );
            if let Some(icon) = &e.icon {
                d.insert("icon".into(), ov(icon.clone()));
            }
            let conn = st.store.get(&key, &e.id);
            d.insert("connected".into(), ov(conn.is_some()));
            if !key.sandboxed || conn.is_some() {
                let running = st.running(&e.id);
                let pending = match (running, conn) {
                    (Some(r), Some(c)) => !c.pending(&r.actions).is_empty(),
                    _ => false,
                };
                d.insert("running".into(), ov(running.is_some()));
                d.insert("pending".into(), ov(pending));
            }
            out.push((e.id.clone(), d));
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
        let i = self.inner.clone();
        let key = i.caller_with_app_id(&sender).await?;
        let reason = reason_option(&options)?;
        let token = string_option(&options, "activation_token")?;
        let (serial, cancel, prompt_open) = {
            let mut st = i.state.lock().unwrap();
            check_request_id_free(&st, &sender, &request_id)?;
            if Inner::open_requests(&st, &key, true) >= MAX_OPEN_CONNECTION_REQUESTS {
                return Err(fdo::Error::LimitsExceeded(
                    "a connection request is already open".into(),
                ));
            }
            if Inner::open_requests(&st, &key, false) >= MAX_OPEN_REQUESTS {
                return Err(fdo::Error::LimitsExceeded("too many open requests".into()));
            }
            add_request(&mut st, &sender, &request_id, &key, true)
        };
        let run = {
            let i = i.clone();
            async move {
                i.run_connection(&key, &app_id, reason, token, &prompt_open)
                    .await
            }
        };
        Ok(spawn_request(i, sender, request_id, serial, cancel, run))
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
        let conn = st
            .store
            .get(&key, &app_id)
            .ok_or_else(|| access_denied("not connected"))?;
        let Some(running) = st.running(&app_id) else {
            return Ok("[]".into());
        };
        let raws: Vec<&str> = conn
            .visible(&running.actions)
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
        let i = self.inner.clone();
        let key = i.caller_with_app_id(&sender).await?;
        let parsed = json::check_arguments(&arguments);
        let reason = reason_option(&options);
        let token = string_option(&options, "activation_token");
        let (serial, cancel, prompt_open, target, parsed, reason, token, waiting_slot) = {
            let mut st = i.state.lock().unwrap();
            check_request_id_free(&st, &sender, &request_id)?;
            let conn = st
                .store
                .get(&key, &app_id)
                .ok_or_else(|| access_denied("not allowed"))?;
            let target = match st.running(&app_id) {
                Some(r) => {
                    let a = conn
                        .visible(&r.actions)
                        .into_iter()
                        .find(|a| a.name == action)
                        .cloned();
                    let a = a.ok_or_else(|| access_denied("not allowed"))?;
                    Some(InvokeTarget {
                        unique: r.unique.clone(),
                        owner_gone: r.owner_gone.clone(),
                        actions_replaced: r.actions_replaced.clone(),
                        action: a,
                    })
                }
                None if conn.actions.contains_key(&action) => None,
                None => return Err(access_denied("not allowed")),
            };
            let parsed =
                parsed.map_err(|e| fdo::Error::InvalidArgs(format!("invalid arguments: {e}")))?;
            let (reason, token) = (reason?, token?);
            if Inner::open_requests(&st, &key, false) >= MAX_OPEN_REQUESTS {
                return Err(fdo::Error::LimitsExceeded("too many open requests".into()));
            }
            let mut waiting_slot = None;
            if target
                .as_ref()
                .is_some_and(|t| t.action.level == Level::Always)
            {
                let p = st.prompts_by_client.entry(key.clone()).or_default();
                if p.calls_waiting_for_prompt >= MAX_WAITING_PROMPTS {
                    return Err(fdo::Error::LimitsExceeded(
                        "too many calls waiting for a prompt".into(),
                    ));
                }
                p.calls_waiting_for_prompt += 1;
                waiting_slot = Some(WaitingForPromptSlot {
                    inner: i.clone(),
                    key: key.clone(),
                    call_denials_when_queued: p.call_denials,
                });
            }
            let (serial, cancel, prompt_open) =
                add_request(&mut st, &sender, &request_id, &key, false);
            (
                serial,
                cancel,
                prompt_open,
                target,
                parsed,
                reason,
                token,
                waiting_slot,
            )
        };
        let call = InvokeCall {
            key,
            app_id,
            action,
            arguments,
            parsed,
            reason,
            token,
            serial,
            prompt_open,
        };
        let run = {
            let i = i.clone();
            async move { i.run_invoke(call, target, waiting_slot).await }
        };
        Ok(spawn_request(i, sender, request_id, serial, cancel, run))
    }

    async fn cancel(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        request_id: String,
    ) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let i = self.inner.clone();
        i.caller_with_app_id(&sender).await?;
        let serial = {
            let mut st = i.state.lock().unwrap();
            let Some(r) = st
                .peers
                .get_mut(&sender)
                .and_then(|p| p.requests.remove(&request_id))
            else {
                return Ok(ResponseDispatchNotifier::new(()).0);
            };
            let serial = (!r.cancel.is_cancelled()).then_some(r.serial);
            if serial.is_some() {
                i.withdraw_request(&mut st, &r);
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
                i.emit_finished(&sender, &request_id, &Outcome::other("cancelled"))
                    .await;
                let mut st = i.state.lock().unwrap();
                if let Some(p) = st.peers.get_mut(&sender)
                    && p.requests
                        .get(&request_id)
                        .is_some_and(|r| r.serial == serial)
                {
                    p.requests.remove(&request_id);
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
            if let Some(p) = st.peers.get_mut(&sender) {
                p.set_name_allowed = false;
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
        let sender = sender_of(&hdr)?;
        self.inner.ensure_peer(&sender).await;
        if let Some(p) = self.inner.state.lock().unwrap().peers.get_mut(&sender) {
            p.set_name_allowed = false;
        }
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
        add_request(&mut st, ":1.1", "r", &sandboxed, true);
        assert_eq!(
            [&sandboxed, &unsandboxed].map(|k| Inner::open_requests(&st, k, true)),
            [1, 0]
        );
    }
}
