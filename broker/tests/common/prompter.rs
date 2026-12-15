use std::sync::{Arc, Mutex};
use verbs_broker::prompt::{
    Answer, BoxFuture, CallPrompt, ChooserPrompt, Choice, ConnectionPrompt, NotRunningPrompt, Prompter,
};

#[derive(Default)]
pub struct Recorded {
    pub calls: Vec<CallPrompt>,
    pub connections: Vec<ConnectionPrompt>,
}

pub struct ScriptedPrompter {
    pub answer: Mutex<Answer>,
    pub never_answer: Mutex<bool>,
    pub seen: Mutex<Recorded>,
}

impl ScriptedPrompter {
    pub fn new(answer: Answer) -> Arc<ScriptedPrompter> {
        Arc::new(ScriptedPrompter { answer: Mutex::new(answer), never_answer: Mutex::new(false), seen: Mutex::default() })
    }
    pub fn set(&self, a: Answer) {
        *self.answer.lock().unwrap() = a;
    }
    pub fn set_never_answer(&self, b: bool) {
        *self.never_answer.lock().unwrap() = b;
    }
    async fn answer(&self) -> Answer {
        if *self.never_answer.lock().unwrap() {
            std::future::pending::<()>().await;
        }
        *self.answer.lock().unwrap()
    }
}

impl Prompter for ScriptedPrompter {
    fn choose(&self, p: ChooserPrompt) -> BoxFuture<'_, Choice> {
        Box::pin(async move {
            let first = p.providers.first().map(|x| x.app_id.clone());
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
    fn not_running(&self, _: NotRunningPrompt) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}
