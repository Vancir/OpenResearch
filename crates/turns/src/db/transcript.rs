use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};

use diesel::prelude::*;
use store::{BranchScope, Store};
use system::error::Result;

use super::links::{load_branch_messages, walk_branch_until, BRANCH_PAGE};

const MAX_VISITED: usize = 8192;
const MAX_CONTINUATIONS: usize = 8;
const MAX_APPENDED: i64 = 8;

struct Continuation {
    scope: BranchScope,
    session: String,
    leaf: String,
    cursor: String,
    seen: HashSet<String>,
}

static CONTINUATIONS: Mutex<Vec<Continuation>> = Mutex::new(Vec::new());

impl Continuation {
    fn reaches_previous_leaf(&mut self, store: &Store, leaf: &str) -> Result<bool> {
        if leaf == self.leaf {
            return Ok(true);
        }
        let rows =
            store_sql::chat_ancestor_page(&mut store.conn(), &self.session, leaf, MAX_APPENDED)?;
        for row in rows {
            if row.id == self.cursor || self.seen.len() >= MAX_VISITED || !self.seen.insert(row.id)
            {
                break;
            }
            if row.parent_id.as_deref() == Some(&self.leaf) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn remember(self) {
        let mut recent = CONTINUATIONS.lock().unwrap_or_else(PoisonError::into_inner);
        recent.retain(|entry| entry.session != self.session);
        recent.push(self);
        let mut visited: usize = recent.iter().map(|entry| entry.seen.len()).sum();
        while recent.len() > MAX_CONTINUATIONS || visited > MAX_VISITED {
            visited -= recent.remove(0).seen.len();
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
    let cached = before.and_then(|cursor| {
        let mut recent = CONTINUATIONS.lock().unwrap_or_else(PoisonError::into_inner);
        let index = recent.iter().position(|entry| {
            entry.scope == scope && entry.session == session && entry.cursor == cursor
        })?;
        Some(recent.remove(index))
    });
    let resume = match (cached, leaf) {
        (Some(mut entry), Some(leaf)) => entry.reaches_previous_leaf(store, leaf)?.then_some(entry),
        _ => None,
    };
    let start = if resume.is_some() { before } else { leaf };
    let page_size = match (&resume, before) {
        (Some(_), _) => limit.saturating_add(2).min(BRANCH_PAGE),
        (_, None) => limit.saturating_add(1).min(BRANCH_PAGE),
        _ => BRANCH_PAGE,
    };
    let mut seen = resume.map(|last| last.seen).unwrap_or_default();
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
        walk_branch_until(
            &mut store.conn(),
            session,
            start,
            page_size,
            &mut seen,
            |row| {
                found = true;
                select(row)
            },
        )?;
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
    if found && older && seen.len() <= MAX_VISITED {
        if let (Some(leaf), Some(first)) = (leaf, messages.first()) {
            seen.remove(&first.id);
            Continuation {
                scope,
                session: session.to_owned(),
                leaf: leaf.to_owned(),
                cursor: first.id.clone(),
                seen,
            }
            .remember();
        }
    }
    Ok((messages, older))
}
