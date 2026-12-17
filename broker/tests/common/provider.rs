use super::{BROKER, IFACE, PATH};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::watch;
use verbs_broker::bus_name::object_path_for;
use zbus::message::Header;
use zbus::zvariant::OwnedValue;
use zbus::{Connection, fdo, interface};

pub const OK_RESULT: &str = r#"{"content":[{"type":"text","text":"ok"}]}"#;

#[derive(Debug, Clone)]
pub struct ProviderCall {
    pub call_id: String,
    pub action: String,
    pub arguments: String,
    pub context: HashMap<String, OwnedValue>,
    pub destination: String,
}

pub struct ProviderState {
    pub actions: Mutex<String>,
    pub list_actions_open: watch::Sender<bool>,
    pub list_actions_fails: AtomicBool,
    pub list_actions_calls: AtomicUsize,
    pub list_actions_destinations: Mutex<Vec<String>>,
    pub calls: Mutex<Vec<ProviderCall>>,
    pub result: Mutex<String>,
    pub release: tokio::sync::Notify,
}

pub struct FakeProvider {
    pub state: Arc<ProviderState>,
}

fn destination(hdr: &Header<'_>) -> String {
    hdr.destination().map(|d| d.to_string()).unwrap_or_default()
}

#[interface(name = "nz.blair.VerbsProvider1")]
impl FakeProvider {
    async fn list_actions(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        options: HashMap<String, OwnedValue>,
    ) -> fdo::Result<String> {
        let _ = options;
        self.state.list_actions_calls.fetch_add(1, Ordering::SeqCst);
        self.state
            .list_actions_destinations
            .lock()
            .unwrap()
            .push(destination(&hdr));
        let actions = self.state.actions.lock().unwrap().clone();
        let _ = self
            .state
            .list_actions_open
            .subscribe()
            .wait_for(|open| *open)
            .await;
        if self.state.list_actions_fails.load(Ordering::SeqCst) {
            return Err(fdo::Error::Failed("cannot list".into()));
        }
        Ok(actions)
    }

    async fn invoke(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        call_id: String,
        action: String,
        arguments: String,
        context: HashMap<String, OwnedValue>,
    ) -> fdo::Result<String> {
        let call = ProviderCall {
            call_id,
            action: action.clone(),
            arguments,
            context,
            destination: destination(&hdr),
        };
        self.state.calls.lock().unwrap().push(call);
        if action == "slow" {
            self.state.release.notified().await;
        }
        if action == "fail" {
            return Err(fdo::Error::Failed("nope".into()));
        }
        Ok(self.state.result.lock().unwrap().clone())
    }

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        1
    }
}

pub struct Provider {
    pub conn: Connection,
    pub state: Arc<ProviderState>,
}

pub async fn start_provider(app_id: &str, actions: &str) -> Provider {
    start(app_id, actions, true).await
}

/// Starts a provider whose `ListActions` replies only after [`Provider::release_list_actions`].
pub async fn start_provider_holding_list_actions(app_id: &str, actions: &str) -> Provider {
    start(app_id, actions, false).await
}

async fn start(app_id: &str, actions: &str, list_actions_open: bool) -> Provider {
    let state = Arc::new(ProviderState {
        actions: Mutex::new(actions.to_string()),
        list_actions_open: watch::channel(list_actions_open).0,
        list_actions_fails: AtomicBool::new(false),
        list_actions_calls: AtomicUsize::new(0),
        list_actions_destinations: Mutex::default(),
        calls: Mutex::default(),
        result: Mutex::new(OK_RESULT.to_string()),
        release: tokio::sync::Notify::new(),
    });
    let conn = zbus::connection::Builder::session()
        .unwrap()
        .serve_at(
            object_path_for(app_id),
            FakeProvider {
                state: state.clone(),
            },
        )
        .unwrap()
        .name(app_id.to_string())
        .unwrap()
        .allow_name_replacements(true)
        .replace_existing_names(true)
        .build()
        .await
        .unwrap();
    Provider { conn, state }
}

impl Provider {
    pub fn unique_name(&self) -> String {
        self.conn.unique_name().unwrap().to_string()
    }

    pub async fn notify_changed(&self) {
        self.conn
            .call_method(Some(BROKER), PATH, Some(IFACE), "NotifyActionsChanged", &())
            .await
            .unwrap();
    }

    pub async fn set_actions(&self, actions: &str) {
        *self.state.actions.lock().unwrap() = actions.to_string();
        self.notify_changed().await;
    }

    pub fn release_list_actions(&self) {
        self.state.list_actions_open.send_replace(true);
    }

    pub fn calls(&self) -> Vec<ProviderCall> {
        self.state.calls.lock().unwrap().clone()
    }

    pub fn list_actions_calls(&self) -> usize {
        self.state.list_actions_calls.load(Ordering::SeqCst)
    }
}
