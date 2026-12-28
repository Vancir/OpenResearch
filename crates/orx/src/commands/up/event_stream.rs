use super::*;
use agents::transcript::{WireMessage, WirePart};
use remote::events::relay::PrefixMode;
use serde_json::value::RawValue;
use system::clock::paced;

pub(super) const KEEP_ALIVE: Duration = Duration::from_secs(15);

pub(super) async fn events(State(state): State<Server>, headers: HeaderMap) -> Response {
    let Ok(client) = state.runs.event_client() else {
        return axum::http::StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let prefixes = PrefixMode::from_headers(&headers);
    let stream = futures::stream::unfold(
        (subscribe(&state, prefixes), client),
        |(mut rx, client)| async move {
            let TaggedEvent { event, data } = rx.recv().await?;
            let event = Event::default().event(event).data(data.get());
            Some((Ok::<_, Infallible>(event), (rx, client)))
        },
    );
    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(paced(KEEP_ALIVE)))
        .into_response()
}

pub(super) struct Subscription {
    rx: mpsc::Receiver<Arc<UiEvent>>,
    prefixes: Option<Prefixes>,
}

impl Subscription {
    pub(super) async fn recv(&mut self) -> Option<TaggedEvent> {
        loop {
            let event = self.rx.recv().await?;
            let encoded = match &mut self.prefixes {
                Some(recent) => incremental(&event, recent),
                None => tagged(&event),
            };
            if encoded.is_some() {
                return encoded;
            }
        }
    }
}

pub(super) fn subscribe(state: &Server, prefixes: PrefixMode) -> Subscription {
    let (tx, rx) = mpsc::channel(16);
    // Subscribed before the snapshot, so no run change between them is lost.
    let engine = state.runs.runs.clone();
    let runs = Some(engine.events());
    let chat = state.events.subscribe();
    tokio::spawn(forward_chat_events(chat, tx.clone()));
    tokio::spawn(event_loop(tx, engine, runs));
    Subscription {
        rx,
        prefixes: (prefixes != PrefixMode::Full).then(|| Prefixes {
            mode: prefixes,
            recent: Vec::new(),
            overflow: Vec::new(),
            large: None,
        }),
    }
}

async fn forward_chat_events(
    mut chat_rx: tokio::sync::broadcast::Receiver<Arc<UiEvent>>,
    tx: mpsc::Sender<Arc<UiEvent>>,
) {
    loop {
        let event = tokio::select! {
            _ = tx.closed() => return,
            event = chat_rx.recv() => event,
        };
        match event {
            Ok(event) => {
                if tx.send(event).await.is_err() {
                    return;
                }
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                if tx.send(UiEvent::ResyncRequired {}.into()).await.is_err() {
                    break;
                }
                continue;
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
        }
    }
}

#[derive(Default)]
pub(super) struct EventCursor {
    projects: HashMap<String, i64>,
    experiments: HashMap<String, i64>,
    experiments_read_at: Option<std::time::Instant>,
    files: HashMap<String, u64>,
    runs: HashMap<String, String>,
    tailed: HashSet<String>,
    followed: HashMap<String, Box<dyn Send>>,
    log_offsets: HashMap<String, u64>,
    log_generations: HashMap<String, String>,
    chat_shown_runs: Option<Value>,
    update: Option<updates::UpdateStatus>,
    update_sampled_at: Option<std::time::Instant>,
}

pub(super) const UPDATE_SAMPLE_INTERVAL: Duration = Duration::from_secs(10);

async fn event_loop(
    tx: mpsc::Sender<Arc<UiEvent>>,
    engine: Arc<::runs::Runs>,
    mut runs: Option<tokio::sync::broadcast::Receiver<::runs::RunEvent>>,
) {
    use ::runs::RunEvent;
    use tokio::sync::broadcast::error::RecvError;
    let period = Duration::from_millis(500);
    let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut cursor = EventCursor::default();
    let mut first = true;
    let mut store = None;
    loop {
        let event = if first {
            None
        } else {
            // An idle store never sends, so a failed send can't be the only
            // disconnect signal — watch the receiver side too or the loop
            // leaks per closed EventSource.
            tokio::select! {
                _ = tick.tick() => None,
                _ = tx.closed() => return,
                event = async {
                    match runs.as_mut() {
                        Some(receiver) => receiver.recv().await,
                        None => std::future::pending().await,
                    }
                } => Some(event),
            }
        };
        match &event {
            Some(Ok(RunEvent::Monitor { event, .. })) => {
                if tx
                    .send(UiEvent::RunMonitor(event.as_ref().clone()).into())
                    .await
                    .is_err()
                {
                    return;
                }
            }
            Some(Ok(RunEvent::Grew { run_id, len, .. })) => {
                let event = UiEvent::RunLog {
                    run_id: run_id.clone(),
                    data_base64: String::new(),
                    offset: *len,
                    generation: None,
                };
                if tx.send(event.into()).await.is_err() {
                    return;
                }
                continue;
            }
            Some(Ok(RunEvent::Spend)) => {
                if tx.send(UiEvent::UsageChanged {}.into()).await.is_err() {
                    return;
                }
                continue;
            }
            Some(Ok(RunEvent::Notices { .. } | RunEvent::FlagReview { .. })) => continue,
            Some(Err(RecvError::Closed)) => {
                runs = None;
                continue;
            }
            _ => {}
        }
        if tx.is_closed() {
            return;
        }
        let engine = engine.clone();
        let collected = tokio::task::spawn_blocking(move || {
            let opening = store.is_none();
            let connection = match store.map_or_else(Store::open, Ok) {
                Ok(connection) => connection,
                Err(error) => {
                    eprintln!("orx up: could not open the dashboard event store: {error:#}");
                    return (cursor, None, Vec::new());
                }
            };
            let mut batch = if opening || event.is_none() {
                collect_events(&connection, &engine, &mut cursor).unwrap_or_default()
            } else {
                Vec::new()
            };
            if opening || event.is_some() {
                let event = event.filter(|_| !opening).and_then(std::result::Result::ok);
                batch.extend(
                    run_events(&connection, &engine, &mut cursor, event).unwrap_or_default(),
                );
            }
            (cursor, Some(connection), batch)
        })
        .await;
        let (next, connection, batch) = match collected {
            Ok(collected) => collected,
            Err(error) => {
                eprintln!("orx up: could not collect dashboard events: {error}");
                return;
            }
        };
        cursor = next;
        store = connection;
        first = false;
        for ev in batch {
            if tx.send(ev.into()).await.is_err() {
                return;
            }
        }
    }
}

#[derive(Deserialize)]
pub(super) struct TaggedEvent {
    pub(super) event: String,
    pub(super) data: Box<RawValue>,
}

struct Prefix {
    session: String,
    event: Arc<UiEvent>,
    bytes: usize,
}

const RECENT_BYTES: usize = 1024 * 1024;
const OVERFLOW_BYTES: usize = 3 * RECENT_BYTES;
const LARGE_BYTES: usize = 8 * RECENT_BYTES;

const POOL_BYTES: usize = RECENT_BYTES + OVERFLOW_BYTES + LARGE_BYTES;
const RECENT_COUNT: usize = 8;
const OVERFLOW_COUNT: usize = 24;

struct Prefixes {
    mode: PrefixMode,
    large: Option<Prefix>,
    recent: Vec<Prefix>,
    overflow: Vec<Prefix>,
}

impl Prefixes {
    fn limit(&self) -> usize {
        match self.mode {
            PrefixMode::Full | PrefixMode::Recent => RECENT_BYTES,
            PrefixMode::Extended | PrefixMode::Multipart => OVERFLOW_BYTES,
            PrefixMode::Large | PrefixMode::Pooled => LARGE_BYTES,
        }
    }

    fn take(&mut self, session: &str) -> Option<Prefix> {
        if self.large.as_ref().is_some_and(|p| p.session == session) {
            return self.large.take();
        }
        let take = |entries: &mut Vec<Prefix>| {
            entries
                .iter()
                .position(|p| p.session == session)
                .map(|i| entries.remove(i))
        };
        take(&mut self.recent).or_else(|| take(&mut self.overflow))
    }

    fn spill(&mut self, entry: Prefix) {
        if self.mode >= PrefixMode::Extended
            && self.overflow.len() < OVERFLOW_COUNT
            && self.overflow.iter().map(|p| p.bytes).sum::<usize>() + entry.bytes <= OVERFLOW_BYTES
        {
            self.overflow.push(entry);
        }
    }

    fn insert(&mut self, entry: Prefix) {
        if self.mode == PrefixMode::Pooled {
            if self.recent.len() < RECENT_COUNT + OVERFLOW_COUNT + 1
                && self.recent.iter().map(|p| p.bytes).sum::<usize>() + entry.bytes <= POOL_BYTES
            {
                self.recent.push(entry);
            }
            return;
        }
        if entry.bytes > OVERFLOW_BYTES {
            self.large = Some(entry);
            return;
        }
        if entry.bytes > RECENT_BYTES {
            return self.spill(entry);
        }
        while self.recent.len() >= RECENT_COUNT
            || self.recent.iter().map(|p| p.bytes).sum::<usize>() + entry.bytes > RECENT_BYTES
        {
            let oldest = self.recent.remove(0);
            self.spill(oldest);
        }
        self.recent.push(entry);
    }
}

fn append_data(previous: &Arc<UiEvent>, event: &UiEvent) -> Option<Box<RawValue>> {
    let UiEvent::ChatMessage {
        message: old,
        encoding: old_encoding,
        ..
    } = previous.as_ref()
    else {
        return None;
    };
    let UiEvent::ChatMessage {
        session_id,
        message,
        encoding,
    } = event
    else {
        return None;
    };
    let prior = old.parts.last()?;
    let part = message.parts.last()?;
    if message.id != old.id || part.id != prior.id || encoding.head.get() != old_encoding.head.get()
    {
        return None;
    }
    let suffix = part.text.as_deref()?.strip_prefix(prior.text.as_deref()?)?;
    let tail = WirePart {
        id: part.id.clone(),
        kind: part.kind.clone(),
        text: Some(suffix.to_owned()),
        phase: part.phase,
        tool: part.tool.clone(),
        state: part.state.clone(),
        prompt: part.prompt.clone(),
        children: part.children.clone(),
        orx: part.orx.clone(),
        sent_at: part.sent_at,
    };
    let delta = WireMessage {
        id: message.id.clone(),
        role: message.role.clone(),
        parts: vec![tail],
        created_at: message.created_at,
        completed_at: message.completed_at,
        parent_id: message.parent_id.clone(),
    };
    Some(message_frame(session_id, &delta, "chat.message.append", None, false)?.data)
}

fn incremental(event: &Arc<UiEvent>, cache: &mut Prefixes) -> Option<TaggedEvent> {
    let UiEvent::ChatMessage {
        session_id,
        message,
        encoding,
    } = event.as_ref()
    else {
        if matches!(event.as_ref(), UiEvent::ResyncRequired {}) {
            cache.recent.clear();
            cache.large = None;
            cache.overflow.clear();
        }
        return tagged(event);
    };
    let prior = cache.take(session_id);
    let Some((part, preceding)) = message.parts.split_last() else {
        return tagged(event);
    };
    let Some(text) = part
        .text
        .as_deref()
        .filter(|_| message.role == "assistant" && part.kind == "text")
    else {
        return tagged(event);
    };
    if text.len() > cache.limit() || (!preceding.is_empty() && cache.mode < PrefixMode::Multipart) {
        return tagged(event);
    }
    let head_bytes = if preceding.is_empty() {
        None
    } else {
        let Some(head) = encoding
            .head
            .get_or_init(|| match serde_json::to_vec(preceding) {
                Ok(head) => (head.len() + text.len() <= LARGE_BYTES).then_some(head),
                Err(error) => {
                    eprintln!("orx up: could not encode the preceding message parts: {error}");
                    None
                }
            })
        else {
            return tagged(event);
        };
        Some(head.len())
    };
    let bytes = text.len() + head_bytes.unwrap_or(0);
    if bytes > cache.limit() {
        return tagged(event);
    }
    let append = prior.and_then(|p| {
        let (base, data) = encoding
            .append
            .get_or_init(|| {
                let data = append_data(&p.event, event)?;
                Some((Arc::downgrade(&p.event), data))
            })
            .as_ref()?;
        (base.as_ptr() == Arc::as_ptr(&p.event)).then(|| TaggedEvent {
            event: "chat.message.append".into(),
            data: data.clone(),
        })
    });
    let frame = append.or_else(|| {
        message_frame(
            session_id,
            message,
            "chat.message",
            head_bytes,
            cache.mode == PrefixMode::Pooled,
        )
    })?;
    if message.completed_at.is_none() {
        cache.insert(Prefix {
            session: session_id.clone(),
            event: Arc::clone(event),
            bytes,
        });
    }
    Some(frame)
}

fn message_frame(
    session_id: &str,
    message: &WireMessage,
    event: &str,
    head_bytes: Option<usize>,
    pooled: bool,
) -> Option<TaggedEvent> {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Data<'a> {
        session_id: &'a str,
        message: &'a WireMessage,
        #[serde(skip_serializing_if = "Option::is_none")]
        head_bytes: Option<usize>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        pooled: bool,
    }

    match serde_json::value::to_raw_value(&Data {
        session_id,
        message,
        head_bytes,
        pooled,
    }) {
        Ok(data) => Some(TaggedEvent {
            event: event.into(),
            data,
        }),
        Err(error) => {
            eprintln!("orx up: could not encode a chat message: {error}");
            None
        }
    }
}

fn tagged(event: &UiEvent) -> Option<TaggedEvent> {
    if let UiEvent::ChatMessage {
        session_id,
        message,
        ..
    } = event
    {
        return message_frame(session_id, message, "chat.message", None, false);
    }
    match serde_json::to_string(event).and_then(|event| serde_json::from_str(&event)) {
        Ok(tagged) => Some(tagged),
        Err(error) => {
            eprintln!("orx up: could not encode a dashboard event: {error}");
            None
        }
    }
}

fn collect_events(
    store: &Store,
    engine: &::runs::Runs,
    cursor: &mut EventCursor,
) -> Result<Vec<UiEvent>> {
    let mut out = Vec::new();

    let sampled_update = cursor
        .update_sampled_at
        .is_none_or(|at| at.elapsed() >= UPDATE_SAMPLE_INTERVAL)
        .then(|| {
            cursor.update_sampled_at = Some(std::time::Instant::now());
            updates::status()
        })
        .filter(|update| cursor.update.as_ref() != Some(update));
    if let Some(update) = &sampled_update {
        out.push(UiEvent::UpdateStatus(update.clone()));
    }

    let read_at = std::time::Instant::now();
    let read_experiments = cursor
        .experiments_read_at
        .is_none_or(::runs::experiments_may_differ_since);
    for project in projects::list(store)? {
        let project_changed = cursor.projects.get(&project.id) != Some(&project.updated_at);
        if project_changed {
            out.push(UiEvent::ProjectUpdated {
                project: Box::new(ProjectView::of(project.clone())),
            });
        }
        if read_experiments || project_changed {
            push_experiment_events(store, &project.id, cursor, &mut out)?;
        }
        cursor
            .projects
            .insert(project.id.clone(), project.updated_at);
        let fp = projects::artifacts::fingerprint(&project);
        if cursor.files.get(&project.id) != Some(&fp) {
            cursor.files.insert(project.id.clone(), fp);
            out.push(UiEvent::FilesUpdated {
                project_id: project.id.to_string(),
            });
        }
    }

    if read_experiments {
        cursor.experiments_read_at = Some(read_at);
    }

    let mut log_budget: u64 = 2_000_000;
    let tailed: Vec<String> = cursor.tailed.iter().cloned().collect();
    for run_id in tailed {
        let delta = push_log_delta(&run_id, cursor, &mut out, &mut log_budget);
        let live = cursor
            .runs
            .get(&run_id)
            .is_some_and(|status| !is_terminal_status(status));
        if !live && !delta {
            cursor.tailed.remove(&run_id);
        }
    }
    push_chat_run_events(store, engine, cursor, &mut out)?;
    if let Some(update) = sampled_update {
        cursor.update = Some(update);
    }
    Ok(out)
}

fn push_chat_run_events(
    store: &Store,
    engine: &::runs::Runs,
    cursor: &mut EventCursor,
    out: &mut Vec<UiEvent>,
) -> Result<()> {
    let shown_runs = serde_json::to_value(engine.shown_runs(store)?)?;
    if cursor.chat_shown_runs.as_ref() != Some(&shown_runs) {
        out.push(UiEvent::ChatRuns {});
        cursor.chat_shown_runs = Some(shown_runs);
    }
    Ok(())
}

fn run_events(
    store: &Store,
    engine: &::runs::Runs,
    cursor: &mut EventCursor,
    event: Option<::runs::RunEvent>,
) -> Result<Vec<UiEvent>> {
    use ::runs::RunEvent;
    let first = event.is_none() && cursor.runs.is_empty();
    let runs = match &event {
        None => ::runs::Runs::find(store, ::runs::Find::Latest(200))?,
        Some(RunEvent::Changed { run_id, .. } | RunEvent::LogCollection { run_id }) => {
            ::runs::Runs::find(store, ::runs::Find::Id(run_id))?
        }
        Some(RunEvent::Host { alias, root, state }) => {
            return Ok(vec![UiEvent::HostUpdated(
                ::runs::commands::engine::host_view(store, alias, root, state)?,
            )])
        }
        Some(RunEvent::Monitor { run_id, .. }) => {
            let Some(run) = ::runs::Runs::find(store, ::runs::Find::Id(run_id))?.pop() else {
                return Ok(Vec::new());
            };
            return Ok(vec![UiEvent::RunUpdated {
                run: engine.api_run(store, &run)?,
            }]);
        }
        Some(
            RunEvent::Grew { .. }
            | RunEvent::Notices { .. }
            | RunEvent::FlagReview { .. }
            | RunEvent::Spend,
        ) => return Ok(Vec::new()),
    };
    let mut out = Vec::new();
    if event.is_none() {
        for (alias, root, state) in remote::transport::host_roots(store)? {
            out.push(UiEvent::HostUpdated(::runs::commands::engine::host_view(
                store, &alias, &root, &state,
            )?));
        }
    }
    for run in runs {
        if !cursor.runs.contains_key(&run.id) {
            let start = if first && is_terminal_status(&run.status) {
                log_size(&run.id)
            } else {
                0
            };
            cursor.log_offsets.insert(run.id.clone(), start);
        }
        cursor.runs.insert(run.id.clone(), run.status.clone());
        cursor.tailed.insert(run.id.clone());
        if compute::handle::is_engine_row(&run) && !is_terminal_status(&run.status) {
            if !cursor.followed.contains_key(&run.id) {
                if let Ok(follow) = engine.follow_log(&run.id) {
                    cursor.followed.insert(run.id.clone(), follow);
                }
            }
        } else {
            cursor.followed.remove(&run.id);
        }
        out.push(UiEvent::RunUpdated {
            run: engine.api_run(store, &run)?,
        });
    }
    push_chat_run_events(store, engine, cursor, &mut out)?;
    Ok(out)
}

fn push_experiment_events(
    store: &Store,
    project_id: &str,
    cursor: &mut EventCursor,
    out: &mut Vec<UiEvent>,
) -> Result<()> {
    for exp in ::runs::experiments(store, project_id)? {
        if cursor.experiments.get(&exp.id) != Some(&exp.updated_at) {
            cursor.experiments.insert(exp.id.clone(), exp.updated_at);
            out.push(UiEvent::ExperimentUpdated { experiment: exp });
        }
    }
    Ok(())
}

fn push_log_delta(
    run_id: &str,
    cursor: &mut EventCursor,
    out: &mut Vec<UiEvent>,
    budget: &mut u64,
) -> bool {
    let offset = *cursor.log_offsets.entry(run_id.to_owned()).or_insert(0);
    let expected = cursor.log_generations.get(run_id).map(String::as_str);
    let Ok(snapshot) = remote::ssh::service::logs::read(run_id, offset, *budget, expected) else {
        return false;
    };
    let reset = expected.is_some_and(|generation| generation != snapshot.generation)
        || snapshot.offset != offset;
    if snapshot.bytes.is_empty() && !reset {
        return false;
    }
    *budget -= snapshot.bytes.len() as u64;
    cursor.log_offsets.insert(
        run_id.to_owned(),
        snapshot.offset + snapshot.bytes.len() as u64,
    );
    cursor
        .log_generations
        .insert(run_id.to_owned(), snapshot.generation.clone());
    out.push(UiEvent::RunLog {
        run_id: run_id.to_owned(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(&snapshot.bytes),
        offset: snapshot.offset,
        generation: Some(snapshot.generation),
    });
    true
}

fn log_size(run_id: &str) -> u64 {
    remote::ssh::service::logs::read(run_id, 0, 0, None).map_or(0, |snapshot| snapshot.size)
}
