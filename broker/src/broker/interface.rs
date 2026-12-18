use super::lifecycle::{Outcome, Reason, RequestKind, start_request};
use super::prompt_queue::WaitingForPromptSlot;
use super::requests::{InvokeCall, InvokeTarget};
use super::{INTERFACE_VERSION, Inner, MAX_REASON_CHARS, State, access_denied};
use crate::actions::Level;
use crate::bus_name::is_valid_bus_name;
use crate::identity::Kind;
use crate::json;
use std::collections::HashMap;
use std::sync::Arc;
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

struct PreparedInvoke {
    target: Option<InvokeTarget>,
    prompt_arguments: Vec<(String, String)>,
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
        match peer.identity.kind {
            Kind::Host => {}
            Kind::Flatpak if peer.identity.app_id == app_id => {}
            Kind::Flatpak => {
                return Err(access_denied(
                    "a sandboxed caller can only pass its own app ID to SetName",
                ));
            }
            Kind::OtherSandbox | Kind::Unknown => {
                return Err(access_denied(
                    "SetName is only for unsandboxed and Flatpak callers",
                ));
            }
        }
        if !peer.set_name_allowed {
            return Err(access_denied(
                "SetName must be the first method, called at most once",
            ));
        }
        if peer.identity.kind == Kind::Host {
            if !is_valid_bus_name(&app_id) || inner.cfg.paths.is_installed_flatpak(&app_id) {
                return Err(fdo::Error::InvalidArgs(
                    "not a valid app ID for this caller".into(),
                ));
            }
            peer.set_name = Some(app_id);
        }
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
        let prompt_arguments = json::check_arguments(&arguments);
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
            let prompt_arguments = prompt_arguments
                .map_err(|e| fdo::Error::InvalidArgs(format!("invalid arguments: {e}")))?;
            let (reason, activation_token) = (reason?, activation_token?);
            let mut waiting_slot = None;
            if target
                .as_ref()
                .is_some_and(|t| t.action.level == Level::Always)
            {
                waiting_slot = Some(inner.reserve_prompt_slot(st, &key)?);
            }
            Ok(PreparedInvoke {
                target,
                prompt_arguments,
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
                prompt_arguments: prepared.prompt_arguments,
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
