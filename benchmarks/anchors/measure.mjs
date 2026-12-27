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
for(const key of ['current','next','strict']){
const file='crates/turns/src/db/bench_'+key+'.rs'
const shared=true,split=true
assert.equal(readFileSync(file,'utf8').includes('Arc<Mutex<PathIndex>>'),shared)
const appended='store_sql::chat_ancestor_page(&mut store.conn(), '+(shared?'session':'&self.session')+', leaf, MAX_APPENDED)?;'
inject(file,appended,appended+' super::links::VISITS.set(super::links::VISITS.get()+rows.len());')
const begin='let scope = store.branch_scope()?;'
inject(file,begin,'super::links::VISITS.set(0); '+begin)
const start='let resumed = resume.is_some();'
inject(file,start,`let hit=usize::from(before.is_some() && resume.is_some()); let bookmark=before.unwrap_or("-"); ${start}
static ROUNDS: std::sync::LazyLock<usize> = std::sync::LazyLock::new(|| std::env::var("ORX_BENCH_PAIRS").unwrap_or_default().parse().unwrap_or(0));
static ARRIVAL: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static FINISH: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
fn meet(counter: &std::sync::atomic::AtomicUsize, skip: usize) -> Result<Option<usize>> {
    use std::sync::atomic::Ordering::SeqCst;
    let index = counter.fetch_add(1,SeqCst);
    if index < skip || index >= skip + 2 * *ROUNDS { return Ok(None); }
    if (index - skip) % 2 == 0 {
        tokio::task::block_in_place(|| -> Result<()> {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while counter.load(SeqCst) < index + 2 {
                if std::time::Instant::now() >= deadline {return Err(system::error::anyhow!("Concurrent reader did not enter overlap diagnostic"));}
                std::thread::sleep(std::time::Duration::from_micros(100));
            }
            Ok(())
        })?;
    }
    Ok(Some((index - skip) / 2))
}
let wave = if *ROUNDS == 0 { None } else { meet(&ARRIVAL,2)? };`)
const publish='if found && (older || resumed) {'
inject(file,publish,`if let Some(round) = wave {
    fn charge<K,V>(m: &HashMap<K,V>) -> usize {m.capacity().next_power_of_two()*(size_of::<(K,V)>()+1)}
    let (id, bytes) = {
        ${shared?'let state=path.lock().unwrap(); let id=Arc::as_ptr(&path) as usize;':'let state=&path; let id=&path as *const _ as usize;'}
        let bytes=size_of::<PathIndex>()+charge(&state.other)+state.text_bytes+${split?'state.messages.iter().map(charge).sum::<usize>()':'charge(&state.messages)'}${shared?'+size_of::<Mutex<PathIndex>>()-size_of::<PathIndex>()+2*size_of::<usize>()':''};
        (id,bytes)
    };
    static HELD: Mutex<Option<(usize,usize,usize)>> = Mutex::new(None);
    {
        let mut previous = HELD.lock().unwrap();
        if let Some((other, address, size)) = previous.take() {
            assert_eq!(other, round);
            let distinct = address != id;
            eprintln!("ACTIVE {} {} {}", round, usize::from(distinct)+1, if distinct { size+bytes } else { size.max(bytes) });
        } else {
            *previous = Some((round, id, bytes));
        }
    }
    assert_eq!(meet(&FINISH,0)?,Some(round));
}
${publish}`)
const finish='Ok((messages, older))'
inject(file,finish,`let cache=CONTINUATIONS.lock().unwrap_or_else(PoisonError::into_inner);
let bytes=cache.iter().map(|e| e.estimated_bytes()).sum::<usize>();
let compacted:usize=${key==='current'?'0':'cache.iter().filter(|e|e.session==session && e.path.lock().unwrap_or_else(PoisonError::into_inner).sparse_until.is_some()).count()'};
drop(cache);
eprintln!("VISIT {} {} {} {} {} {} ${key} {compacted}",session,hit,super::links::VISITS.get(),messages.len(),bytes,bookmark); `+finish)

}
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
let precommit=bench_ns();
read.commit()?;
eprintln!("READ_TX {} {} {} {} {}",session_id,opened,bench_ns(),snapshot_started,precommit);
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
inject(read,snapshot,`let snapshot_started=bench_ns();
static GATE: std::sync::LazyLock<Option<(String,std::path::PathBuf)>> = std::sync::LazyLock::new(|| {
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
