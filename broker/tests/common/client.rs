//! Test harness: a broker, fake providers and clients on the session bus
//! (run the tests under `dbus-run-session`).
#![allow(dead_code, clippy::type_complexity)]

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use verbs_broker::desktop::{Paths, object_path_for};
use verbs_broker::prompt::{
    Answer, BoxFuture, CallPrompt, ChooserPrompt, Choice, ConnectionPrompt, NotRunningPrompt, Prompter,
};
use verbs_broker::{Broker, Config};
use futures_util::StreamExt;
use zbus::fdo;
use zbus::message::Type as MsgType;
use zbus::zvariant::{OwnedValue, Value};
use zbus::{Connection, MatchRule, Message, MessageStream, interface};

pub const BROKER: &str = "nz.blair.Verbs";
pub const PATH: &str = "/nz/blair/Verbs";
pub const IFACE: &str = "nz.blair.Verbs1";

static SERIAL: Mutex<()> = Mutex::new(());

/// Tests share the bus name, so they run one at a time.
pub fn serial() -> MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(|e| e.into_inner())
}

// ---- Prompter -------------------------------------------------------------

#[derive(Default)]
pub struct Recorded {
    pub calls: Vec<CallPrompt>,
    pub connections: Vec<ConnectionPrompt>,
    pub choosers: Vec<ChooserPrompt>,
    pub not_running: Vec<NotRunningPrompt>,
}

/// Answers prompts as configured, or never (`block`), and records them.
pub struct ScriptedPrompter {
    pub answer: Mutex<Answer>,
    pub block: Mutex<bool>,
    pub seen: Mutex<Recorded>,
}

impl ScriptedPrompter {
    pub fn new(answer: Answer) -> Arc<ScriptedPrompter> {
        Arc::new(ScriptedPrompter { answer: Mutex::new(answer), block: Mutex::new(false), seen: Mutex::default() })
    }
    pub fn set(&self, a: Answer) {
        *self.answer.lock().unwrap() = a;
    }
    pub fn set_block(&self, b: bool) {
        *self.block.lock().unwrap() = b;
    }
    async fn answer(&self) -> Answer {
        if *self.block.lock().unwrap() {
            std::future::pending::<()>().await;
        }
        *self.answer.lock().unwrap()
    }
}

impl Prompter for ScriptedPrompter {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice> {
        Box::pin(async move {
            let first = p.providers.first().map(|x| x.app_id.clone());
            self.seen.lock().unwrap().choosers.push(p);
            match (self.answer().await, first) {
                (Answer::Allow, Some(f)) => Choice::Picked(f),
                (Answer::Unavailable, _) => Choice::Unavailable,
                _ => Choice::Cancelled,
            }
        })
    }
    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            self.seen.lock().unwrap().connections.push(p);
            self.answer().await
        })
    }
    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            self.seen.lock().unwrap().calls.push(p);
            self.answer().await
        })
    }
    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.seen.lock().unwrap().not_running.push(p);
        })
    }
}

// ---- Environment ----------------------------------------------------------

pub struct Env {
    pub dir: tempfile::TempDir,
    pub prompter: Arc<ScriptedPrompter>,
    pub broker: Option<Broker>,
}

impl Env {
    pub fn new(answer: Answer) -> Env {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("data/applications")).unwrap();
        std::fs::create_dir_all(dir.path().join("flatpak/app")).unwrap();
        Env { dir, prompter: ScriptedPrompter::new(answer), broker: None }
    }

    pub fn paths(&self) -> Paths {
        Paths {
            data_home: self.dir.path().join("data"),
            data_dirs: vec![],
            flatpak_installations: vec![self.dir.path().join("flatpak")],
            proc_root: "/proc".into(),
        }
    }

    pub fn state_dir(&self) -> PathBuf {
        self.dir.path().join("state")
    }

    pub fn add_desktop_file(&self, app_id: &str, name: &str, provider: bool) {
        let implements = if provider { "Implements=nz.blair.VerbsProvider1;\n" } else { "" };
        std::fs::write(
            self.dir.path().join("data/applications").join(format!("{app_id}.desktop")),
            format!("[Desktop Entry]\nType=Application\nName={name}\nIcon=icon-{app_id}\nExec=true\n{implements}"),
        )
        .unwrap();
    }

    pub fn add_installed_flatpak(&self, app_id: &str) {
        std::fs::create_dir_all(self.dir.path().join("flatpak/app").join(app_id)).unwrap();
    }

    /// Writes a stored connection before the broker starts.
    pub fn seed_connection(&self, client: &str, provider: &str, actions: &[(&str, &str)]) {
        let acts: serde_json::Map<String, serde_json::Value> =
            actions.iter().map(|(n, l)| (n.to_string(), serde_json::Value::String(l.to_string()))).collect();
        let body = serde_json::json!({
            "version": 1,
            "connections": [{
                "client_app_id": client, "client_sandboxed": false,
                "provider_app_id": provider, "actions": acts
            }]
        });
        std::fs::create_dir_all(self.state_dir()).unwrap();
        std::fs::write(self.state_dir().join("connections.json"), serde_json::to_vec(&body).unwrap()).unwrap();
    }

    pub async fn start(&mut self) {
        let cfg = Config {
            paths: self.paths(),
            state_dir: self.state_dir(),
            prompter: self.prompter.clone(),
            deny_cooldown: Duration::ZERO,
            rescan_interval: Duration::from_millis(100),
        };
        let conn = Connection::session().await.unwrap();
        self.broker = Some(Broker::start(conn, cfg).await.expect("broker starts"));
    }

    pub async fn stop(&mut self) {
        if let Some(b) = self.broker.take() {
            b.shutdown().await;
        }
    }
}

impl Drop for Env {
    /// Releases the bus name even when a test fails.
    fn drop(&mut self) {
        if let Some(b) = self.broker.take() {
            tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(b.shutdown()));
        }
    }
}

// ---- Fake provider ---------------------------------------------------------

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

// ---- Client ----------------------------------------------------------------

pub struct Client {
    pub conn: Connection,
    signals: MessageStream,
    /// Signals read while looking for another member.
    skipped: std::collections::VecDeque<Message>,
}

pub type Dict = HashMap<String, OwnedValue>;

pub fn err_name(e: &zbus::Error) -> String {
    match e {
        zbus::Error::MethodError(name, _, _) => name.to_string(),
        other => format!("{other:?}"),
    }
}

pub fn dict_str(d: &Dict, k: &str) -> Option<String> {
    d.get(k).and_then(|v| match &**v {
        Value::Str(s) => Some(s.to_string()),
        _ => None,
    })
}

pub fn dict_bool(d: &Dict, k: &str) -> Option<bool> {
    d.get(k).and_then(|v| match &**v {
        Value::Bool(b) => Some(*b),
        _ => None,
    })
}

impl Client {
    /// A new D-Bus connection, subscribed to the broker's signals.
    pub async fn new() -> Client {
        let conn = Connection::session().await.unwrap();
        let rule = MatchRule::builder()
            .msg_type(MsgType::Signal)
            .interface(IFACE)
            .unwrap()
            .path(PATH)
            .unwrap()
            .build();
        let signals = MessageStream::for_match_rule(rule, &conn, Some(256)).await.unwrap();
        Client { conn, signals, skipped: Default::default() }
    }

    pub async fn named(app_id: &str) -> Client {
        let c = Client::new().await;
        c.set_name(app_id).await.unwrap();
        c
    }

    pub async fn call<B>(&self, method: &str, body: &B) -> zbus::Result<Message>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
    {
        self.conn.call_method(Some(BROKER), PATH, Some(IFACE), method, body).await
    }

    pub async fn set_name(&self, app_id: &str) -> zbus::Result<()> {
        self.call("SetName", &(app_id,)).await.map(|_| ())
    }

    pub async fn list_apps(&self) -> zbus::Result<Vec<(String, Dict)>> {
        let m = self.call("ListApps", &(HashMap::<&str, Value>::new(),)).await?;
        m.body().deserialize::<Vec<(String, Dict)>>()
    }

    pub async fn app(&self, app_id: &str) -> Dict {
        self.list_apps().await.unwrap().into_iter().find(|(id, _)| id == app_id).map(|(_, d)| d).expect("listed")
    }

    pub async fn request_connection(&self, id: &str, app_id: &str, reason: Option<&str>) -> zbus::Result<()> {
        let mut o: HashMap<&str, Value> = HashMap::new();
        if let Some(r) = reason {
            o.insert("reason", Value::from(r));
        }
        self.call("RequestConnection", &(id, app_id, o)).await.map(|_| ())
    }

    pub async fn list_actions(&self, app_id: &str) -> zbus::Result<String> {
        let m = self.call("ListActions", &(app_id, HashMap::<&str, Value>::new())).await?;
        m.body().deserialize::<String>()
    }

    pub async fn invoke(&self, id: &str, app_id: &str, action: &str, args: &str) -> zbus::Result<()> {
        self.invoke_opts(id, app_id, action, args, HashMap::new()).await
    }

    pub async fn invoke_opts(
        &self,
        id: &str,
        app_id: &str,
        action: &str,
        args: &str,
        o: HashMap<&str, Value<'_>>,
    ) -> zbus::Result<()> {
        self.call("Invoke", &(id, app_id, action, args, o)).await.map(|_| ())
    }

    pub async fn cancel(&self, id: &str) -> zbus::Result<()> {
        self.call("Cancel", &(id,)).await.map(|_| ())
    }

    /// Next broker signal matching `pred`, checking that it came from the
    /// broker and was addressed to this connection. Other signals are kept.
    pub async fn next_matching(&mut self, what: &str, pred: impl Fn(&Message) -> bool) -> Message {
        let me = self.conn.unique_name().unwrap().to_string();
        let owner = fdo::DBusProxy::new(&self.conn).await.unwrap().get_name_owner(BROKER.try_into().unwrap()).await.ok();
        let check = |m: &Message| {
            let h = m.header();
            assert_eq!(h.destination().map(|d| d.to_string()), Some(me.clone()), "signals are unicast");
            if let Some(o) = &owner {
                assert_eq!(h.sender().map(|s| s.to_string()), Some(o.to_string()));
            }
        };
        if let Some(pos) = self.skipped.iter().position(&pred) {
            let m = self.skipped.remove(pos).unwrap();
            check(&m);
            return m;
        }
        let m = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let m = self.signals.next().await.unwrap().unwrap();
                if pred(&m) {
                    return m;
                }
                self.skipped.push_back(m);
            }
        })
        .await
        .unwrap_or_else(|_| panic!("no {what} signal"));
        check(&m);
        m
    }

    pub async fn next_signal(&mut self, member: &str) -> Message {
        let member = member.to_string();
        self.next_matching(&member.clone(), move |m| m.header().member().map(|x| x.as_str()) == Some(member.as_str())).await
    }

    pub async fn finished(&mut self, id: &str) -> (u32, Dict) {
        let id = id.to_string();
        let m = self
            .next_matching(&format!("Finished({id})"), |m| {
                m.header().member().map(|x| x.as_str()) == Some("Finished")
                    && m.body().deserialize::<(String, u32, Dict)>().is_ok_and(|b| b.0 == id)
            })
            .await;
        let (_, status, results): (String, u32, Dict) = m.body().deserialize().unwrap();
        (status, results)
    }

    /// True if a signal with `member` arrives within `wait`.
    pub async fn got_signal(&mut self, member: &str, wait: Duration) -> bool {
        if self.skipped.iter().any(|m| m.header().member().map(|x| x.as_str()) == Some(member)) {
            return true;
        }
        tokio::time::timeout(wait, async {
            loop {
                let m = self.signals.next().await.unwrap().unwrap();
                if m.header().member().map(|x| x.as_str()) == Some(member) {
                    return;
                }
            }
        })
        .await
        .is_ok()
    }
}

/// Polls until `f` is true.
pub async fn wait_for<F, Fut>(what: &str, mut f: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for _ in 0..100 {
        if f().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

pub const MAIL_ACTIONS: &str = r#"[
  {"name":"search","title":"Search messages","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"archive","inputSchema":{"type":"object"},"confirmation":"prompt"},
  {"name":"send","title":"Send email","description":"Sends it.","inputSchema":{"type":"object","properties":{"to":{"type":"string"},"n":{"type":"number"}}}},
  {"name":"slow","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"fail","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"bad"},
  "junk"
]"#;
