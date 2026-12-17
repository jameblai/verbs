use super::interface::VerbsInterface;
use super::lifecycle::Outcome;
use super::{Inner, OBJECT_PATH};
use std::collections::HashMap;
use zbus::names::BusName;
use zbus::object_server::SignalEmitter;

impl Inner {
    fn emitter_to(&self, dest: &str) -> Option<SignalEmitter<'static>> {
        let dest = BusName::try_from(dest.to_string()).ok()?;
        Some(
            SignalEmitter::new(&self.conn, OBJECT_PATH)
                .ok()?
                .set_destination(dest),
        )
    }

    pub(super) async fn emit_finished(&self, dest: &str, request_id: &str, outcome: &Outcome) {
        let Some(emitter) = self.emitter_to(dest) else {
            return;
        };
        let results: HashMap<&str, zbus::zvariant::Value<'_>> = outcome
            .results
            .iter()
            .map(|(k, v)| (*k, v.as_str().into()))
            .collect();
        let _ =
            VerbsInterface::finished(&emitter, request_id, outcome.status as u32, results).await;
    }

    pub(super) async fn emit_actions_changed(&self, dests: &[String], app_id: &str) {
        for e in dests.iter().filter_map(|d| self.emitter_to(d)) {
            let _ = VerbsInterface::actions_changed(&e, app_id).await;
        }
    }

    pub(super) async fn emit_connection_changed(
        &self,
        dests: &[String],
        app_id: &str,
        connected: bool,
    ) {
        for e in dests.iter().filter_map(|d| self.emitter_to(d)) {
            let _ = VerbsInterface::connection_changed(&e, app_id, connected).await;
        }
    }
}
