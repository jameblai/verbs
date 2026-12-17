use super::{Inner, MAX_OPEN_CONNECTION_REQUESTS, MAX_OPEN_REQUESTS, State, access_denied};
use crate::store::ClientKey;
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio_util::sync::CancellationToken;
use zbus::fdo;
use zbus::object_server::ResponseDispatchNotifier;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Status {
    Success = 0,
    Denied = 1,
    Ended = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Reason {
    Cancelled,
    Failed,
    NotRunning,
    PromptUnavailable,
}

impl Reason {
    fn as_str(self) -> &'static str {
        match self {
            Reason::Cancelled => "cancelled",
            Reason::Failed => "failed",
            Reason::NotRunning => "not_running",
            Reason::PromptUnavailable => "prompt_unavailable",
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct Outcome {
    pub(super) status: Status,
    pub(super) results: Vec<(&'static str, String)>,
}

impl Outcome {
    pub(super) fn success(key: &'static str, value: String) -> Outcome {
        Outcome {
            status: Status::Success,
            results: vec![(key, value)],
        }
    }
    pub(super) fn denied() -> Outcome {
        Outcome {
            status: Status::Denied,
            results: vec![],
        }
    }
    pub(super) fn ended(reason: Reason) -> Outcome {
        Outcome {
            status: Status::Ended,
            results: vec![("reason", reason.as_str().into())],
        }
    }
    pub(super) fn failed(message: &str) -> Outcome {
        Outcome {
            status: Status::Ended,
            results: vec![
                ("reason", Reason::Failed.as_str().into()),
                ("error_message", message.into()),
            ],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RequestKind {
    Connection,
    Invoke,
}

#[derive(Clone)]
pub(super) struct RequestHandle {
    pub(super) serial: u64,
    pub(super) cancel: CancellationToken,
    pub(super) prompt_open: Arc<AtomicBool>,
}

pub(super) struct OpenRequest {
    client: ClientKey,
    kind: RequestKind,
    pub(super) handle: RequestHandle,
}

pub(super) struct PromptOpen<'a>(&'a AtomicBool);

impl PromptOpen<'_> {
    pub(super) fn new(flag: &AtomicBool) -> PromptOpen<'_> {
        flag.store(true, Ordering::SeqCst);
        PromptOpen(flag)
    }
}

impl Drop for PromptOpen<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl State {
    fn open_requests<'a>(&'a self, client: &'a ClientKey) -> impl Iterator<Item = &'a OpenRequest> {
        self.peers
            .values()
            .flat_map(|peer| peer.requests.values())
            .filter(move |r| &r.client == client)
    }
}

impl Inner {
    async fn finish_if_open(&self, sender: &str, request_id: &str, serial: u64, outcome: Outcome) {
        let still_open = {
            let mut st = self.state.lock().unwrap();
            match st.peers.get_mut(sender) {
                Some(peer)
                    if peer.requests.get(request_id).is_some_and(|r| {
                        r.handle.serial == serial && !r.handle.cancel.is_cancelled()
                    }) =>
                {
                    peer.requests.remove(request_id);
                    true
                }
                _ => false,
            }
        };
        if still_open {
            self.emit_finished(sender, request_id, &outcome).await;
        }
    }

    pub(super) fn withdraw_request(&self, st: &mut State, r: &OpenRequest) {
        r.handle.cancel.cancel();
        if r.handle.prompt_open.load(Ordering::SeqCst) {
            self.start_denial_cooldown_locked(st, &r.client);
        }
    }
}

fn add_request(
    st: &mut State,
    sender: &str,
    request_id: &str,
    client: &ClientKey,
    kind: RequestKind,
) -> RequestHandle {
    st.serial += 1;
    let handle = RequestHandle {
        serial: st.serial,
        cancel: CancellationToken::new(),
        prompt_open: Arc::new(AtomicBool::new(false)),
    };
    let request = OpenRequest {
        client: client.clone(),
        kind,
        handle: handle.clone(),
    };
    st.peers
        .get_mut(sender)
        .unwrap()
        .requests
        .insert(request_id.to_string(), request);
    handle
}

pub(super) fn start_request<T, Run>(
    inner: &Arc<Inner>,
    sender: String,
    request_id: String,
    client: &ClientKey,
    kind: RequestKind,
    prepare: impl FnOnce(&mut State) -> fdo::Result<T>,
    run: impl FnOnce(T, RequestHandle) -> Run,
) -> fdo::Result<ResponseDispatchNotifier<()>>
where
    Run: Future<Output = Outcome> + Send + 'static,
{
    let (prepared, request) = {
        let mut st = inner.state.lock().unwrap();
        let peer = st
            .peers
            .get(&sender)
            .ok_or_else(|| access_denied("unknown caller"))?;
        if peer.requests.contains_key(&request_id) {
            return Err(fdo::Error::InvalidArgs("request ID already in use".into()));
        }
        let open = |kind_only: Option<RequestKind>| {
            st.open_requests(client)
                .filter(|r| kind_only.is_none_or(|k| r.kind == k))
                .count()
        };
        if kind == RequestKind::Connection
            && open(Some(RequestKind::Connection)) >= MAX_OPEN_CONNECTION_REQUESTS
        {
            return Err(fdo::Error::LimitsExceeded(
                "a connection request is already open".into(),
            ));
        }
        if open(None) >= MAX_OPEN_REQUESTS {
            return Err(fdo::Error::LimitsExceeded("too many open requests".into()));
        }
        let prepared = prepare(&mut st)?;
        (
            prepared,
            add_request(&mut st, &sender, &request_id, client, kind),
        )
    };
    let cancel = request.cancel.clone();
    let serial = request.serial;
    let outcome = run(prepared, request);
    let inner = inner.clone();
    let (reply, sent) = ResponseDispatchNotifier::new(());
    tokio::spawn(async move {
        sent.await;
        let outcome = tokio::select! {
            biased;
            _ = cancel.cancelled() => return,
            outcome = outcome => outcome,
        };
        inner
            .finish_if_open(&sender, &request_id, serial, outcome)
            .await;
    });
    Ok(reply)
}
