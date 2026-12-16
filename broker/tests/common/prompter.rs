use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::watch;
use verbs_broker::prompt::{
    Answer, BoxFuture, CallPrompt, Choice, ChooserPrompt, ConnectionPrompt, NotRunningPrompt,
    Prompter,
};

#[derive(Default)]
pub struct Recorded {
    pub calls: Vec<(Instant, CallPrompt)>,
    pub connections: Vec<ConnectionPrompt>,
    pub choosers: Vec<ChooserPrompt>,
    pub not_running: Vec<Instant>,
}

pub struct ScriptedPrompter {
    pub answer: Mutex<Answer>,
    held: watch::Sender<bool>,
    open: AtomicUsize,
    pub seen: Mutex<Recorded>,
}

struct OpenPrompt<'a>(&'a AtomicUsize);

impl Drop for OpenPrompt<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl ScriptedPrompter {
    pub fn new(answer: Answer) -> Arc<ScriptedPrompter> {
        Arc::new(ScriptedPrompter {
            answer: Mutex::new(answer),
            held: watch::channel(false).0,
            open: AtomicUsize::new(0),
            seen: Mutex::default(),
        })
    }

    pub fn set(&self, a: Answer) {
        *self.answer.lock().unwrap() = a;
    }

    /// Leaves prompts open, unanswered, until [`ScriptedPrompter::release`].
    pub fn hold(&self) {
        self.held.send_replace(true);
    }

    pub fn release(&self) {
        self.held.send_replace(false);
    }

    pub fn open_prompts(&self) -> usize {
        self.open.load(Ordering::SeqCst)
    }

    pub fn call_prompts(&self) -> Vec<CallPrompt> {
        self.seen
            .lock()
            .unwrap()
            .calls
            .iter()
            .map(|(_, p)| p.clone())
            .collect()
    }

    pub fn not_running_windows(&self) -> Vec<Instant> {
        self.seen.lock().unwrap().not_running.clone()
    }

    pub fn connection_prompts(&self) -> Vec<ConnectionPrompt> {
        self.seen.lock().unwrap().connections.clone()
    }

    async fn answer(&self) -> Answer {
        self.open.fetch_add(1, Ordering::SeqCst);
        let _open = OpenPrompt(&self.open);
        let _ = self.held.subscribe().wait_for(|held| !*held).await;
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
            self.seen.lock().unwrap().calls.push((Instant::now(), p));
            self.answer().await
        })
    }

    fn not_running(&self, _: NotRunningPrompt) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            self.seen.lock().unwrap().not_running.push(Instant::now());
            self.answer().await != Answer::Unavailable
        })
    }
}
