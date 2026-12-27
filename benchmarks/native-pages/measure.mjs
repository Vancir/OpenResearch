import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const baseline=process.argv[2]==='current'
function revise(file,run){
 let source=readFileSync(file,'utf8')
 run((needle,value)=>{
  assert.equal(source.split(needle).length,2,needle)
  source=source.replace(needle,()=>value)
 })
 writeFileSync(file,source)
}
revise('crates/turns/src/db/turns.rs',patch=>{
 const fn='pub fn visit_branch_until('
 patch(fn,'std::thread_local! {pub static FETCHED: std::cell::Cell<usize> = const {std::cell::Cell::new(0)};}\n'+fn)
 const fallback='for (message, possible) in fallback {'
 patch(fallback,'FETCHED.set(FETCHED.get()+fallback.len()); '+fallback)
 if(baseline){
  const first='let Some((message, possible)) = row else {'
  patch(first,'FETCHED.set(FETCHED.get()+usize::from(row.is_some())); '+first)
 }else{
  const first='let Some((message, possible)) = first else {'
  patch(first,'FETCHED.set(FETCHED.get()+usize::from(first.is_some())); '+first)
  const loop='for NativeAncestor { message, possible } in page {'
  patch(loop,'FETCHED.set(FETCHED.get()+page.len()); '+loop)
  patch('let mut limit = 32;', 'static FIXED: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| std::env::var("ORX_FIXED_PAGE").as_deref()==Ok("1")); let mut limit = if *FIXED {256} else {32};')
 }
})
const start=`
    use diesel::connection::{Connection, InstrumentationEvent};
    use std::sync::{Arc,atomic::{AtomicU64,Ordering}};
    let total=Arc::new(AtomicU64::new(0));
    let sql=total.clone();
    store.conn().set_instrumentation(move |event: InstrumentationEvent<'_>| {
        if matches!(event,InstrumentationEvent::StartQuery{..}) {
            sql.fetch_add(1,Ordering::Relaxed);
        }
    });
    turns::db::FETCHED.set(0);
    let started=std::time::Instant::now();
    let mut rows=0usize;
`
const end=`
    let ns=started.elapsed().as_nanos();
    store.conn().set_instrumentation(|_: InstrumentationEvent<'_>| {});
    let fetched=turns::db::FETCHED.get();
    let queries=total.load(Ordering::Relaxed);
`
revise('crates/chats/src/handoff.rs',patch=>{
 const first='let snapshot = store.begin_read()?;'
 patch(first,start+'let mut bodies=0usize; '+first)
 const check='|message, possible| {'
 patch(check,check+'rows+=1;')
 const body='let message = turns::Turns::message(store, &message.id)?'
 patch(body,'bodies+=1; '+body)
 patch('Ok(position)',end+`
    eprintln!("SCAN {} {}",leaf,serde_json::json!({"ns":ns,"rows":rows,"fetched":fetched,"bodies":bodies,"switched":position.switched,"sql":queries,"since":position.since,"delivery":matches!(scan, Scan::Position)}));
    Ok(position)`)
})
revise('crates/chats/src/switch.rs',patch=>{
 const first='let forks = forks_at_message(&agent.harness);'
 patch(first,start+first)
 if(baseline){
  const find='let rows = turns::db::branch_rows(&store, session_id)?;'
  patch(find,'let records=turns::db::branch_rows(&store, session_id)?; turns::db::FETCHED.set(records.len());')
  patch('active_path_by(&rows,','active_path_by(&records,')
  patch('.rev();','.rev().inspect(|_| rows+=1);')
 }else{
  const check='|message, _| {'
  patch(check,check+'rows+=1;')
 }
 const marker='let mut part = WirePart::tool("provider_switch"'
 patch(marker,end+`
    eprintln!("SELECT {} {}",session_id,serde_json::json!({"ns":ns,"rows":rows,"fetched":fetched,"sql":queries,"resume":resume,"at":fork_at}));
    `+marker)
})
