use super::{tagged, TaggedEvent, UiEvent};
use agents::transcript::{WireMessage, WirePart};
use std::collections::VecDeque;
use std::sync::Arc;

const MAX_SESSIONS: usize = 16;
const MAX_BYTES: usize = 512 * 1024;
const SNAPSHOT_INTERVAL: u8 = 64;

#[derive(serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(in crate::commands::up) struct ChatDelta<'a> {
    session_id: &'a str,
    revision: u64,
    base: Option<u64>,
    keep: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    append: Option<&'a str>,
    message: &'a WireMessage,
}

#[derive(Default)]
pub(super) struct Encoder {
    revision: u64,
    recent: VecDeque<Snapshot>,
}

struct Snapshot {
    session_id: String,
    message_id: String,
    event: Option<Arc<UiEvent>>,
    revision: u64,
    patches: u8,
    bytes: usize,
}

impl Encoder {
    pub(super) fn encode(&mut self, event: Arc<UiEvent>) -> Option<TaggedEvent> {
        if matches!(*event, UiEvent::ResyncRequired {}) {
            self.recent.clear();
        }
        let UiEvent::ChatMessage {
            session_id,
            message,
        } = event.as_ref()
        else {
            return tagged(&event);
        };
        if message.role != "assistant" {
            return tagged(&event);
        }
        let previous = self
            .recent
            .iter()
            .position(|entry| &entry.session_id == session_id)
            .and_then(|i| self.recent.remove(i))
            .filter(|entry| entry.message_id == message.id);
        if message.completed_at.is_some() {
            return tagged(&event);
        }
        if previous.as_ref().is_some_and(|entry| entry.event.is_none()) {
            self.recent.extend(previous);
            return tagged(&event);
        }
        self.revision += 1;
        let mut base = None;
        let mut patches = 0;
        let mut bytes = 0;
        let mut keep = 0;
        let mut append = None;
        if let Some((entry, old)) = previous
            .as_ref()
            .filter(|entry| entry.patches + 1 < SNAPSHOT_INTERVAL)
            .and_then(|entry| match entry.event.as_deref()? {
                UiEvent::ChatMessage { message, .. } => Some((entry, message)),
                _ => None,
            })
        {
            keep = old
                .parts
                .iter()
                .zip(&message.parts)
                .take_while(|(a, b)| a == b)
                .count();
            if let Some(extra) = old
                .parts
                .get(keep)
                .zip(message.parts.get(keep))
                .and_then(|(a, b)| appended_text(a, b))
            {
                keep += 1;
                append = Some(extra);
            }
            if keep != 0 {
                base = Some(entry.revision);
                patches = entry.patches + 1;
                bytes = entry.bytes;
            }
        }
        let suffix = (keep > 0).then(|| WireMessage {
            parts: message.parts[keep..].to_vec(),
            id: message.id.clone(),
            role: message.role.clone(),
            created_at: message.created_at,
            completed_at: message.completed_at,
            parent_id: message.parent_id.clone(),
        });
        let delta = ChatDelta {
            session_id,
            revision: self.revision,
            base,
            keep,
            append,
            message: suffix.as_ref().unwrap_or(message),
        };
        let data = match serde_json::value::to_raw_value(&delta) {
            Ok(data) => data,
            Err(error) => {
                eprintln!("orx up: could not encode a chat delta: {error}");
                return tagged(&event);
            }
        };
        bytes += data.get().len();
        let frame = if bytes > MAX_BYTES {
            tagged(&event)
        } else {
            Some(TaggedEvent {
                event: "chat.delta".into(),
                data,
            })
        };
        if self.recent.len() == MAX_SESSIONS {
            self.recent.pop_front();
        }
        self.recent.push_back(Snapshot {
            session_id: session_id.clone(),
            message_id: message.id.clone(),
            event: (bytes <= MAX_BYTES).then_some(event),
            revision: self.revision,
            patches,
            bytes,
        });
        frame
    }
}

fn appended_text<'a>(old: &WirePart, new: &'a WirePart) -> Option<&'a str> {
    let plain = |part: &WirePart| {
        matches!(
            part,
            WirePart {
                id: _, kind: _, text: Some(_), phase: _, tool: None, state: None, prompt: None,
                children, orx: None, sent_at: None,
            } if children.is_empty()
        )
    };
    if old.id != new.id
        || old.kind != new.kind
        || old.phase != new.phase
        || !matches!(old.kind.as_str(), "text" | "reasoning")
        || !plain(old)
        || !plain(new)
    {
        return None;
    }
    new.text.as_deref()?.strip_prefix(old.text.as_deref()?)
}
