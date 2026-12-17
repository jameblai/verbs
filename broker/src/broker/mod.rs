mod connections;
mod exported;
mod interface;
mod lifecycle;
mod peers;
mod prompt_queue;
mod providers;
mod requests;
mod settings;
mod signals;

use crate::actions::Action;
use crate::desktop::{DesktopIndex, Paths};
use crate::prompt::Prompter;
use crate::store::{ClientKey, Store};
use exported::ExportedVerbs;
use interface::VerbsInterface;
use peers::Peer;
use prompt_queue::ClientPrompts;
use providers::RunningProvider;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use verbs_ui_protocol::SettingsUpdate;
use zbus::{Connection, fdo};

pub const BUS_NAME: &str = "nz.blair.Verbs";
pub const OBJECT_PATH: &str = "/nz/blair/Verbs";
pub const PROVIDER_INTERFACE: &str = "nz.blair.VerbsProvider1";
pub const INTERFACE_VERSION: u32 = 1;

pub const LIST_ACTIONS_TIMEOUT: Duration = Duration::from_secs(25);
pub const MAX_REASON_CHARS: usize = 256;
pub const MAX_WAITING_PROMPTS: usize = 8;
pub const MAX_OPEN_REQUESTS: usize = 64;
pub const MAX_OPEN_CONNECTION_REQUESTS: usize = 1;

pub struct Config {
    pub paths: Paths,
    pub state_dir: PathBuf,
    pub prompter: Arc<dyn Prompter>,
    /// After the user denies a prompt, the client's next prompt waits this long.
    pub deny_cooldown: Duration,
    pub desktop_rescan_interval: Duration,
    /// The `verbs-settings` program that `OpenSettings` starts.
    pub settings_helper: PathBuf,
}

struct State {
    index: Arc<DesktopIndex>,
    store: Store,
    peers: HashMap<String, Peer>,
    providers: HashMap<String, RunningProvider>,
    last_actions: HashMap<String, Arc<Vec<Action>>>,
    prompts_by_client: HashMap<ClientKey, ClientPrompts>,
    serial: u64,
    settings_window: Option<tokio::sync::mpsc::UnboundedSender<SettingsUpdate>>,
}

impl State {
    fn running(&self, app_id: &str) -> Option<&RunningProvider> {
        self.providers.get(app_id).filter(|r| r.listed)
    }
}

struct Inner {
    cfg: Config,
    conn: Connection,
    dbus: fdo::DBusProxy<'static>,
    state: Mutex<State>,
    shutdown: CancellationToken,
    provider_owner_change_lock: tokio::sync::Mutex<()>,
}

#[derive(Clone)]
pub struct Broker {
    inner: Arc<Inner>,
}

impl Broker {
    /// Starts the broker on `conn`: exports the interface, finds providers
    /// and takes the name `nz.blair.Verbs`.
    pub async fn start(conn: Connection, cfg: Config) -> zbus::Result<Broker> {
        let dbus = fdo::DBusProxy::new(&conn).await?;
        let owner_changes = dbus.receive_name_owner_changed().await?;
        let inner = Arc::new(Inner {
            conn: conn.clone(),
            dbus,
            state: Mutex::new(State {
                index: Arc::new(DesktopIndex::scan(&cfg.paths)),
                store: Store::load(&cfg.state_dir),
                peers: HashMap::new(),
                providers: HashMap::new(),
                last_actions: HashMap::new(),
                prompts_by_client: HashMap::new(),
                serial: 0,
                settings_window: None,
            }),
            shutdown: CancellationToken::new(),
            provider_owner_change_lock: tokio::sync::Mutex::new(()),
            cfg,
        });
        conn.object_server()
            .at(
                OBJECT_PATH,
                ExportedVerbs(VerbsInterface {
                    inner: inner.clone(),
                }),
            )
            .await?;
        inner.spawn_name_owner_watcher(owner_changes);
        let reply = conn
            .request_name_with_flags(BUS_NAME, fdo::RequestNameFlags::DoNotQueue.into())
            .await?;
        if reply != fdo::RequestNameReply::PrimaryOwner {
            inner.shutdown.cancel();
            return Err(zbus::Error::NameTaken);
        }
        inner.check_all_provider_owners().await;
        inner.spawn_desktop_rescanner();
        Ok(Broker { inner })
    }

    /// Releases the bus name and stops background work.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        let _ = self.inner.conn.release_name(BUS_NAME).await;
        let _ = self
            .inner
            .conn
            .object_server()
            .remove::<ExportedVerbs, _>(OBJECT_PATH)
            .await;
    }
}

fn access_denied(msg: &str) -> fdo::Error {
    fdo::Error::AccessDenied(msg.into())
}
