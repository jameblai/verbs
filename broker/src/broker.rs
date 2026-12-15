//! The broker: `nz.blair.Verbs1` on `nz.blair.Verbs` at `/nz/blair/Verbs`.

use crate::actions::{Action, Level, parse_action_list};
use crate::desktop::{DesktopIndex, Paths, is_valid_bus_name, object_path_for};
use crate::identity::{self, Identity, Kind};
use crate::json::{self, Node, Value as JValue};
use crate::prompt::{
    Answer, CallPrompt, ChooserPrompt, Choice, ConnectionPrompt, NotRunningPrompt, PromptArgument, Prompter, ProviderChoice,
};
use crate::store::{ClientKey, Store, StoredConnection};
use futures_util::StreamExt;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use zbus::fdo;
use zbus::message::Header;
use zbus::names::BusName;
use zbus::object_server::{ResponseDispatchNotifier, SignalEmitter};
use zbus::zvariant::{OwnedValue, Value};
use zbus::{Connection, interface};

pub const BUS_NAME: &str = "nz.blair.Verbs";
pub const OBJECT_PATH: &str = "/nz/blair/Verbs";
pub const INTERFACE: &str = "nz.blair.Verbs1";
pub const PROVIDER_INTERFACE: &str = "nz.blair.VerbsProvider1";
pub const INTERFACE_VERSION: u32 = 1;

/// Limits from spec Section 10.
pub const MAX_REASON_CHARS: usize = 256;
pub const MAX_WAITING_PROMPTS: usize = 8;
pub const MAX_OPEN_REQUESTS: usize = 64;
pub const MAX_OPEN_CONNECTION_REQUESTS: usize = 1;
/// How long the broker waits for a provider's `ListActions` (spec 4.3).
pub const LIST_ACTIONS_TIMEOUT: Duration = Duration::from_secs(25);

pub struct Config {
    pub paths: Paths,
    /// Directory of `connections.json`.
    pub state_dir: PathBuf,
    pub prompter: Arc<dyn Prompter>,
    /// After the user denies a prompt, the client's next prompt waits this
    /// long (spec Section 8, rate limit).
    pub deny_cooldown: Duration,
    /// How often desktop files are checked for changes.
    pub rescan_interval: Duration,
}

/// Status and results of a finished request (spec Section 9.2).
#[derive(Debug, Clone)]
struct Outcome {
    status: u32,
    results: Vec<(&'static str, String)>,
}

impl Outcome {
    fn success(key: &'static str, v: String) -> Outcome {
        Outcome { status: 0, results: vec![(key, v)] }
    }
    fn denied() -> Outcome {
        Outcome { status: 1, results: vec![] }
    }
    fn other(reason: &str) -> Outcome {
        Outcome { status: 2, results: vec![("reason", reason.to_string())] }
    }
    fn other_msg(reason: &str, msg: impl Into<String>) -> Outcome {
        Outcome { status: 2, results: vec![("reason", reason.to_string()), ("error_message", msg.into())] }
    }
}

struct Peer {
    identity: Identity,
    set_name: Option<String>,
    /// A method other than SetName (and the exempt ones) was called.
    called_other: bool,
    requests: HashMap<String, OpenRequest>,
}

impl Peer {
    fn client(&self) -> ClientKey {
        match &self.set_name {
            Some(n) => ClientKey { app_id: n.clone(), sandboxed: false },
            None => ClientKey { app_id: self.identity.app_id.clone(), sandboxed: self.identity.sandboxed() },
        }
    }
}

struct OpenRequest {
    serial: u64,
    client_app_id: String,
    connection_request: bool,
    cancel: CancellationToken,
}

struct RunningProvider {
    unique: String,
    actions: Arc<Vec<Action>>,
    /// Cancelled when this owner leaves the bus or stops being the provider.
    gone: CancellationToken,
    fetch: u64,
}

/// Per-client (per app ID, spec Section 9.1) prompt state.
struct ClientPrompts {
    /// One call prompt at a time, in order (spec Section 8.3).
    turn: Arc<tokio::sync::Semaphore>,
    /// Calls waiting for a prompt, including the one shown.
    waiting: usize,
    quiet_until: Option<Instant>,
}

impl Default for ClientPrompts {
    fn default() -> Self {
        ClientPrompts { turn: Arc::new(tokio::sync::Semaphore::new(1)), waiting: 0, quiet_until: None }
    }
}

struct State {
    index: Arc<DesktopIndex>,
    store: Store,
    peers: HashMap<String, Peer>,
    providers: HashMap<String, RunningProvider>,
    prompts: HashMap<String, ClientPrompts>,
    serial: u64,
}

struct Inner {
    cfg: Config,
    conn: Connection,
    dbus: fdo::DBusProxy<'static>,
    state: Mutex<State>,
    shutdown: CancellationToken,
    /// Serialises provider ownership changes.
    provider_events: tokio::sync::Mutex<()>,
}

/// A running broker.
#[derive(Clone)]
pub struct Broker {
    inner: Arc<Inner>,
}

fn access_denied(msg: &str) -> fdo::Error {
    fdo::Error::AccessDenied(msg.into())
}

fn sender_of(hdr: &Header<'_>) -> fdo::Result<String> {
    hdr.sender().map(|s| s.to_string()).ok_or_else(|| access_denied("no sender"))
}

/// Reads an optional string option; a known key with the wrong type is an
/// error.
fn opt_string(options: &HashMap<String, OwnedValue>, key: &str) -> fdo::Result<Option<String>> {
    match options.get(key) {
        None => Ok(None),
        Some(v) => match &**v {
            Value::Str(s) => Ok(Some(s.to_string())),
            _ => Err(fdo::Error::InvalidArgs(format!("option {key} must be a string"))),
        },
    }
}

fn reason_option(options: &HashMap<String, OwnedValue>) -> fdo::Result<Option<String>> {
    let r = opt_string(options, "reason")?;
    if r.as_ref().is_some_and(|r| r.chars().count() > MAX_REASON_CHARS) {
        return Err(fdo::Error::InvalidArgs("reason is longer than 256 characters".into()));
    }
    Ok(r)
}

fn ov<'a>(v: impl Into<Value<'a>>) -> OwnedValue {
    v.into().try_to_owned().expect("plain values convert")
}

impl Broker {
    /// Starts the broker on `conn`: exports the interface, finds providers
    /// and takes the name `nz.blair.Verbs`.
    pub async fn start(conn: Connection, cfg: Config) -> zbus::Result<Broker> {
        let dbus = fdo::DBusProxy::new(&conn).await?;
        let owner_changes = dbus.receive_name_owner_changed().await?;
        let index = Arc::new(DesktopIndex::scan(&cfg.paths));
        let store = Store::load(&cfg.state_dir);
        let inner = Arc::new(Inner {
            conn: conn.clone(),
            dbus,
            state: Mutex::new(State {
                index,
                store,
                peers: HashMap::new(),
                providers: HashMap::new(),
                prompts: HashMap::new(),
                serial: 0,
            }),
            shutdown: CancellationToken::new(),
            provider_events: tokio::sync::Mutex::new(()),
            cfg,
        });
        conn.object_server().at(OBJECT_PATH, ExportedVerbs(VerbsInterface { inner: inner.clone() })).await?;

        // Bus name changes: providers appearing and leaving, peers leaving.
        let i = inner.clone();
        tokio::spawn(async move {
            let mut stream = owner_changes;
            loop {
                let sig = tokio::select! {
                    _ = i.shutdown.cancelled() => break,
                    s = stream.next() => match s { Some(s) => s, None => break },
                };
                let Ok(args) = sig.args() else { continue };
                let name = args.name().to_string();
                let new_owner = args.new_owner().as_ref().map(|u| u.to_string());
                if name.starts_with(':') {
                    if new_owner.is_none() {
                        i.peer_left(&name);
                    }
                    continue;
                }
                let is_provider = i.state.lock().unwrap().index.provider(&name).is_some();
                if is_provider {
                    i.provider_owner_changed(&name, new_owner).await;
                }
            }
        });

        // Providers already running.
        let names: Vec<String> = inner.state.lock().unwrap().index.providers().iter().map(|e| e.id.clone()).collect();
        for name in names {
            inner.check_provider_owner(&name).await;
        }

        // Desktop file changes.
        let i = inner.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = i.shutdown.cancelled() => break,
                    _ = tokio::time::sleep(i.cfg.rescan_interval) => {}
                }
                i.rescan_if_stale().await;
            }
        });

        let reply = conn
            .request_name_with_flags(BUS_NAME, zbus::fdo::RequestNameFlags::DoNotQueue.into())
            .await?;
        if reply != zbus::fdo::RequestNameReply::PrimaryOwner {
            inner.shutdown.cancel();
            return Err(zbus::Error::NameTaken);
        }
        Ok(Broker { inner })
    }

    /// Releases the bus name and stops background work.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        let _ = self.inner.conn.release_name(BUS_NAME).await;
        let _ = self.inner.conn.object_server().remove::<ExportedVerbs, _>(OBJECT_PATH).await;
    }

    pub fn connection(&self) -> &Connection {
        &self.inner.conn
    }
}

impl Inner {
    fn next_serial(st: &mut State) -> u64 {
        st.serial += 1;
        st.serial
    }

    /// Identifies the process behind a unique bus name (spec Section 3).
    async fn identify(&self, unique: &str) -> Identity {
        let Ok(name) = BusName::try_from(unique) else { return Identity::unknown() };
        let Ok(creds) = self.dbus.get_connection_credentials(name).await else { return Identity::unknown() };
        let index = self.state.lock().unwrap().index.clone();
        if let Some(fd) = creds.process_fd() {
            use std::os::fd::AsRawFd;
            let raw = fd.as_raw_fd();
            let Some(pid) = identity::pid_from_pidfd(raw) else { return Identity::unknown() };
            let id = identity::identify_pid(&self.cfg.paths, &index, pid);
            // The PID could have been reused if the process exited meanwhile.
            if !identity::pidfd_alive(raw) {
                return Identity::unknown();
            }
            return id;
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
        self.state.lock().unwrap().peers.entry(sender.to_string()).or_insert(Peer {
            identity,
            set_name: None,
            called_other: false,
            requests: HashMap::new(),
        });
    }

    /// Entry check for every method except SetName and NotifyActionsChanged:
    /// marks that a method was called and rejects an empty app ID.
    async fn enter(&self, sender: &str) -> fdo::Result<ClientKey> {
        self.ensure_peer(sender).await;
        let mut st = self.state.lock().unwrap();
        let peer = st.peers.get_mut(sender).ok_or_else(|| access_denied("unknown caller"))?;
        peer.called_other = true;
        let key = peer.client();
        if key.app_id.is_empty() {
            return Err(access_denied("the caller has no app ID; unsandboxed callers can use SetName"));
        }
        Ok(key)
    }

    fn peers_of(st: &State, key: &ClientKey) -> Vec<String> {
        st.peers.iter().filter(|(_, p)| &p.client() == key).map(|(u, _)| u.clone()).collect()
    }

    // ---- Signals --------------------------------------------------------

    async fn emit_finished(&self, dest: &str, request_id: &str, outcome: &Outcome) {
        let Ok(e) = SignalEmitter::new(&self.conn, OBJECT_PATH) else { return };
        let Ok(d) = BusName::try_from(dest.to_string()) else { return };
        let e = e.set_destination(d);
        let results: HashMap<&str, Value<'_>> = outcome.results.iter().map(|(k, v)| (*k, Value::from(v.as_str()))).collect();
        let _ = VerbsInterface::finished(&e, request_id, outcome.status, results).await;
    }

    async fn emit_actions_changed(&self, dests: &[String], app_id: &str) {
        for d in dests {
            let Ok(e) = SignalEmitter::new(&self.conn, OBJECT_PATH) else { return };
            let Ok(n) = BusName::try_from(d.clone()) else { continue };
            let _ = VerbsInterface::actions_changed(&e.set_destination(n), app_id).await;
        }
    }

    async fn emit_connection_changed(&self, dests: &[String], app_id: &str, connected: bool) {
        for d in dests {
            let Ok(e) = SignalEmitter::new(&self.conn, OBJECT_PATH) else { return };
            let Ok(n) = BusName::try_from(d.clone()) else { continue };
            let _ = VerbsInterface::connection_changed(&e.set_destination(n), app_id, connected).await;
        }
    }

    // ---- Requests -------------------------------------------------------

    /// Ends an open request with `Finished`, unless it was already ended
    /// (cancelled, or its connection left the bus).
    async fn finish(&self, sender: &str, request_id: &str, serial: u64, outcome: Outcome) {
        let still_open = {
            let mut st = self.state.lock().unwrap();
            match st.peers.get_mut(sender) {
                Some(p) if p.requests.get(request_id).is_some_and(|r| r.serial == serial) => {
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

    fn open_requests(st: &State, app_id: &str, connection_requests_only: bool) -> usize {
        st.peers
            .values()
            .flat_map(|p| p.requests.values())
            .filter(|r| r.client_app_id == app_id && (!connection_requests_only || r.connection_request))
            .count()
    }

    fn peer_left(&self, unique: &str) {
        let mut st = self.state.lock().unwrap();
        // Waiting and queued prompts are discarded; forwarded calls run on
        // and their results are dropped (spec Section 9.5).
        if let Some(p) = st.peers.remove(unique) {
            for r in p.requests.values() {
                r.cancel.cancel();
            }
        }
    }

    /// Waits for the client's prompt cool-down after a denial.
    async fn quiet_period(&self, app_id: &str) {
        let until = self.state.lock().unwrap().prompts.get(app_id).and_then(|c| c.quiet_until);
        if let Some(until) = until {
            tokio::time::sleep_until(until.into()).await;
        }
    }

    fn note_denied(&self, app_id: &str) {
        let mut st = self.state.lock().unwrap();
        st.prompts.entry(app_id.to_string()).or_default().quiet_until = Some(Instant::now() + self.cfg.deny_cooldown);
    }

    // ---- Providers ------------------------------------------------------

    async fn check_provider_owner(self: &Arc<Self>, name: &str) {
        let owner = match zbus::names::BusName::try_from(name) {
            Ok(n) => self.dbus.get_name_owner(n).await.ok().map(|o| o.to_string()),
            Err(_) => None,
        };
        self.provider_owner_changed(name, owner).await;
    }

    /// Handles a provider name gaining, losing or changing its owner
    /// (spec Section 4.2).
    async fn provider_owner_changed(self: &Arc<Self>, name: &str, new_owner: Option<String>) {
        let _serial = self.provider_events.lock().await;
        let old = self.state.lock().unwrap().providers.remove(name);
        if let Some(old) = old {
            old.gone.cancel();
            self.actions_replaced(name, &old.actions, &[]).await;
        }
        let Some(unique) = new_owner else { return };
        let id = self.identify(&unique).await;
        let accept = match id.kind {
            Kind::Flatpak => id.app_id == name,
            Kind::Host => !self.cfg.paths.is_installed_flatpak(name),
            Kind::OtherSandbox | Kind::Unknown => false,
        };
        if !accept {
            return;
        }
        {
            let mut st = self.state.lock().unwrap();
            if st.index.provider(name).is_none() {
                return;
            }
            st.providers.insert(
                name.to_string(),
                RunningProvider { unique, actions: Arc::new(Vec::new()), gone: CancellationToken::new(), fetch: 0 },
            );
        }
        self.spawn_fetch(name);
    }

    fn spawn_fetch(self: &Arc<Self>, name: &str) {
        let me = self.clone();
        let name = name.to_string();
        tokio::spawn(async move { me.fetch_actions(&name).await });
    }

    /// Fetches a provider's action list (spec Section 4.3).
    async fn fetch_actions(&self, name: &str) {
        let (unique, fetch) = {
            let mut st = self.state.lock().unwrap();
            let Some(r) = st.providers.get_mut(name) else { return };
            r.fetch += 1;
            (r.unique.clone(), r.fetch)
        };
        let path = object_path_for(name);
        let opts: HashMap<&str, Value<'_>> = HashMap::new();
        let body = (opts,);
        let call = self.conn.call_method(Some(unique.as_str()), path.as_str(), Some(PROVIDER_INTERFACE), "ListActions", &body);
        let actions = match tokio::time::timeout(LIST_ACTIONS_TIMEOUT, call).await {
            Ok(Ok(reply)) => reply.body().deserialize::<String>().map(|s| parse_action_list(&s)).unwrap_or_default(),
            _ => Vec::new(),
        };
        let new = Arc::new(actions);
        let old = {
            let mut st = self.state.lock().unwrap();
            let Some(r) = st.providers.get_mut(name) else { return };
            if r.unique != unique || r.fetch != fetch {
                return;
            }
            std::mem::replace(&mut r.actions, new.clone())
        };
        self.actions_replaced(name, &old, &new).await;
    }

    /// Sends `ActionsChanged` to clients whose visible actions changed.
    async fn actions_replaced(&self, name: &str, old: &[Action], new: &[Action]) {
        let dests: Vec<String> = {
            let st = self.state.lock().unwrap();
            st.store
                .connections
                .iter()
                .filter(|c| c.provider_app_id == name)
                .filter(|c| {
                    let a: Vec<(&str, Level, &str)> = c.visible(old).iter().map(|x| (x.name.as_str(), x.level, x.raw.as_str())).collect();
                    let b: Vec<(&str, Level, &str)> = c.visible(new).iter().map(|x| (x.name.as_str(), x.level, x.raw.as_str())).collect();
                    a != b
                })
                .flat_map(|c| Self::peers_of(&st, &c.client()))
                .collect()
        };
        self.emit_actions_changed(&dests, name).await;
    }

    async fn rescan_if_stale(self: &Arc<Self>) {
        let stale = self.state.lock().unwrap().index.is_stale(&self.cfg.paths);
        if !stale {
            return;
        }
        let new = Arc::new(DesktopIndex::scan(&self.cfg.paths));
        let (added, removed) = {
            let mut st = self.state.lock().unwrap();
            let old = std::mem::replace(&mut st.index, new.clone());
            let added: Vec<String> = new.providers().iter().filter(|e| old.provider(&e.id).is_none()).map(|e| e.id.clone()).collect();
            let removed: Vec<String> = old.providers().iter().filter(|e| new.provider(&e.id).is_none()).map(|e| e.id.clone()).collect();
            (added, removed)
        };
        for name in removed {
            self.provider_owner_changed(&name, None).await;
        }
        for name in added {
            self.check_provider_owner(&name).await;
        }
    }

    /// Display name for prompts: desktop file name, else the app ID.
    fn display_name(&self, app_id: &str) -> String {
        self.state.lock().unwrap().index.display_name(app_id)
    }
}

// ---- The D-Bus interface ------------------------------------------------

pub struct VerbsInterface {
    inner: Arc<Inner>,
}

/// Exports [`VerbsInterface`] with corrected introspection.
///
/// `RequestConnection`, `Invoke` and `Cancel` return a
/// `ResponseDispatchNotifier` so that `Finished` is only sent after the
/// method reply (spec Section 9.1). The `interface` macro lists that return
/// value as an output argument with an empty signature; this wrapper drops
/// it, so the introspection data matches spec/dbus/nz.blair.Verbs1.xml.
/// zbus calls `Interface` an unstable API, hence the `~5.19` pin.
struct ExportedVerbs(VerbsInterface);

#[async_trait::async_trait]
impl zbus::object_server::Interface for ExportedVerbs {
    fn name() -> zbus::names::InterfaceName<'static> {
        <VerbsInterface as zbus::object_server::Interface>::name()
    }

    fn spawn_tasks_for_methods(&self) -> bool {
        self.0.spawn_tasks_for_methods()
    }

    async fn get(
        &self,
        property_name: &str,
        server: &zbus::ObjectServer,
        connection: &Connection,
        header: Option<&Header<'_>>,
        emitter: &SignalEmitter<'_>,
    ) -> Option<fdo::Result<OwnedValue>> {
        self.0.get(property_name, server, connection, header, emitter).await
    }

    async fn get_all(
        &self,
        server: &zbus::ObjectServer,
        connection: &Connection,
        header: Option<&Header<'_>>,
        emitter: &SignalEmitter<'_>,
    ) -> fdo::Result<HashMap<String, OwnedValue>> {
        self.0.get_all(server, connection, header, emitter).await
    }

    fn set<'call>(
        &'call self,
        property_name: &'call str,
        value: &'call Value<'_>,
        server: &'call zbus::ObjectServer,
        connection: &'call Connection,
        header: Option<&'call Header<'_>>,
        emitter: &'call SignalEmitter<'_>,
    ) -> zbus::object_server::DispatchResult2<'call> {
        self.0.set(property_name, value, server, connection, header, emitter)
    }

    async fn set_mut(
        &mut self,
        property_name: &str,
        value: &Value<'_>,
        server: &zbus::ObjectServer,
        connection: &Connection,
        header: Option<&Header<'_>>,
        emitter: &SignalEmitter<'_>,
    ) -> Option<fdo::Result<()>> {
        self.0.set_mut(property_name, value, server, connection, header, emitter).await
    }

    fn call<'call>(
        &'call self,
        server: &'call zbus::ObjectServer,
        connection: &'call Connection,
        msg: &'call zbus::Message,
        name: zbus::names::MemberName<'call>,
    ) -> zbus::object_server::DispatchResult2<'call> {
        self.0.call(server, connection, msg, name)
    }

    fn call_mut<'call>(
        &'call mut self,
        server: &'call zbus::ObjectServer,
        connection: &'call Connection,
        msg: &'call zbus::Message,
        name: zbus::names::MemberName<'call>,
    ) -> zbus::object_server::DispatchResult2<'call> {
        self.0.call_mut(server, connection, msg, name)
    }

    fn introspect_to_writer(&self, writer: &mut dyn std::fmt::Write, level: usize) {
        let mut xml = String::new();
        self.0.introspect_to_writer(&mut xml, level);
        for line in xml.split_inclusive('\n') {
            if line.trim() != r#"<arg type="" direction="out"/>"# {
                let _ = writer.write_str(line);
            }
        }
    }
}

#[interface(name = "nz.blair.Verbs1")]
impl VerbsInterface {
    async fn set_name(&self, #[zbus(header)] hdr: Header<'_>, app_id: String) -> fdo::Result<()> {
        let sender = sender_of(&hdr)?;
        let i = &self.inner;
        i.ensure_peer(&sender).await;
        let mut st = i.state.lock().unwrap();
        let peer = st.peers.get_mut(&sender).ok_or_else(|| access_denied("unknown caller"))?;
        if !peer.identity.may_set_name() {
            return Err(access_denied("SetName is only for unsandboxed callers"));
        }
        // SPEC-QUESTION: a second SetName is not one of the listed failure
        // cases but breaks "at most once"; it fails with AccessDenied, like
        // SetName after another method.
        if peer.called_other || peer.set_name.is_some() {
            return Err(access_denied("SetName must be the first method, called at most once"));
        }
        if !is_valid_bus_name(&app_id) || i.cfg.paths.is_installed_flatpak(&app_id) {
            return Err(fdo::Error::InvalidArgs("not a valid app ID for this caller".into()));
        }
        peer.set_name = Some(app_id);
        Ok(())
    }

    #[zbus(out_args("apps"))]
    async fn list_apps(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        options: HashMap<String, OwnedValue>,
    ) -> fdo::Result<Vec<(String, HashMap<String, OwnedValue>)>> {
        let _ = options;
        let sender = sender_of(&hdr)?;
        let key = self.inner.enter(&sender).await?;
        let st = self.inner.state.lock().unwrap();
        let mut out = Vec::new();
        for e in st.index.providers() {
            let mut d: HashMap<String, OwnedValue> = HashMap::new();
            d.insert("name".into(), ov(e.name.clone().unwrap_or_else(|| e.id.clone())));
            if let Some(icon) = &e.icon {
                d.insert("icon".into(), ov(icon.clone()));
            }
            let conn = st.store.get(&key, &e.id);
            d.insert("connected".into(), ov(conn.is_some()));
            if !key.sandboxed || conn.is_some() {
                let running = st.providers.get(&e.id);
                // SPEC-QUESTION: "pending" is only defined against a stored
                // connection; for a provider the client is not connected
                // to, it is reported as false.
                let pending = match (running, conn) {
                    (Some(r), Some(c)) => c.pending(&r.actions),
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
        options: HashMap<String, OwnedValue>,
    ) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let i = self.inner.clone();
        let key = i.enter(&sender).await?;
        let reason = reason_option(&options)?;
        let _activation_token = opt_string(&options, "activation_token")?;
        let (serial, cancel) = {
            let mut st = i.state.lock().unwrap();
            let serial = Inner::next_serial(&mut st);
            if !st.peers.contains_key(&sender) {
                return Err(access_denied("unknown caller"));
            }
            if st.peers[&sender].requests.contains_key(&request_id) {
                return Err(fdo::Error::InvalidArgs("request ID already in use".into()));
            }
            if Inner::open_requests(&st, &key.app_id, true) >= MAX_OPEN_CONNECTION_REQUESTS {
                return Err(fdo::Error::LimitsExceeded("a connection request is already open".into()));
            }
            let cancel = CancellationToken::new();
            st.peers.get_mut(&sender).unwrap().requests.insert(
                request_id.clone(),
                OpenRequest { serial, client_app_id: key.app_id.clone(), connection_request: true, cancel: cancel.clone() },
            );
            (serial, cancel)
        };
        let (reply, sent) = ResponseDispatchNotifier::new(());
        tokio::spawn(async move {
            sent.await;
            let outcome = tokio::select! {
                _ = cancel.cancelled() => return,
                o = i.run_connection(&key, &app_id, reason) => o,
            };
            i.finish(&sender, &request_id, serial, outcome).await;
        });
        Ok(reply)
    }

    async fn disconnect(&self, #[zbus(header)] hdr: Header<'_>, app_id: String) -> fdo::Result<()> {
        let sender = sender_of(&hdr)?;
        let i = &self.inner;
        let key = i.enter(&sender).await?;
        let dests = {
            let mut st = i.state.lock().unwrap();
            if !st.store.remove(&key, &app_id) {
                return Ok(());
            }
            if let Err(e) = st.store.save() {
                eprintln!("verbs-broker: cannot save connections: {e}");
            }
            Inner::peers_of(&st, &key)
        };
        i.emit_connection_changed(&dests, &app_id, false).await;
        Ok(())
    }

    #[zbus(out_args("actions"))]
    async fn list_actions(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        app_id: String,
        options: HashMap<String, OwnedValue>,
    ) -> fdo::Result<String> {
        let _ = options;
        let sender = sender_of(&hdr)?;
        let key = self.inner.enter(&sender).await?;
        let st = self.inner.state.lock().unwrap();
        let conn = st.store.get(&key, &app_id).ok_or_else(|| access_denied("not connected"))?;
        let Some(running) = st.providers.get(&app_id) else { return Ok("[]".into()) };
        let raws: Vec<&str> = conn.visible(&running.actions).iter().map(|a| a.raw.as_str()).collect();
        Ok(format!("[{}]", raws.join(",")))
    }

    async fn invoke(
        &self,
        #[zbus(header)] hdr: Header<'_>,
        request_id: String,
        app_id: String,
        action: String,
        arguments: String,
        options: HashMap<String, OwnedValue>,
    ) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let i = self.inner.clone();
        let key = i.enter(&sender).await?;
        let parsed = json::check_arguments(&arguments);
        let (serial, cancel, target, guard) = {
            let mut st = i.state.lock().unwrap();
            if !st.peers.contains_key(&sender) {
                return Err(access_denied("unknown caller"));
            }
            if st.peers[&sender].requests.contains_key(&request_id) {
                return Err(fdo::Error::InvalidArgs("request ID already in use".into()));
            }
            let conn = st.store.get(&key, &app_id).ok_or_else(|| access_denied("not allowed"))?;
            // Unknown and unapproved actions fail alike (spec Section 9.2).
            let target = match st.providers.get(&app_id) {
                Some(r) => {
                    let a = conn
                        .visible(&r.actions)
                        .into_iter()
                        .find(|a| a.name == action)
                        .cloned()
                        .ok_or_else(|| access_denied("not allowed"))?;
                    Some((r.unique.clone(), r.gone.clone(), a))
                }
                None if conn.actions.contains_key(&action) => None,
                None => return Err(access_denied("not allowed")),
            };
            if let Err(e) = &parsed {
                return Err(fdo::Error::InvalidArgs(format!("invalid arguments: {e}")));
            }
            let reason = reason_option(&options)?;
            let _ = reason;
            opt_string(&options, "activation_token")?;
            if Inner::open_requests(&st, &key.app_id, false) >= MAX_OPEN_REQUESTS {
                return Err(fdo::Error::LimitsExceeded("too many open requests".into()));
            }
            let mut guard = None;
            if target.as_ref().is_some_and(|t| t.2.level == Level::Always) {
                let p = st.prompts.entry(key.app_id.clone()).or_default();
                if p.waiting >= MAX_WAITING_PROMPTS {
                    return Err(fdo::Error::LimitsExceeded("too many calls waiting for a prompt".into()));
                }
                p.waiting += 1;
                guard = Some(WaitingGuard { inner: i.clone(), app_id: key.app_id.clone() });
            }
            let serial = Inner::next_serial(&mut st);
            let cancel = CancellationToken::new();
            st.peers.get_mut(&sender).unwrap().requests.insert(
                request_id.clone(),
                OpenRequest { serial, client_app_id: key.app_id.clone(), connection_request: false, cancel: cancel.clone() },
            );
            (serial, cancel, target, guard)
        };
        let reason = reason_option(&options)?;
        let token = opt_string(&options, "activation_token")?;
        let parsed = parsed.expect("checked above");
        let (reply, sent) = ResponseDispatchNotifier::new(());
        tokio::spawn(async move {
            sent.await;
            let call = InvokeCall { key, app_id, action, arguments, parsed, reason, token, serial };
            let Some(outcome) = i.run_invoke(call, target, guard, cancel).await else { return };
            i.finish(&sender, &request_id, serial, outcome).await;
        });
        Ok(reply)
    }

    async fn cancel(&self, #[zbus(header)] hdr: Header<'_>, request_id: String) -> fdo::Result<ResponseDispatchNotifier<()>> {
        let sender = sender_of(&hdr)?;
        let i = self.inner.clone();
        i.enter(&sender).await?;
        let removed = i.state.lock().unwrap().peers.get_mut(&sender).and_then(|p| p.requests.remove(&request_id));
        let (reply, sent) = ResponseDispatchNotifier::new(());
        if let Some(r) = removed {
            r.cancel.cancel();
            tokio::spawn(async move {
                sent.await;
                i.emit_finished(&sender, &request_id, &Outcome::other("cancelled")).await;
            });
        }
        Ok(reply)
    }

    async fn notify_actions_changed(&self, #[zbus(header)] hdr: Header<'_>) -> fdo::Result<()> {
        let sender = sender_of(&hdr)?;
        let i = &self.inner;
        if let Some(p) = i.state.lock().unwrap().peers.get_mut(&sender) {
            p.called_other = true;
        }
        let name = {
            let st = i.state.lock().unwrap();
            st.providers.iter().find(|(_, r)| r.unique == sender).map(|(n, _)| n.clone())
        };
        // Ignored unless it comes from a running provider's unique name.
        if let Some(name) = name {
            let i = i.clone();
            tokio::spawn(async move { i.fetch_actions(&name).await });
        }
        Ok(())
    }

    #[zbus(signal)]
    async fn finished(
        emitter: &SignalEmitter<'_>,
        request_id: &str,
        status: u32,
        results: HashMap<&str, Value<'_>>,
    ) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn actions_changed(emitter: &SignalEmitter<'_>, app_id: &str) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn connection_changed(emitter: &SignalEmitter<'_>, app_id: &str, connected: bool) -> zbus::Result<()>;

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        INTERFACE_VERSION
    }
}

/// Releases a client's place among calls waiting for a prompt.
struct WaitingGuard {
    inner: Arc<Inner>,
    app_id: String,
}

impl Drop for WaitingGuard {
    fn drop(&mut self) {
        if let Ok(mut st) = self.inner.state.lock()
            && let Some(p) = st.prompts.get_mut(&self.app_id) {
                p.waiting = p.waiting.saturating_sub(1);
            }
    }
}

struct InvokeCall {
    key: ClientKey,
    app_id: String,
    action: String,
    arguments: String,
    parsed: Node,
    reason: Option<String>,
    token: Option<String>,
    serial: u64,
}

impl Inner {
    /// Runs a connection request to its outcome (spec Section 6.1).
    async fn run_connection(self: &Arc<Self>, key: &ClientKey, app_id: &str, reason: Option<String>) -> Outcome {
        let client_name = self.display_name(&key.app_id);
        let mut app_id = app_id.to_string();
        let mut chosen = false;
        if app_id.is_empty() {
            let providers: Vec<ProviderChoice> = {
                let st = self.state.lock().unwrap();
                let mut v: Vec<ProviderChoice> = st
                    .providers
                    .keys()
                    .map(|id| ProviderChoice { app_id: id.clone(), name: st.index.display_name(id) })
                    .collect();
                v.sort_by(|a, b| a.app_id.cmp(&b.app_id));
                v
            };
            self.quiet_period(&key.app_id).await;
            let choice = self
                .cfg
                .prompter
                .choose(ChooserPrompt { client_name: client_name.clone(), providers, reason: reason.clone() })
                .await;
            match choice {
                Choice::Picked(id) => app_id = id,
                // SPEC-QUESTION: Section 9.2 has no status for a cancelled
                // chooser; it is reported as a denial (status 1).
                Choice::Cancelled => {
                    self.note_denied(&key.app_id);
                    return Outcome::denied();
                }
                Choice::Unavailable => return Outcome::other("prompt_unavailable"),
            }
            chosen = true;
        }

        let mut installed = self.state.lock().unwrap().index.provider(&app_id).is_some();
        if !installed {
            // A provider installed moments ago may not be indexed yet.
            self.rescan_if_stale().await;
            installed = self.state.lock().unwrap().index.provider(&app_id).is_some();
        }
        if !installed {
            return Outcome::other_msg("failed", "not an installed provider");
        }

        // Already connected, nothing new to approve: no prompt.
        let (connected_no_pending, running) = {
            let st = self.state.lock().unwrap();
            let running = st.providers.get(&app_id).map(|r| (r.actions.clone(), r.gone.clone()));
            let conn = st.store.get(key, &app_id);
            let ok = conn.is_some_and(|c| running.as_ref().is_none_or(|(acts, _)| !c.pending(acts)));
            (ok, running)
        };
        if connected_no_pending {
            return Outcome::success("app_id", app_id);
        }
        let provider_name = self.display_name(&app_id);
        let Some((actions, gone)) = running else {
            if key.sandboxed && !chosen {
                self.cfg
                    .prompter
                    .not_running(NotRunningPrompt { client_name, provider_name })
                    .await;
            }
            return Outcome::other("not_running");
        };

        self.quiet_period(&key.app_id).await;
        let prompt = ConnectionPrompt {
            client_name,
            provider_name,
            actions: actions.iter().map(|a| (a.level, a.display_name.clone())).collect(),
            reason,
        };
        // SPEC-QUESTION: Section 8.3 closes call prompts when the provider
        // leaves; connection prompts are treated the same way (reason failed).
        let answer = tokio::select! {
            _ = gone.cancelled() => return Outcome::other_msg("failed", "the application quit"),
            a = self.cfg.prompter.connect(prompt) => a,
        };
        match answer {
            Answer::Deny => {
                self.note_denied(&key.app_id);
                Outcome::denied()
            }
            Answer::Unavailable => Outcome::other("prompt_unavailable"),
            Answer::Allow => {
                if gone.is_cancelled() {
                    return Outcome::other_msg("failed", "the application quit");
                }
                self.store_approval(key, &app_id, &actions).await;
                Outcome::success("app_id", app_id)
            }
        }
    }

    /// Stores the approval of `shown` and sends the signals it causes.
    async fn store_approval(&self, key: &ClientKey, app_id: &str, shown: &[Action]) {
        let (created, changed, dests) = {
            let mut st = self.state.lock().unwrap();
            let current = st.providers.get(app_id).map(|r| r.actions.clone()).unwrap_or_default();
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
            let before: Vec<String> = c.visible(&current).iter().map(|a| a.raw.clone()).collect();
            c.approve(shown);
            let after: Vec<String> = c.visible(&current).iter().map(|a| a.raw.clone()).collect();
            if let Err(e) = st.store.save() {
                eprintln!("verbs-broker: cannot save connections: {e}");
            }
            (created, before != after, Self::peers_of(&st, key))
        };
        if created {
            self.emit_connection_changed(&dests, app_id, true).await;
        }
        if changed {
            self.emit_actions_changed(&dests, app_id).await;
        }
    }

    /// Runs a call to its outcome (spec Sections 8.2, 8.3 and 9.4). Returns
    /// `None` if the request was cancelled before reaching the provider.
    async fn run_invoke(
        self: &Arc<Self>,
        c: InvokeCall,
        target: Option<(String, CancellationToken, Action)>,
        guard: Option<WaitingGuard>,
        cancel: CancellationToken,
    ) -> Option<Outcome> {
        let Some((unique, gone, action)) = target else {
            return Some(Outcome::other("not_running"));
        };
        if action.level == Level::Always {
            let turn = self.state.lock().unwrap().prompts.entry(c.key.app_id.clone()).or_default().turn.clone();
            let answer = tokio::select! {
                _ = cancel.cancelled() => return None,
                _ = gone.cancelled() => return Some(Outcome::other_msg("failed", "the application quit")),
                a = async {
                    let _permit = turn.acquire_owned().await;
                    self.quiet_period(&c.key.app_id).await;
                    self.cfg.prompter.call(self.call_prompt(&c, &action)).await
                } => a,
            };
            drop(guard);
            match answer {
                Answer::Allow => {}
                Answer::Deny => {
                    self.note_denied(&c.key.app_id);
                    return Some(Outcome::denied());
                }
                Answer::Unavailable => return Some(Outcome::other("prompt_unavailable")),
            }
            // The connection may have been revoked while the prompt was up.
            let still = {
                let st = self.state.lock().unwrap();
                st.store.get(&c.key, &c.app_id).is_some()
                    && st.providers.get(&c.app_id).is_some_and(|r| r.unique == unique)
            };
            if !still || gone.is_cancelled() {
                return Some(Outcome::other_msg("failed", "the connection or application went away"));
            }
        }

        let mut context: HashMap<&str, Value<'_>> = HashMap::new();
        context.insert("caller_app_id", Value::from(c.key.app_id.as_str()));
        if let Some(t) = &c.token {
            context.insert("activation_token", Value::from(t.as_str()));
        }
        let call_id = format!("{}", c.serial);
        let path = object_path_for(&c.app_id);
        let body = (call_id.as_str(), c.action.as_str(), c.arguments.as_str(), context);
        let call = self.conn.call_method(Some(unique.as_str()), path.as_str(), Some(PROVIDER_INTERFACE), "Invoke", &body);
        let reply = tokio::select! {
            r = call => r,
            _ = gone.cancelled() => return Some(Outcome::other_msg("failed", "the application quit")),
        };
        let Ok(reply) = reply else {
            return Some(Outcome::other_msg("failed", "the application returned an error"));
        };
        let Ok(result) = reply.body().deserialize::<String>() else {
            return Some(Outcome::other_msg("failed", "the application returned an invalid reply"));
        };
        if json::check_result(&result).is_err() {
            return Some(Outcome::other_msg("failed", "the application returned an invalid result"));
        }
        Some(Outcome::success("result", result))
    }

    fn call_prompt(&self, c: &InvokeCall, action: &Action) -> CallPrompt {
        let arguments = match &c.parsed.value {
            JValue::Object(members) => members
                .iter()
                .map(|(k, v)| PromptArgument {
                    name: k.clone(),
                    value: json::render(v),
                    declared: action.declared_args.iter().any(|d| d == k),
                })
                .collect(),
            _ => Vec::new(),
        };
        CallPrompt {
            client_name: self.display_name(&c.key.app_id),
            provider_name: self.display_name(&c.app_id),
            action_name: action.display_name.clone(),
            description: action.description.clone(),
            arguments,
            reason: c.reason.clone(),
        }
    }
}
