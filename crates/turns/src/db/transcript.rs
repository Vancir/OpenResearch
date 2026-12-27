use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use diesel::prelude::*;
use store::{BranchScope, Store};
use system::error::Result;
use uuid::Uuid;

use super::links::{load_branch_messages, walk_branch_until, BRANCH_PAGE};

const CACHE_BYTES: usize = 512 * 1024;
const MAX_CONTINUATIONS: usize = 16;
const MAX_APPENDED: i64 = 8;

#[derive(Default)]
struct PathIndex {
    messages: HashMap<Uuid, i64>,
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
        match message_uuid(id) {
            Some(key) => self.messages.get(&key),
            None => self.other.get(id),
        }
        .copied()
    }

    fn visit(&mut self, id: &str, position: i64) -> bool {
        if let Some(key) = message_uuid(id) {
            return *self.messages.entry(key).or_insert(position) == position;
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
    path: PathIndex,
}

static CONTINUATIONS: Mutex<Vec<Continuation>> = Mutex::new(Vec::new());

impl Continuation {
    fn resume(
        store: &Store,
        scope: &BranchScope,
        session: &str,
        leaf: Option<&str>,
        before: Option<&str>,
    ) -> Result<Option<(PathIndex, i64)>> {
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
            recent.remove(index)
        };
        let Some(position) = entry.path.position(before.unwrap_or(leaf)) else {
            return Ok(None);
        };
        if !entry.reaches_previous_leaf(store, leaf)? {
            return Ok(None);
        }
        Ok(Some((entry.path, position)))
    }

    fn reaches_previous_leaf(&mut self, store: &Store, leaf: &str) -> Result<bool> {
        if leaf == self.leaf {
            return Ok(true);
        }
        let rows =
            store_sql::chat_ancestor_page(&mut store.conn(), &self.session, leaf, MAX_APPENDED)?;
        let Some(last) = rows
            .iter()
            .position(|row| row.parent_id.as_deref() == Some(&self.leaf))
        else {
            return Ok(false);
        };
        for row in rows[..=last].iter().rev() {
            self.path.head -= 1;
            if !self.path.visit(&row.id, self.path.head) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn estimated_bytes(&self) -> usize {
        fn table_bytes<K>(map: &HashMap<K, i64>) -> usize {
            map.capacity().next_power_of_two() * (size_of::<(K, i64)>() + 1)
        }

        size_of::<Self>()
            + self.session.capacity()
            + self.leaf.capacity()
            + table_bytes(&self.path.messages)
            + table_bytes(&self.path.other)
            + self.path.text_bytes
    }

    fn remember(self) {
        if self.estimated_bytes() > CACHE_BYTES {
            return;
        }
        let mut recent = CONTINUATIONS.lock().unwrap_or_else(PoisonError::into_inner);
        recent.retain(|entry| entry.session != self.session);
        recent.push(self);
        let mut bytes: usize = recent.iter().map(Self::estimated_bytes).sum();
        while recent.len() > MAX_CONTINUATIONS || bytes > CACHE_BYTES {
            bytes -= recent.remove(0).estimated_bytes();
        }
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
    let (mut path, mut position) = resume.unwrap_or_default();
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
            if !path.visit(&row.id, position) {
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
    page.reverse();
    let messages = load_branch_messages(store, session, &page)?;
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
    Ok((messages, older))
}
