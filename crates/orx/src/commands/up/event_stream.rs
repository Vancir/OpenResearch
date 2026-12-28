use super::*;
use remote::events::relay::{PrefixMode, OVERFLOW_HEADER, PREFIXES_HEADER};
use serde_json::value::RawValue;
use system::clock::paced;

pub(super) const KEEP_ALIVE: Duration = Duration::from_secs(15);

pub(super) async fn events(State(state): State<Server>, headers: HeaderMap) -> Response {
    let Ok(client) = state.runs.event_client() else {
        return axum::http::StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let enabled = |key: &str| headers.get(key).is_some_and(|value| value == "1");
    let prefixes = PrefixMode::new(enabled(PREFIXES_HEADER), enabled(OVERFLOW_HEADER));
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
        prefixes: match prefixes {
            PrefixMode::Full => None,
            PrefixMode::Recent => Some(Prefixes::default()),
            PrefixMode::Extended => Some(Prefixes {
                recent: Vec::new(),
                overflow: Some(Vec::new()),
            }),
        },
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
    message: String,
    part: String,
    text: String,
}

const RECENT_BYTES: usize = 1024 * 1024;
const OVERFLOW_BYTES: usize = 3 * RECENT_BYTES;

#[derive(Default)]
struct Prefixes {
    recent: Vec<Prefix>,
    overflow: Option<Vec<Prefix>>,
}

impl Prefixes {
    fn take(&mut self, session: &str) -> Option<Prefix> {
        let take = |entries: &mut Vec<Prefix>| {
            entries
                .iter()
                .position(|p| p.session == session)
                .map(|i| entries.remove(i))
        };
        take(&mut self.recent).or_else(|| self.overflow.as_mut().and_then(take))
    }

    fn spill(&mut self, entry: Prefix) {
        if let Some(entries) = &mut self.overflow {
            if entries.len() < 24
                && entries.iter().map(|p| p.text.len()).sum::<usize>() + entry.text.len()
                    <= OVERFLOW_BYTES
            {
                entries.push(entry);
            }
        }
    }

    fn insert(&mut self, entry: Prefix) {
        if entry.text.len() > RECENT_BYTES {
            return self.spill(entry);
        }
        while self.recent.len() >= 8
            || self.recent.iter().map(|p| p.text.len()).sum::<usize>() + entry.text.len()
                > RECENT_BYTES
        {
            let oldest = self.recent.remove(0);
            self.spill(oldest);
        }
        self.recent.push(entry);
    }
}

fn incremental(event: &UiEvent, cache: &mut Prefixes) -> Option<TaggedEvent> {
    let UiEvent::ChatMessage {
        session_id,
        message,
    } = event
    else {
        if matches!(event, UiEvent::ResyncRequired {}) {
            cache.recent.clear();
            if let Some(entries) = &mut cache.overflow {
                entries.clear();
            }
        }
        return tagged(event);
    };
    let prior = cache.take(session_id);
    let [part] = message.parts.as_slice() else {
        return tagged(event);
    };
    let Some(text) = part
        .text
        .as_deref()
        .filter(|_| message.role == "assistant" && part.kind == "text")
    else {
        return tagged(event);
    };
    if text.len() > RECENT_BYTES && (cache.overflow.is_none() || text.len() > OVERFLOW_BYTES) {
        return tagged(event);
    }
    let (tagged, full) = match prior
        .filter(|p| p.message == message.id && p.part == part.id && text.starts_with(&p.text))
    {
        Some(p) => {
            let mut delta = message.clone();
            let full = delta.parts[0]
                .text
                .replace(text[p.text.len()..].to_owned())?;
            let mut tagged = tagged(&UiEvent::ChatMessage {
                session_id: session_id.clone(),
                message: delta,
            })?;
            tagged.event = "chat.message.append".into();
            (tagged, full)
        }
        None if message.completed_at.is_some() => return tagged(event),
        None => (tagged(event)?, text.to_owned()),
    };
    if message.completed_at.is_none() {
        cache.insert(Prefix {
            session: session_id.clone(),
            message: message.id.clone(),
            part: part.id.clone(),
            text: full,
        });
    }
    Some(tagged)
}

fn tagged(event: &UiEvent) -> Option<TaggedEvent> {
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
