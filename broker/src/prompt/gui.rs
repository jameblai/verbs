use super::{
    Answer, BoxFuture, CallPrompt, Choice, ChooserPrompt, ConnectionPrompt, NotRunningPrompt,
    Prompter,
};
use crate::helper::spawn_helper;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use verbs_ui_protocol::{PromptReply, PromptRequest};

const MAX_REPLY_BYTES: u64 = 64 * 1024;

/// Shows each prompt in a `verbs-prompter` process: one JSON line in, one
/// JSON reply out. A helper that cannot start, fails or exits without a
/// reply means the prompt cannot be shown; dropping the future kills it.
pub(super) struct GuiPrompter {
    pub(super) program: PathBuf,
}

impl GuiPrompter {
    async fn ask(&self, request: PromptRequest, token: Option<&str>) -> Option<PromptReply> {
        let mut child = spawn_helper(&self.program, token).ok()?;
        let mut line = serde_json::to_vec(&request).ok()?;
        line.push(b'\n');
        let mut stdin = child.stdin.take()?;
        stdin.write_all(&line).await.ok()?;
        let mut reply = Vec::new();
        child
            .stdout
            .take()?
            .take(MAX_REPLY_BYTES)
            .read_to_end(&mut reply)
            .await
            .ok()?;
        if !child.wait().await.ok()?.success() {
            return None;
        }
        drop(stdin);
        serde_json::from_slice(&reply).ok()
    }

    async fn allow_or_deny(&self, request: PromptRequest, token: Option<&str>) -> Answer {
        match self.ask(request, token).await {
            Some(PromptReply::Allow) => Answer::Allow,
            Some(PromptReply::Deny) => Answer::Deny,
            _ => Answer::Unavailable,
        }
    }
}

impl Prompter for GuiPrompter {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice> {
        Box::pin(async move {
            let offered: Vec<String> = p.providers.iter().map(|c| c.app_id.clone()).collect();
            match self.ask(PromptRequest::Chooser(p), None).await {
                Some(PromptReply::Picked(id)) if offered.contains(&id) => Choice::Picked(id),
                Some(PromptReply::Cancelled) => Choice::Cancelled,
                _ => Choice::Unavailable,
            }
        })
    }

    fn connect(&self, p: ConnectionPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(async move {
            let token = p.activation_token.clone();
            self.allow_or_deny(PromptRequest::Connection(p), token.as_deref())
                .await
        })
    }

    fn call(&self, p: CallPrompt) -> BoxFuture<'_, Answer> {
        Box::pin(self.allow_or_deny(PromptRequest::Call(p), None))
    }

    fn not_running(&self, p: NotRunningPrompt) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            matches!(
                self.ask(PromptRequest::NotRunning(p), None).await,
                Some(PromptReply::Closed)
            )
        })
    }
}
