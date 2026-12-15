use super::{BROKER, IFACE, PATH};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use verbs_broker::desktop::object_path_for;
use zbus::zvariant::OwnedValue;
use zbus::{Connection, fdo, interface};

#[derive(Default)]
pub struct ProviderState {
    pub actions: Mutex<String>,
    pub calls: Mutex<Vec<(String, String, String, HashMap<String, OwnedValue>)>>,
    pub result: Mutex<String>,
    pub release: tokio::sync::Notify,
}

pub struct FakeProvider {
    pub state: Arc<ProviderState>,
}

#[interface(name = "nz.blair.VerbsProvider1")]
impl FakeProvider {
    async fn list_actions(&self, options: HashMap<String, OwnedValue>) -> String {
        let _ = options;
        self.state.actions.lock().unwrap().clone()
    }

    async fn invoke(
        &self,
        call_id: String,
        action: String,
        arguments: String,
        context: HashMap<String, OwnedValue>,
    ) -> fdo::Result<String> {
        self.state.calls.lock().unwrap().push((call_id, action.clone(), arguments, context));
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
    let state = Arc::new(ProviderState::default());
    *state.actions.lock().unwrap() = actions.to_string();
    *state.result.lock().unwrap() = r#"{"content":[{"type":"text","text":"ok"}]}"#.to_string();
    let conn = zbus::connection::Builder::session()
        .unwrap()
        .serve_at(object_path_for(app_id), FakeProvider { state: state.clone() })
        .unwrap()
        .name(app_id.to_string())
        .unwrap()
        .build()
        .await
        .unwrap();
    Provider { conn, state }
}

impl Provider {
    pub async fn notify_changed(&self) {
        self.conn.call_method(Some(BROKER), PATH, Some(IFACE), "NotifyActionsChanged", &()).await.unwrap();
    }
}
