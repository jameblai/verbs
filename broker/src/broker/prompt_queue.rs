use super::{Inner, MAX_WAITING_PROMPTS, State};
use crate::store::ClientKey;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Semaphore;
use zbus::fdo;

pub(super) struct ClientPrompts {
    call_prompt_turn: Arc<Semaphore>,
    calls_waiting_for_prompt: usize,
    denial_cooldown_until: Option<Instant>,
    call_denials: u64,
}

impl Default for ClientPrompts {
    fn default() -> Self {
        ClientPrompts {
            call_prompt_turn: Arc::new(Semaphore::new(1)),
            calls_waiting_for_prompt: 0,
            denial_cooldown_until: None,
            call_denials: 0,
        }
    }
}

pub(super) struct WaitingForPromptSlot {
    inner: Arc<Inner>,
    key: ClientKey,
    pub(super) call_denials_when_queued: u64,
}

impl Drop for WaitingForPromptSlot {
    fn drop(&mut self) {
        if let Ok(mut st) = self.inner.state.lock()
            && let Some(p) = st.prompts_by_client.get_mut(&self.key)
        {
            p.calls_waiting_for_prompt = p.calls_waiting_for_prompt.saturating_sub(1);
        }
    }
}

impl Inner {
    pub(super) fn reserve_prompt_slot(
        self: &Arc<Self>,
        st: &mut State,
        key: &ClientKey,
    ) -> fdo::Result<WaitingForPromptSlot> {
        let prompts = st.prompts_by_client.entry(key.clone()).or_default();
        if prompts.calls_waiting_for_prompt >= MAX_WAITING_PROMPTS {
            return Err(fdo::Error::LimitsExceeded(
                "too many calls waiting for a prompt".into(),
            ));
        }
        prompts.calls_waiting_for_prompt += 1;
        Ok(WaitingForPromptSlot {
            inner: self.clone(),
            key: key.clone(),
            call_denials_when_queued: prompts.call_denials,
        })
    }

    pub(super) fn call_prompt_turn(&self, key: &ClientKey) -> Arc<Semaphore> {
        let mut st = self.state.lock().unwrap();
        st.prompts_by_client
            .entry(key.clone())
            .or_default()
            .call_prompt_turn
            .clone()
    }

    pub(super) async fn wait_out_denial_cooldown(&self, client: &ClientKey) {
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

    pub(super) fn start_denial_cooldown(&self, client: &ClientKey) {
        self.start_denial_cooldown_locked(&mut self.state.lock().unwrap(), client);
    }

    pub(super) fn start_denial_cooldown_locked(&self, st: &mut State, client: &ClientKey) {
        st.prompts_by_client
            .entry(client.clone())
            .or_default()
            .denial_cooldown_until = Some(Instant::now() + self.cfg.deny_cooldown);
    }

    pub(super) fn call_denials(&self, key: &ClientKey) -> u64 {
        self.state
            .lock()
            .unwrap()
            .prompts_by_client
            .get(key)
            .map_or(0, |p| p.call_denials)
    }

    pub(super) fn record_call_denial(&self, key: &ClientKey) {
        let mut st = self.state.lock().unwrap();
        self.start_denial_cooldown_locked(&mut st, key);
        st.prompts_by_client
            .entry(key.clone())
            .or_default()
            .call_denials += 1;
    }
}
