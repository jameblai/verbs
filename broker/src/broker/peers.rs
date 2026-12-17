use super::lifecycle::OpenRequest;
use super::{Inner, State, access_denied};
use crate::identity::{self, Identity};
use crate::store::ClientKey;
use std::collections::HashMap;
use zbus::fdo;
use zbus::names::BusName;

pub(super) struct Peer {
    pub(super) identity: Identity,
    pub(super) set_name: Option<String>,
    pub(super) set_name_allowed: bool,
    pub(super) requests: HashMap<String, OpenRequest>,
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

impl State {
    pub(super) fn peers_of(&self, client: &ClientKey) -> Vec<String> {
        self.peers
            .iter()
            .filter(|(_, peer)| &peer.client() == client)
            .map(|(unique, _)| unique.clone())
            .collect()
    }
}

impl Inner {
    pub(super) async fn identify(&self, unique: &str) -> Identity {
        let Ok(name) = BusName::try_from(unique) else {
            return Identity::unknown();
        };
        let Ok(creds) = self.dbus.get_connection_credentials(name).await else {
            return Identity::unknown();
        };
        let index = self.state.lock().unwrap().index.clone();
        if let Some(fd) = creds.process_fd() {
            use std::os::fd::AsFd;
            return identity::identify_pidfd(&self.cfg.paths, &index, fd.as_fd());
        }
        match creds.process_id() {
            Some(pid) => identity::identify_pid(&self.cfg.paths, &index, pid),
            None => Identity::unknown(),
        }
    }

    pub(super) async fn ensure_peer(&self, sender: &str) {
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

    pub(super) async fn caller_with_app_id(&self, sender: &str) -> fdo::Result<ClientKey> {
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

    pub(super) fn peer_left(&self, unique: &str) {
        let mut st = self.state.lock().unwrap();
        let Some(peer) = st.peers.remove(unique) else {
            return;
        };
        for r in peer.requests.values() {
            self.withdraw_request(&mut st, r);
        }
    }
}
