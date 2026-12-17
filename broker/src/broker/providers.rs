use super::{Inner, LIST_ACTIONS_TIMEOUT, PROVIDER_INTERFACE};
use crate::actions::{Action, parse_action_list};
use crate::bus_name::object_path_for;
use crate::desktop::DesktopIndex;
use crate::identity::Kind;
use futures_util::StreamExt;
use std::collections::HashMap;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use zbus::fdo::NameOwnerChangedStream;
use zbus::names::BusName;
use zbus::zvariant::Value;

pub(super) struct RunningProvider {
    pub(super) unique: String,
    pub(super) actions: Arc<Vec<Action>>,
    pub(super) listed: bool,
    pub(super) actions_replaced: Arc<tokio::sync::Notify>,
    pub(super) owner_gone: CancellationToken,
    fetching: bool,
    fetch_again: bool,
}

impl Inner {
    pub(super) fn spawn_name_owner_watcher(
        self: &Arc<Self>,
        mut owner_changes: NameOwnerChangedStream,
    ) {
        let me = self.clone();
        tokio::spawn(async move {
            loop {
                let sig = tokio::select! {
                    _ = me.shutdown.cancelled() => break,
                    s = owner_changes.next() => match s { Some(s) => s, None => break },
                };
                let Ok(args) = sig.args() else { continue };
                let name = args.name().to_string();
                let new_owner = args.new_owner().as_ref().map(|u| u.to_string());
                if name.starts_with(':') {
                    if new_owner.is_none() {
                        me.peer_left(&name);
                    }
                } else if me.state.lock().unwrap().index.provider(&name).is_some() {
                    me.provider_owner_changed(&name, new_owner).await;
                }
            }
        });
    }

    pub(super) fn spawn_desktop_rescanner(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = me.shutdown.cancelled() => break,
                    _ = tokio::time::sleep(me.cfg.desktop_rescan_interval) => {}
                }
                me.rescan_if_stale().await;
            }
        });
    }

    pub(super) async fn check_all_provider_owners(self: &Arc<Self>) {
        let names: Vec<String> = self
            .state
            .lock()
            .unwrap()
            .index
            .providers()
            .iter()
            .map(|e| e.id.clone())
            .collect();
        for name in names {
            self.check_provider_owner(&name).await;
        }
    }

    async fn check_provider_owner(self: &Arc<Self>, name: &str) {
        let owner = match BusName::try_from(name) {
            Ok(n) => self
                .dbus
                .get_name_owner(n)
                .await
                .ok()
                .map(|o| o.to_string()),
            Err(_) => None,
        };
        self.provider_owner_changed(name, owner).await;
    }

    async fn provider_owner_changed(self: &Arc<Self>, name: &str, new_owner: Option<String>) {
        let _one_at_a_time = self.provider_owner_change_lock.lock().await;
        let old = self.state.lock().unwrap().providers.remove(name);
        if let Some(old) = old {
            old.owner_gone.cancel();
            self.signal_visible_action_changes(name, &old.actions, &[])
                .await;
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
                RunningProvider {
                    unique,
                    actions: Arc::new(Vec::new()),
                    listed: false,
                    actions_replaced: Default::default(),
                    owner_gone: CancellationToken::new(),
                    fetching: false,
                    fetch_again: false,
                },
            );
        }
        self.spawn_fetch_actions(name);
    }

    pub(super) fn spawn_fetch_actions(self: &Arc<Self>, name: &str) {
        let (unique, owner_gone) = {
            let mut st = self.state.lock().unwrap();
            let Some(r) = st.providers.get_mut(name) else {
                return;
            };
            if r.fetching {
                r.fetch_again = true;
                return;
            }
            r.fetching = true;
            (r.unique.clone(), r.owner_gone.clone())
        };
        let me = self.clone();
        let name = name.to_string();
        tokio::spawn(async move {
            tokio::select! {
                _ = owner_gone.cancelled() => {}
                _ = me.fetch_actions_until_current(&name, &unique, &owner_gone) => {}
            }
        });
    }

    async fn fetch_actions_until_current(
        &self,
        name: &str,
        unique: &str,
        owner_gone: &CancellationToken,
    ) {
        let path = object_path_for(name);
        loop {
            let body = (HashMap::<&str, Value<'_>>::new(),);
            let call = self.conn.call_method(
                Some(unique),
                path.as_str(),
                Some(PROVIDER_INTERFACE),
                "ListActions",
                &body,
            );
            let actions = match tokio::time::timeout(LIST_ACTIONS_TIMEOUT, call).await {
                Ok(Ok(reply)) => reply
                    .body()
                    .deserialize::<String>()
                    .map(|s| parse_action_list(&s))
                    .unwrap_or_default(),
                _ => Vec::new(),
            };
            let new = Arc::new(actions);
            let (old, again) = {
                let mut st = self.state.lock().unwrap();
                let Some(r) = st
                    .providers
                    .get_mut(name)
                    .filter(|_| !owner_gone.is_cancelled())
                else {
                    return;
                };
                r.listed = true;
                let old = std::mem::replace(&mut r.actions, new.clone());
                r.actions_replaced.notify_waiters();
                r.fetching = std::mem::take(&mut r.fetch_again);
                let again = r.fetching;
                st.last_actions.insert(name.to_string(), new.clone());
                Self::settings_changed(&st);
                (old, again)
            };
            self.signal_visible_action_changes(name, &old, &new).await;
            if !again {
                return;
            }
        }
    }

    async fn signal_visible_action_changes(&self, name: &str, old: &[Action], new: &[Action]) {
        let dests: Vec<String> = {
            let st = self.state.lock().unwrap();
            st.store
                .connections
                .iter()
                .filter(|c| c.provider_app_id == name && c.usable(old) != c.usable(new))
                .flat_map(|c| st.peers_of(&c.client))
                .collect()
        };
        self.emit_actions_changed(&dests, name).await;
    }

    pub(super) async fn rescan_if_stale(self: &Arc<Self>) {
        if !self.state.lock().unwrap().index.is_stale(&self.cfg.paths) {
            return;
        }
        let new = Arc::new(DesktopIndex::scan(&self.cfg.paths));
        let (added, removed) = {
            let mut st = self.state.lock().unwrap();
            let old = std::mem::replace(&mut st.index, new.clone());
            let only_in = |a: &DesktopIndex, b: &DesktopIndex| -> Vec<String> {
                a.providers()
                    .iter()
                    .filter(|e| b.provider(&e.id).is_none())
                    .map(|e| e.id.clone())
                    .collect()
            };
            (only_in(&new, &old), only_in(&old, &new))
        };
        for name in removed {
            self.provider_owner_changed(&name, None).await;
        }
        for name in added {
            self.check_provider_owner(&name).await;
        }
    }
}
