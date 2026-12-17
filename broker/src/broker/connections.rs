use super::Inner;
use crate::actions::Action;
use crate::store::{ClientKey, StoredConnection};

impl Inner {
    pub(super) async fn store_approval(&self, key: &ClientKey, app_id: &str, shown: &[Action]) {
        let (created, changed, dests) = {
            let mut st = self.state.lock().unwrap();
            let current = st
                .providers
                .get(app_id)
                .map(|r| r.actions.clone())
                .unwrap_or_default();
            let created = st.store.get(key, app_id).is_none();
            if created {
                st.store.connections.push(StoredConnection {
                    client: key.clone(),
                    provider_app_id: app_id.to_string(),
                    actions: Default::default(),
                });
            }
            let connection = st.store.get_mut(key, app_id).unwrap();
            let before: Vec<Action> = connection.usable(&current).into_iter().cloned().collect();
            connection.approve(shown);
            let changed = connection.usable(&current).into_iter().ne(before.iter());
            st.store.save_or_log();
            Self::settings_changed(&st);
            (created, changed, st.peers_of(key))
        };
        if created {
            self.emit_connection_changed(&dests, app_id, true).await;
        }
        if changed {
            self.emit_actions_changed(&dests, app_id).await;
        }
    }

    pub(super) async fn remove_connection(&self, key: &ClientKey, app_id: &str) {
        let dests = {
            let mut st = self.state.lock().unwrap();
            if !st.store.remove(key, app_id) {
                return;
            }
            st.store.save_or_log();
            if let Some(r) = st.providers.get(app_id) {
                r.actions_replaced.notify_waiters();
            }
            Self::settings_changed(&st);
            st.peers_of(key)
        };
        self.emit_connection_changed(&dests, app_id, false).await;
    }
}
