mod exported;
mod interface;
mod providers;
mod requests;
mod settings;

use crate::actions::Action;
use crate::desktop::{DesktopIndex, Paths};
use crate::identity::{self, Identity};
use crate::prompt::Prompter;
use crate::store::{ClientKey, Store};
use exported::ExportedVerbs;
use interface::VerbsInterface;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use verbs_ui_protocol::SettingsUpdate;
use zbus::names::BusName;
use zbus::object_server::SignalEmitter;
use zbus::{Connection, fdo};

pub const BUS_NAME: &str = "nz.blair.Verbs";
pub const OBJECT_PATH: &str = "/nz/blair/Verbs";
pub const PROVIDER_INTERFACE: &str = "nz.blair.VerbsProvider1";
pub const INTERFACE_VERSION: u32 = 1;

// Spec §4.3 and §10.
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

#[derive(Debug, Clone)]
struct Outcome {
    status: u32,
    results: Vec<(&'static str, String)>,
}

impl Outcome {
    fn success(key: &'static str, v: String) -> Outcome {
        Outcome {
            status: 0,
            results: vec![(key, v)],
        }
    }
    fn denied() -> Outcome {
        Outcome {
            status: 1,
            results: vec![],
        }
    }
    fn other(reason: &str) -> Outcome {
        Outcome {
            status: 2,
            results: vec![("reason", reason.to_string())],
        }
    }
    fn failed(msg: &str) -> Outcome {
        Outcome {
            status: 2,
            results: vec![("reason", "failed".into()), ("error_message", msg.into())],
        }
    }
}

struct Peer {
    identity: Identity,
    set_name: Option<String>,
    set_name_allowed: bool,
    requests: HashMap<String, OpenRequest>,
}

impl Peer {
    fn client(&self) -> ClientKey {
        match &self.set_name {
            Some(n) => ClientKey {
                app_id: n.clone(),
                sandboxed: false,
            },
            None => ClientKey {
                app_id: self.identity.app_id.clone(),
                sandboxed: self.identity.sandboxed(),
            },
        }
    }
}

struct OpenRequest {
    serial: u64,
    client: ClientKey,
    connection_request: bool,
    cancel: CancellationToken,
    prompt_open: Arc<AtomicBool>,
}

struct RunningProvider {
    unique: String,
    actions: Arc<Vec<Action>>,
    listed: bool,
    actions_replaced: Arc<tokio::sync::Notify>,
    owner_gone: CancellationToken,
    fetching: bool,
    fetch_again: bool,
}

struct ClientPrompts {
    call_prompt_turn: Arc<tokio::sync::Semaphore>,
    calls_waiting_for_prompt: usize,
    denial_cooldown_until: Option<Instant>,
    call_denials: u64,
}

impl Default for ClientPrompts {
    fn default() -> Self {
        ClientPrompts {
            call_prompt_turn: Arc::new(tokio::sync::Semaphore::new(1)),
            calls_waiting_for_prompt: 0,
            denial_cooldown_until: None,
            call_denials: 0,
        }
    }
}

struct State {
    index: Arc<DesktopIndex>,
    store: Store,
    peers: HashMap<String, Peer>,
    providers: HashMap<String, RunningProvider>,
    /// Each provider's last action list, kept after it exits.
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

impl Inner {
    async fn identify(&self, unique: &str) -> Identity {
        let Ok(name) = BusName::try_from(unique) else {
            return Identity::unknown();
        };
        let Ok(creds) = self.dbus.get_connection_credentials(name).await else {
            return Identity::unknown();
        };
        let index = self.state.lock().unwrap().index.clone();
        if let Some(fd) = creds.process_fd() {
            use std::os::fd::AsRawFd;
            return identity::identify_pidfd(&self.cfg.paths, &index, fd.as_raw_fd());
        }
        match creds.process_id() {
            Some(pid) => identity::identify_pid(&self.cfg.paths, &index, pid),
            None => Identity::unknown(),
        }
    }

    async fn ensure_peer(&self, sender: &str) {
        if self.state.lock().unwrap().peers.contains_key(sender) {
            return;
        }
        let identity = self.identify(sender).await;
        self.state
            .lock()
            .unwrap()
            .peers
            .entry(sender.to_string())
            .or_insert(Peer {
                identity,
                set_name: None,
                set_name_allowed: true,
                requests: HashMap::new(),
            });
    }

    async fn caller_with_app_id(&self, sender: &str) -> fdo::Result<ClientKey> {
        self.ensure_peer(sender).await;
        let mut st = self.state.lock().unwrap();
        let peer = st
            .peers
            .get_mut(sender)
            .ok_or_else(|| access_denied("unknown caller"))?;
        peer.set_name_allowed = false;
        let key = peer.client();
        if key.app_id.is_empty() {
            return Err(access_denied(
                "the caller has no app ID; unsandboxed callers can use SetName",
            ));
        }
        Ok(key)
    }

    fn peers_of(st: &State, key: &ClientKey) -> Vec<String> {
        st.peers
            .iter()
            .filter(|(_, p)| &p.client() == key)
            .map(|(u, _)| u.clone())
            .collect()
    }

    fn emitter_to(&self, dest: &str) -> Option<SignalEmitter<'static>> {
        let dest = BusName::try_from(dest.to_string()).ok()?;
        Some(
            SignalEmitter::new(&self.conn, OBJECT_PATH)
                .ok()?
                .set_destination(dest),
        )
    }

    async fn emit_finished(&self, dest: &str, request_id: &str, outcome: &Outcome) {
        let Some(e) = self.emitter_to(dest) else {
            return;
        };
        let results: HashMap<&str, zbus::zvariant::Value<'_>> = outcome
            .results
            .iter()
            .map(|(k, v)| (*k, v.as_str().into()))
            .collect();
        let _ = VerbsInterface::finished(&e, request_id, outcome.status, results).await;
    }

    async fn emit_actions_changed(&self, dests: &[String], app_id: &str) {
        for e in dests.iter().filter_map(|d| self.emitter_to(d)) {
            let _ = VerbsInterface::actions_changed(&e, app_id).await;
        }
    }

    async fn emit_connection_changed(&self, dests: &[String], app_id: &str, connected: bool) {
        for e in dests.iter().filter_map(|d| self.emitter_to(d)) {
            let _ = VerbsInterface::connection_changed(&e, app_id, connected).await;
        }
    }

    async fn finish_if_open(&self, sender: &str, request_id: &str, serial: u64, outcome: Outcome) {
        let still_open = {
            let mut st = self.state.lock().unwrap();
            match st.peers.get_mut(sender) {
                Some(p)
                    if p.requests
                        .get(request_id)
                        .is_some_and(|r| r.serial == serial && !r.cancel.is_cancelled()) =>
                {
                    p.requests.remove(request_id);
                    true
                }
                _ => false,
            }
        };
        if still_open {
            self.emit_finished(sender, request_id, &outcome).await;
        }
    }

    fn open_requests(st: &State, client: &ClientKey, connection_requests_only: bool) -> usize {
        st.peers
            .values()
            .flat_map(|p| p.requests.values())
            .filter(|r| &r.client == client && (!connection_requests_only || r.connection_request))
            .count()
    }

    fn peer_left(&self, unique: &str) {
        let mut st = self.state.lock().unwrap();
        let Some(p) = st.peers.remove(unique) else {
            return;
        };
        for r in p.requests.values() {
            self.withdraw_request(&mut st, r);
        }
    }

    fn withdraw_request(&self, st: &mut State, r: &OpenRequest) {
        r.cancel.cancel();
        if r.prompt_open.load(Ordering::SeqCst) {
            self.start_denial_cooldown_locked(st, &r.client);
        }
    }

    async fn wait_out_denial_cooldown(&self, client: &ClientKey) {
        let until = self
            .state
            .lock()
            .unwrap()
            .prompts_by_client
            .get(client)
            .and_then(|c| c.denial_cooldown_until);
        if let Some(until) = until {
            tokio::time::sleep_until(until.into()).await;
        }
    }

    fn start_denial_cooldown(&self, client: &ClientKey) {
        self.start_denial_cooldown_locked(&mut self.state.lock().unwrap(), client);
    }

    fn start_denial_cooldown_locked(&self, st: &mut State, client: &ClientKey) {
        st.prompts_by_client
            .entry(client.clone())
            .or_default()
            .denial_cooldown_until = Some(Instant::now() + self.cfg.deny_cooldown);
    }

    fn display_name(&self, app_id: &str) -> String {
        self.state.lock().unwrap().index.display_name(app_id)
    }

    fn app_id_if_name_shared(&self, app_id: &str) -> Option<String> {
        let shared = self.state.lock().unwrap().index.shares_name(app_id);
        shared.then(|| app_id.to_string())
    }

    fn icon(&self, app_id: &str) -> Option<String> {
        self.state.lock().unwrap().index.icon(app_id)
    }
}
