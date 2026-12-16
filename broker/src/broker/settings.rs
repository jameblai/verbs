use super::{Inner, State};
use crate::gui_prompter::spawn_helper;
use crate::store::ClientKey;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Child;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
use verbs_ui_protocol::{SettingsConnection, SettingsRequest, SettingsUpdate};

fn settings_list(st: &State) -> Vec<SettingsConnection> {
    st.store
        .connections
        .iter()
        .map(|c| {
            let known = st.last_actions.get(&c.provider_app_id);
            let title = |name: &String| {
                known
                    .and_then(|list| list.iter().find(|a| &a.name == name))
                    .map_or_else(|| name.clone(), |a| a.display_name.clone())
            };
            SettingsConnection {
                client_name: st.index.display_name(&c.client_app_id),
                client_app_id: c.client_app_id.clone(),
                client_sandboxed: c.client_sandboxed,
                client_icon: st.index.icon(&c.client_app_id),
                provider_name: st.index.display_name(&c.provider_app_id),
                provider_app_id: c.provider_app_id.clone(),
                provider_icon: st.index.icon(&c.provider_app_id),
                actions: c.actions.iter().map(|(n, l)| (*l, title(n))).collect(),
            }
        })
        .collect()
}

impl Inner {
    pub(super) fn open_settings(self: &Arc<Self>) -> std::io::Result<()> {
        let mut st = self.state.lock().unwrap();
        if let Some(w) = &st.settings_window
            && w.send(SettingsUpdate::Present).is_ok()
        {
            return Ok(());
        }
        let child = spawn_helper(&self.cfg.settings_helper, None)?;
        let (tx, rx) = unbounded_channel();
        let _ = tx.send(SettingsUpdate::Connections(settings_list(&st)));
        st.settings_window = Some(tx);
        tokio::spawn(self.clone().run_settings_window(child, rx));
        Ok(())
    }

    pub(super) fn settings_changed(st: &State) {
        if let Some(w) = &st.settings_window {
            let _ = w.send(SettingsUpdate::Connections(settings_list(st)));
        }
    }

    async fn run_settings_window(
        self: Arc<Self>,
        mut child: Child,
        mut updates: UnboundedReceiver<SettingsUpdate>,
    ) {
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return;
        };
        let mut requests = BufReader::new(stdout).lines();
        loop {
            tokio::select! {
                _ = self.shutdown.cancelled() => return,
                Some(update) = updates.recv() => {
                    let mut line = serde_json::to_vec(&update).expect("updates serialize");
                    line.push(b'\n');
                    if stdin.write_all(&line).await.is_err() {
                        return;
                    }
                }
                request = requests.next_line() => match request {
                    Ok(Some(line)) => self.handle_settings_request(&line).await,
                    _ => return,
                },
            }
        }
    }

    async fn handle_settings_request(&self, line: &str) {
        let Ok(SettingsRequest::Remove {
            client_app_id,
            client_sandboxed,
            provider_app_id,
        }) = serde_json::from_str(line)
        else {
            return;
        };
        let key = ClientKey {
            app_id: client_app_id,
            sandboxed: client_sandboxed,
        };
        self.remove_connection(&key, &provider_app_id).await;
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
            Self::peers_of(&st, key)
        };
        self.emit_connection_changed(&dests, app_id, false).await;
    }
}
