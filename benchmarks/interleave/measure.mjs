import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
function inject(file,marker,insert){
 const s=readFileSync(file,'utf8')
 assert.equal(s.split(marker).length,2,marker)
 writeFileSync(file,s.replace(marker,insert))
}
const links='crates/turns/src/db/links.rs'
const marker='let page = store_sql::chat_ancestor_page(conn, session, &id, page_size as i64)?;'
const name='pub fn branch_message_ids('
inject(links,name,'std::thread_local! {pub static VISITS: std::cell::Cell<usize> = const {std::cell::Cell::new(0)};}\n'+name)
inject(links,marker,marker+'\n        VISITS.set(VISITS.get()+page.len());')
const file='crates/turns/src/db/transcript.rs'
inject(file,'const MAX_CONTINUATIONS: usize = 8;', 'static MAX_CONTINUATIONS: std::sync::LazyLock<usize> = std::sync::LazyLock::new(|| std::env::var("ORX_BENCH_SLOTS").unwrap().parse().unwrap());')
inject(file,'recent.len() > MAX_CONTINUATIONS','recent.len() > *MAX_CONTINUATIONS')
inject(file,'let resume = before.and_then','let mut reason = "first"; let resume = before.and_then')
const lookup='let index = recent.iter().position(|entry| {'
inject(file,lookup,`reason = match recent.iter().find(|entry| entry.session == session) {
    None => "absent",
    Some(entry) if Some(entry.leaf.as_str()) != leaf => "leaf",
    Some(entry) if entry.cursor != cursor => "cursor",
    Some(entry) if entry.version != version => "version",
    Some(_) => "hit",
}; `+lookup)
const start='let start = if resume.is_some()'
inject(file,start,'let hit=usize::from(resume.is_some()); super::links::VISITS.set(0); '+start)
const finish='Ok((messages, older))'
inject(file,finish,'eprintln!("VISIT {} {} {} {} {} {}",session,*MAX_CONTINUATIONS,hit,super::links::VISITS.get(),messages.len(),reason); '+finish)
