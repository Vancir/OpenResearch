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
const store='crates/store/src/open.rs'
const scoped=readFileSync(store,'utf8').includes('pub struct BranchScope(')
if(scoped){
 inject(file,'const MAX_APPENDED:', 'static EXACT: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| std::env::var("ORX_BENCH_MODE").as_deref()==Ok("fixed"));\nconst MAX_APPENDED:')
 const cond='entry.scope == scope && entry.session == session && entry.cursor == cursor'
 inject(file,cond,cond+' && (!*EXACT || Some(entry.leaf.as_str()) == leaf)')
 const extra='for row in rows {'
 inject(file,extra,'super::links::VISITS.set(super::links::VISITS.get()+rows.len()); '+extra)
}else{
 inject(store,'pub struct Store {',`impl ReadVersion {
    pub fn miss(&self, other: &Self) -> &'static str {
        if self.connection != other.connection {"connection"}
        else if self.changes.0 != other.changes.0 {"external"}
        else {"local"}
    }
}
pub struct Store {`)
}
const begin=scoped?'let cached = before.and_then':'let resume = before.and_then'
inject(file,begin,'super::links::VISITS.set(0); let mut reason = "first"; '+begin)
const lookup='let index = recent.iter().position(|entry| {'
inject(file,lookup,`reason = match recent.iter().find(|entry| entry.session == session) {
    None => "absent",
    Some(entry) if Some(entry.leaf.as_str()) != leaf => "leaf",
    Some(entry) if entry.cursor != cursor => "cursor",
    ${scoped?'Some(entry) if entry.scope != scope => "scope",':'Some(entry) if entry.version != version => entry.version.miss(&version),'}
    Some(_) => "hit",
}; `+lookup)
const start='let start = if resume.is_some()'
inject(file,start,'let hit=usize::from(resume.is_some()); if hit==1 && reason=="leaf" {reason="extended";} '+start)
const finish='Ok((messages, older))'
inject(file,finish,'eprintln!("VISIT {} {} {} {} {} {}",session,MAX_CONTINUATIONS,hit,super::links::VISITS.get(),messages.len(),reason); '+finish)

const read='crates/chats/src/delegation.rs'
const write='crates/chats/src/shell.rs'
const markerRead='pub fn transcript('
inject(read,markerRead,`pub(crate) fn bench_ns() -> u128 {
 static ZERO: std::sync::LazyLock<std::time::Instant> = std::sync::LazyLock::new(std::time::Instant::now);
 ZERO.elapsed().as_nanos()
}
`+markerRead)
inject(read,'let read = store.begin_read()?;', 'let read = store.begin_read()?; let opened=bench_ns();')
inject(read,'read.commit()?;', `let leaf_now = || store.get_chat_session(session_id)?.and_then(|s| s.active_leaf_id)
    .ok_or_else(|| anyhow!("Missing snapshot leaf"));
if check_snapshot && Some(leaf_now()?) != session.active_leaf_id {
    return Err(anyhow!("Active leaf changed within the read snapshot"));
}
read.commit()?;
eprintln!("READ_TX {} {} {}",session_id,opened,bench_ns());
if check_snapshot {
    let fresh = store.begin_read()?;
    let updated = leaf_now()?;
    fresh.commit()?;
    let initial = session.active_leaf_id.as_deref().unwrap();
    if initial == updated {return Err(anyhow!("Fresh snapshot missed the committed leaf"));}
    eprintln!("LEAVES {} {} {}",session_id,initial,updated);
}`)
inject(write,'let tx = store.begin_immediate()?;', 'let waiting=crate::delegation::bench_ns(); let tx = store.begin_immediate()?; let acquired=crate::delegation::bench_ns();')
inject(write,'tx.commit()?;', 'tx.commit()?; eprintln!("WRITE_TX {} {} {} {}", session_id, waiting, acquired, crate::delegation::bench_ns());')
const snapshot='let (selected, older) = turns::db::transcript_page('
inject(read,snapshot,`static GATE: std::sync::LazyLock<Option<(String,std::path::PathBuf)>> = std::sync::LazyLock::new(|| {
    Some((std::env::var("ORX_BENCH_SESSION").ok()?, std::env::var_os("ORX_BENCH_GATE")?.into()))
});
static FIRST: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
let mut check_snapshot = false;
if let Some((target, gate)) = GATE.as_ref() {
    if target == session_id && FIRST.swap(false,std::sync::atomic::Ordering::SeqCst) {
        check_snapshot = true;
        std::fs::write(gate.join("reading"), session.active_leaf_id.as_deref().unwrap())?;
        tokio::task::block_in_place(|| -> Result<()> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while !gate.join("committed").try_exists()? {
            if std::time::Instant::now()>=deadline {return Err(anyhow!("Missing snapshot writer"));}
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        Ok(())
        })?;
    }
}
`+snapshot)
