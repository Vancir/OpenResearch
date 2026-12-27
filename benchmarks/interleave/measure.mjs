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
const start='let start = if resume.is_some()'
inject(file,start,'let hit=usize::from(resume.is_some()); super::links::VISITS.set(0); '+start)
const finish='Ok((messages, older))'
inject(file,finish,'eprintln!("VISIT {} {} {} {} {}",session,*MAX_CONTINUATIONS,hit,super::links::VISITS.get(),messages.len()); '+finish)
