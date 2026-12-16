use super::{BROKER, IFACE, PATH};
use futures_util::StreamExt;
use std::collections::HashMap;
use std::time::Duration;
use zbus::fdo;
use zbus::message::Type as MsgType;
use zbus::zvariant::{OwnedValue, Value};
use zbus::{Connection, MatchRule, Message, MessageStream};

pub struct Client {
    pub conn: Connection,
    signals: MessageStream,
    unclaimed_signals: std::collections::VecDeque<Message>,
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

pub fn reason(d: &Dict) -> Option<String> {
    dict_str(d, "reason")
}

pub fn dict_bool(d: &Dict, k: &str) -> Option<bool> {
    d.get(k).and_then(|v| match &**v {
        Value::Bool(b) => Some(*b),
        _ => None,
    })
}

impl Client {
    pub async fn new() -> Client {
        let conn = Connection::session().await.unwrap();
        let rule = MatchRule::builder()
            .msg_type(MsgType::Signal)
            .interface(IFACE)
            .unwrap()
            .path(PATH)
            .unwrap()
            .build();
        let signals = MessageStream::for_match_rule(rule, &conn, Some(256))
            .await
            .unwrap();
        Client {
            conn,
            signals,
            unclaimed_signals: Default::default(),
        }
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
        self.conn
            .call_method(Some(BROKER), PATH, Some(IFACE), method, body)
            .await
    }

    pub async fn leave_bus(self) {
        self.conn.close().await.unwrap();
    }

    pub async fn set_name(&self, app_id: &str) -> zbus::Result<()> {
        self.call("SetName", &(app_id,)).await.map(|_| ())
    }

    pub async fn list_apps(&self) -> zbus::Result<Vec<(String, Dict)>> {
        let m = self
            .call("ListApps", &(HashMap::<&str, Value>::new(),))
            .await?;
        m.body().deserialize::<Vec<(String, Dict)>>()
    }

    pub async fn app(&self, app_id: &str) -> Dict {
        self.list_apps()
            .await
            .unwrap()
            .into_iter()
            .find(|(id, _)| id == app_id)
            .map(|(_, d)| d)
            .expect("listed")
    }

    pub async fn request_connection(
        &self,
        id: &str,
        app_id: &str,
        reason: Option<&str>,
    ) -> zbus::Result<()> {
        let mut o: HashMap<&str, Value> = HashMap::new();
        if let Some(r) = reason {
            o.insert("reason", Value::from(r));
        }
        self.request_connection_opts(id, app_id, o).await
    }

    pub async fn request_connection_opts(
        &self,
        id: &str,
        app_id: &str,
        o: HashMap<&str, Value<'_>>,
    ) -> zbus::Result<()> {
        self.call("RequestConnection", &(id, app_id, o))
            .await
            .map(|_| ())
    }

    pub async fn disconnect(&self, app_id: &str) -> zbus::Result<()> {
        self.call("Disconnect", &(app_id,)).await.map(|_| ())
    }

    pub async fn list_actions(&self, app_id: &str) -> zbus::Result<String> {
        let m = self
            .call("ListActions", &(app_id, HashMap::<&str, Value>::new()))
            .await?;
        m.body().deserialize::<String>()
    }

    pub async fn invoke(
        &self,
        id: &str,
        app_id: &str,
        action: &str,
        args: &str,
    ) -> zbus::Result<()> {
        self.invoke_opts(id, app_id, action, args, HashMap::new())
            .await
    }

    pub async fn invoke_opts(
        &self,
        id: &str,
        app_id: &str,
        action: &str,
        args: &str,
        o: HashMap<&str, Value<'_>>,
    ) -> zbus::Result<()> {
        self.call("Invoke", &(id, app_id, action, args, o))
            .await
            .map(|_| ())
    }

    pub async fn cancel(&self, id: &str) -> zbus::Result<()> {
        self.call("Cancel", &(id,)).await.map(|_| ())
    }

    pub async fn next_matching(&mut self, what: &str, pred: impl Fn(&Message) -> bool) -> Message {
        let me = self.conn.unique_name().unwrap().to_string();
        let owner = fdo::DBusProxy::new(&self.conn)
            .await
            .unwrap()
            .get_name_owner(BROKER.try_into().unwrap())
            .await
            .ok();
        let check = |m: &Message| {
            let h = m.header();
            assert_eq!(
                h.destination().map(|d| d.to_string()),
                Some(me.clone()),
                "signals are unicast"
            );
            if let Some(o) = &owner {
                assert_eq!(h.sender().map(|s| s.to_string()), Some(o.to_string()));
            }
        };
        if let Some(pos) = self.unclaimed_signals.iter().position(&pred) {
            let m = self.unclaimed_signals.remove(pos).unwrap();
            check(&m);
            return m;
        }
        let m = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let m = self.signals.next().await.unwrap().unwrap();
                if pred(&m) {
                    return m;
                }
                self.unclaimed_signals.push_back(m);
            }
        })
        .await
        .unwrap_or_else(|_| panic!("no {what} signal"));
        check(&m);
        m
    }

    pub async fn next_signal(&mut self, member: &str) -> Message {
        let member = member.to_string();
        self.next_matching(&member.clone(), move |m| {
            m.header().member().map(|x| x.as_str()) == Some(member.as_str())
        })
        .await
    }

    pub async fn finished(&mut self, id: &str) -> (u32, Dict) {
        let id = id.to_string();
        let m = self
            .next_matching(&format!("Finished({id})"), |m| {
                m.header().member().map(|x| x.as_str()) == Some("Finished")
                    && m.body()
                        .deserialize::<(String, u32, Dict)>()
                        .is_ok_and(|b| b.0 == id)
            })
            .await;
        let (_, status, results): (String, u32, Dict) = m.body().deserialize().unwrap();
        (status, results)
    }

    pub async fn got_matching(&mut self, wait: Duration, pred: impl Fn(&Message) -> bool) -> bool {
        if self.unclaimed_signals.iter().any(&pred) {
            return true;
        }
        let signals = &mut self.signals;
        let unclaimed = &mut self.unclaimed_signals;
        tokio::time::timeout(wait, async {
            loop {
                let m = signals.next().await.unwrap().unwrap();
                if pred(&m) {
                    return;
                }
                unclaimed.push_back(m);
            }
        })
        .await
        .is_ok()
    }

    pub async fn got_signal(&mut self, member: &str, wait: Duration) -> bool {
        self.got_matching(wait, |m| {
            m.header().member().map(|x| x.as_str()) == Some(member)
        })
        .await
    }

    pub async fn got_finished(&mut self, id: &str, wait: Duration) -> bool {
        self.got_matching(wait, |m| {
            m.header().member().map(|x| x.as_str()) == Some("Finished")
                && m.body()
                    .deserialize::<(String, u32, Dict)>()
                    .is_ok_and(|b| b.0 == id)
        })
        .await
    }

    /// Drops every signal received so far, after waiting `settle` for stragglers.
    pub async fn forget_signals(&mut self, settle: Duration) {
        let _ = self.got_matching(settle, |_| false).await;
        self.unclaimed_signals.clear();
    }
}
