use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};

use diesel::prelude::*;
use store::{ReadVersion, Store};
use system::error::Result;

use super::links::{load_branch_messages, walk_branch_until, BRANCH_PAGE};

const MAX_VISITED: usize = 8192;

struct Continuation {
    version: ReadVersion,
    session: String,
    leaf: String,
    cursor: String,
    seen: HashSet<String>,
}

static LAST: Mutex<Option<Continuation>> = Mutex::new(None);

pub fn transcript_page(
    store: &Store,
    session: &str,
    leaf: Option<&str>,
    mut before: Option<&str>,
    limit: usize,
) -> Result<(Vec<super::StoredChatMessage>, bool)> {
    use super::schema::chat_messages as m;
    let version = store.read_version()?;
    let resume = LAST
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take_if(|last| {
            last.version == version
                && last.session == session
                && Some(last.leaf.as_str()) == leaf
                && Some(last.cursor.as_str()) == before
        });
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
            let last = Continuation {
                version,
                session: session.to_owned(),
                leaf: leaf.to_owned(),
                cursor: first.id.clone(),
                seen,
            };
            *LAST.lock().unwrap_or_else(PoisonError::into_inner) = Some(last);
        }
    }
    Ok((messages, older))
}
