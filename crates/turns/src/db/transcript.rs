use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use diesel::prelude::*;
use store::{BranchScope, Store};
use system::error::Result;
use uuid::Uuid;

use super::links::{load_branch_messages, walk_branch_until, BRANCH_PAGE};

const CACHE_BYTES: usize = 512 * 1024;
const MAX_CONTINUATIONS: usize = 16;
const MAX_APPENDED: i64 = 8;
const MAX_BLOCK: usize = 4096 * 7 / 8;

#[derive(Default)]
struct PathIndex {
    messages: [HashMap<Uuid, i32>; 3],
    other: HashMap<Box<str>, i64>,
    text_bytes: usize,
    head: i64,
}

fn message_uuid(id: &str) -> Option<Uuid> {
    let suffix = id.strip_prefix("msg_")?;
    let uuid = Uuid::try_parse(suffix).ok()?;
    (uuid.hyphenated().encode_lower(&mut Uuid::encode_buffer()) == suffix).then_some(uuid)
}

impl PathIndex {
    fn position(&self, id: &str) -> Option<i64> {
        message_uuid(id)
            .and_then(|key| self.messages.iter().find_map(|block| block.get(&key)))
            .map(|rank| i64::from(*rank))
            .or_else(|| self.other.get(id).copied())
    }

    fn visit(&mut self, id: &str, position: i64) -> bool {
        if let Some(key) = message_uuid(id) {
            let mut target = 0;
            for (index, block) in self.messages.iter().enumerate() {
                if let Some(previous) = block.get(&key) {
                    return i64::from(*previous) == position;
                }
                target = index;
                if block.len() < MAX_BLOCK {
                    break;
                }
            }
            if let Ok(rank) = i32::try_from(position) {
                if !self.other.is_empty() && self.other.contains_key(id) {
                    return false;
                }
                self.messages[target].insert(key, rank);
                return true;
            }
        }
        if let Some(previous) = self.other.get(id) {
            return *previous == position;
        }
        self.text_bytes += id.len();
        self.other.insert(id.into(), position);
        true
    }
}

struct Continuation {
    scope: BranchScope,
    session: String,
    leaf: String,
    path: Arc<Mutex<PathIndex>>,
}

static CONTINUATIONS: Mutex<Vec<Continuation>> = Mutex::new(Vec::new());

impl Continuation {
    fn resume(
        store: &Store,
        scope: &BranchScope,
        session: &str,
        leaf: Option<&str>,
        before: Option<&str>,
    ) -> Result<Option<(Arc<Mutex<PathIndex>>, i64)>> {
        let Some(leaf) = leaf else {
            return Ok(None);
        };
        let mut entry = {
            let mut recent = CONTINUATIONS.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(index) = recent
                .iter()
                .position(|entry| &entry.scope == scope && entry.session == session)
            else {
                return Ok(None);
            };
            let entry = recent.remove(index);
            if entry.leaf == leaf {
                let path = Arc::clone(&entry.path);
                recent.push(entry);
                drop(recent);
                let position = path
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .position(before.unwrap_or(leaf));
                return Ok(position.map(|position| (path, position)));
            }
            entry
        };
        let Some(path) = Arc::get_mut(&mut entry.path) else {
            return Ok(None);
        };
        let path = path.get_mut().unwrap_or_else(PoisonError::into_inner);
        let Some(position) = path.position(before.unwrap_or(leaf)) else {
            return Ok(None);
        };
        let rows = store_sql::chat_ancestor_page(&mut store.conn(), session, leaf, MAX_APPENDED)?;
        let Some(last) = rows
            .iter()
            .position(|row| row.parent_id.as_deref() == Some(&entry.leaf))
        else {
            return Ok(None);
        };
        for row in rows[..=last].iter().rev() {
            path.head -= 1;
            if !path.visit(&row.id, path.head) {
                return Ok(None);
            }
        }
        Ok(Some((entry.path, position)))
    }

    fn estimated_bytes(&self) -> usize {
        fn table_bytes<K, V>(map: &HashMap<K, V>) -> usize {
            map.capacity().next_power_of_two() * (size_of::<(K, V)>() + 1)
        }

        let path = self.path.lock().unwrap_or_else(PoisonError::into_inner);
        size_of::<Self>()
            + size_of::<Mutex<PathIndex>>()
            + 2 * size_of::<usize>()
            + self.session.capacity()
            + self.leaf.capacity()
            + path.messages.iter().map(table_bytes).sum::<usize>()
            + table_bytes(&path.other)
            + path.text_bytes
    }

    fn remember(self) {
        let mut recent = CONTINUATIONS.lock().unwrap_or_else(PoisonError::into_inner);
        recent.retain(|entry| entry.scope != self.scope || entry.session != self.session);
        if self.estimated_bytes() <= CACHE_BYTES {
            recent.push(self);
        }
        let mut bytes = 0;
        let keep = recent
            .iter()
            .rev()
            .take(MAX_CONTINUATIONS)
            .take_while(|entry| {
                bytes += entry.estimated_bytes();
                bytes <= CACHE_BYTES
            })
            .count();
        let discard = recent.len() - keep;
        recent.drain(..discard);
    }
}

pub fn transcript_page(
    store: &Store,
    session: &str,
    leaf: Option<&str>,
    mut before: Option<&str>,
    limit: usize,
) -> Result<(Vec<super::StoredChatMessage>, bool)> {
    use super::schema::chat_messages as m;
    let scope = store.branch_scope()?;
    let resume = Continuation::resume(store, &scope, session, leaf, before)?;
    let resumed = resume.is_some();
    let start = if resumed { before.or(leaf) } else { leaf };
    let page_size = match (before, resumed) {
        (None, _) => limit.saturating_add(1).min(BRANCH_PAGE),
        (_, true) => limit.saturating_add(2).min(BRANCH_PAGE),
        _ => BRANCH_PAGE,
    };
    let (path, mut position) = resume.unwrap_or_default();
    let mut page = Vec::new();
    let mut older = false;
    let mut select = |row: store_sql::ChatAncestor| {
        if let Some(cursor) = before {
            if row.id == cursor {
                before = None;
            }
            return false;
        }
        if page.len() == limit {
            older = true;
            return true;
        }
        if matches!(row.role.as_str(), "user" | "assistant") {
            page.push(row);
        } else {
            older = true;
        }
        false
    };
    let mut found = false;
    if let Some(start) = start {
        walk_branch_until(&mut store.conn(), session, start, page_size, |row| {
            if !path
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .visit(&row.id, position)
            {
                return true;
            }
            position += 1;
            found = true;
            select(row)
        })?;
    }
    if !found {
        let rows = m::table
            .filter(m::session_id.eq(session))
            .order((m::created_at.desc(), store_sql::rowid(m::table).desc()))
            .select((m::id, m::role))
            .load::<(String, String)>(&mut *store.conn())?;
        for (id, role) in rows {
            if select(store_sql::ChatAncestor {
                id,
                role,
                parent_id: None,
            }) {
                break;
            }
        }
    }
    if before.is_some() {
        return Err(system::error::anyhow!(
            "The message is not on this chat's active branch."
        ));
    }
    if found && (older || resumed) {
        if let Some(leaf) = leaf {
            Continuation {
                scope,
                session: session.to_owned(),
                leaf: leaf.to_owned(),
                path,
            }
            .remember();
        }
    }
    page.reverse();
    let messages = load_branch_messages(store, session, &page)?;
    Ok((messages, older))
}
