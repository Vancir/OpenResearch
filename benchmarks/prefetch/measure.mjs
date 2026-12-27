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
 const first='let Some((message, possible)) = first else {'
 patch(first,'FETCHED.set(FETCHED.get()+usize::from(first.is_some())); '+first)
 const loop='for NativeAncestor { message, possible } in page {'
 patch(loop,'FETCHED.set(FETCHED.get()+page.len()); '+loop)
 patch('let mut limit = 32;', 'static FIXED: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| std::env::var("ORX_FIXED_PAGE").as_deref()==Ok("1")); let mut limit = if *FIXED {256} else {32};')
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
 if(!baseline){
  const git='let text = worktree_state(&checkout.root, session.created_at);'
  patch(git,`let collect=|| worktree_state(&checkout.root, session.created_at);
            let blocking=std::env::var("ORX_BENCH_GIT").as_deref()==Ok("blocking");
            let text=if blocking {tokio::task::block_in_place(collect)} else {collect()};
            eprintln!("WORKTREE {} {}",session.id,blocking);`)
 }
 const first='let snapshot = store.begin_read()?;'
 patch(first,start+'let mut bodies=0usize; '+first)
 const check='|message, possible| {'
 patch(check,check+'rows+=1;')
 const body='let message = turns::Turns::message(store, &message.id)?'
 patch(body,'bodies+=1; '+body)
 patch('Ok(position)',end+`
    eprintln!("SCAN {} {}",leaf,serde_json::json!({"chat":session.id,"ns":ns,"rows":rows,"fetched":fetched,"bodies":bodies,"switched":position.switched,"sql":queries,"since":position.since,"delivery":matches!(scan, Scan::Position)}));
    Ok(position)`)
})
revise('crates/chats/src/switch.rs',patch=>{
 const first='let forks = forks_at_message(&agent.harness);'
 patch(first,start+first)
 const check='|message, _| {'
 patch(check,check+'rows+=1;')
 const marker='let mut part = WirePart::tool("provider_switch"'
 patch(marker,end+`
    eprintln!("SELECT {} {}",session_id,serde_json::json!({"ns":ns,"rows":rows,"fetched":fetched,"sql":queries,"resume":resume,"at":fork_at}));
    `+marker)
})
revise('crates/turns/src/db/turns.rs',patch=>{
 const needle='pub fn visit_branch_until('
 patch(needle,`pub fn bench_clock() -> u64 { store::Store::bench_clock() }
std::thread_local! {pub static BACKFILL: std::cell::Cell<Option<(u64,u64,usize)>> = const {std::cell::Cell::new(None)};}
`+needle)
 const update='let harness = owners.chats.chat_session_harness(store, session_id)?;\n        diesel::update('
 patch(update,update.replace('diesel::update(', 'let started = bench_clock(); let changed = diesel::update('))
 const insert='insert_message(store, owners, marker)?;'
 patch(insert,'BACKFILL.set(Some((started,bench_clock(),changed))); '+insert)
})
revise('crates/chats/src/db/sessions.rs',patch=>{
 const open='let id = marker.session_id.as_str();\n        let tx = self.begin_immediate()?;'
 patch(open,'use turns::db::bench_clock; let waiting=bench_clock(); '+open+' let acquired=bench_clock();')
 const commit='tx.commit()\n    }\n\n    pub fn set_chat_session_archived'
 patch(commit,`let saving=bench_clock();
        tx.commit()?;
        let done=bench_clock();
        let (start,end,changed)=turns::db::BACKFILL.take().unwrap();
        eprintln!("LOCK {} {}",id,serde_json::json!([waiting,acquired,start,end,saving,done,changed]));
        Ok(())
    }

    pub fn set_chat_session_archived`)
 const title='pub fn set_chat_session_title(self, id: &str, title: &str, source: &str) -> Result<()> {'
 patch(title,title+' let start=turns::db::bench_clock();')
 const end='\n        )\n    }\n\n    pub fn set_chat_session_title_if_placeholder'
 patch(end,`
        )?;
        let done=turns::db::bench_clock();
        eprintln!("TITLE {} {}",id,serde_json::json!([start,done]));
        Ok(())
    }

    pub fn set_chat_session_title_if_placeholder`)
})
revise('crates/chats/src/commands/mod.rs',patch=>{
 const submit='submit_chat_message(cx, id, req, None).await'
 patch(submit,'eprintln!("SUBMIT {} {}",id,turns::db::bench_clock()); '+submit)
 const entry='let session = if req.agent.is_some() || req.harness.is_some() || req.profile.is_some() {'
 patch(entry,'eprintln!("ENTER {} {}",id,turns::db::bench_clock()); '+entry)
 const reply='return Err(bad_request("nothing to update"));\n        };\n        let busy = state.chat.turns.state().occupied(&id).await.is_some();'
 patch(reply,reply+' eprintln!("REPLY {} {}",id,turns::db::bench_clock());')
})
revise('crates/store/src/open.rs',patch=>{
 const begin='pub fn begin_immediate(&self)'
 patch(begin,`pub fn bench_clock() -> u64 {
        system::clock::handoff_ns()
    }
    #[track_caller]
    `+begin)
 patch("pub struct Transaction<'a> {","pub struct Transaction<'a> {\n    trace: Option<(u64,u64,&'static std::panic::Location<'static>)>,")
 patch('                open: true,','                open: true, trace: None,')
 const read='AnsiTransactionManager::begin_transaction(&mut *self.conn())?;\n        Ok(Transaction {'
 patch(read,read+' trace: None,')
 const outer='pub fn begin_outer_immediate(&self) -> Result<Transaction<\'_>> {'
 patch(outer,'#[track_caller]\n    '+outer+' let started=Store::bench_clock();')
 const acquire='store_sql::begin_immediate(&mut self.conn())?;\n        Ok(Transaction {'
 patch(acquire,acquire+' trace: Some((started, Store::bench_clock(), std::panic::Location::caller())),')
 const commit='AnsiTransactionManager::commit_transaction(&mut *self.store.conn())?;'
 patch(commit,'let saving=Store::bench_clock(); '+commit+`
        if let Some((started,acquired,caller))=self.trace {
            let done=Store::bench_clock();
            eprintln!("OUTER {}",serde_json::json!([started,acquired,saving,done,caller.to_string(),"commit"]));
        }`)
 const rollback='eprintln!("orx up: could not roll back a store transaction: {error}");\n        }'
 patch(rollback,'eprintln!("orx up: could not roll back a store transaction: {error}");\n        } else if let Some((started,acquired,caller))=self.trace { let done=Store::bench_clock(); eprintln!("OUTER {}",serde_json::json!([started,acquired,done,done,caller.to_string(),"rollback"])); }')
})
revise('crates/chats/src/handoff.rs',patch=>{
 const context=baseline?'pub fn context(':'fn context('
 patch(context,`std::thread_local! {pub(crate) static STAGES: std::cell::Cell<Option<[u64;4]>> = const {std::cell::Cell::new(None)};}
`+context)
 const start='let prior = if since.is_none() {'
 patch(start,'let context_start=Store::bench_clock(); '+start)
 const project='if let Some(project) = ::projects::get_local_project(store, &session.project_id)? {'
 patch(project,'let project_start=Store::bench_clock(); let mut checkout_end=None; '+project)
 const kind='if checkout.kind == projects::CheckoutKind::Worktree {'
 patch(kind,'checkout_end=Some(Store::bench_clock()); '+kind)
 const runs='for run in runs::Runs::find(store, runs::Find::Project(&session.project_id))?'
 patch(runs,'let git_end=Store::bench_clock(); if STAGES.get().is_none() { STAGES.set(Some([context_start,project_start,checkout_end.unwrap_or(git_end),git_end])); } '+runs)
})
revise('crates/chats/src/lib.rs',patch=>{
 const flags='let flags = runs::flags::admit('
 patch(flags,'let flag_start=Store::bench_clock(); '+flags)
 const begin=baseline?'let tx = store.begin_immediate()?;\n            let flag_start=':'let prepared = handoff::prepare_context('
 patch(begin,'crate::handoff::STAGES.take(); '+begin)
 const lock='let Some(launching) = self\n            .turns\n            .admit(session_id)\n            .await\n            .launching(guard, &turn_id)'
 patch(lock,(baseline?'':'let first_context=crate::handoff::STAGES.take(); ')+`
            let slot_start=Store::bench_clock();
            let slot=self.turns.admit(session_id).await;
            let slot_held=Store::bench_clock();
            let Some(launching) = slot.launching(guard, &turn_id)`)
 const launched='let launched = launching.launch(start)?;'
 patch(launched,launched+' let slot_end=Store::bench_clock(); eprintln!("SLOT {} {}",session_id,serde_json::json!([slot_start,slot_held,slot_end]));')
 const prep='let start = guard\n                .'+(baseline?'prepare(':'prepare_with_text(')
 patch(prep,'let prep_start=Store::bench_clock(); '+prep)
 const append='match turns::Turns::append_turn(&store, owners, stored_user.as_ref(), &turn)? {'
 patch(append,'let append_start=Store::bench_clock(); '+append)
 const finish='tx.commit()?;\n            start\n        };\n\n        if starts_session'
 patch(finish,`let saving=Store::bench_clock(); tx.commit()?;
            eprintln!("PREP {} {}",session_id,serde_json::json!([[flag_start,prep_start,append_start,saving],${baseline?'crate::handoff::STAGES.take()':'first_context'},[slot_start,slot_held]]));
            start
        };

        if starts_session`)
})
if(!baseline)revise('crates/chats/src/lib.rs',patch=>{
 const marker='let first_context=crate::handoff::STAGES.take();'
 patch(marker,marker+`
 if let Some(dir)=std::env::var_os("ORX_SLOT_GATE") {
    let dir=std::path::PathBuf::from(dir);
    for label in ["handoff-cancelled", "handoff-replacement"] {
        if turn.prepared_input.contains(label) {
            tokio::task::block_in_place(|| -> Result<()> {
                std::fs::write(dir.join(label), &turn.id)?;
                let end=std::time::Instant::now()+std::time::Duration::from_secs(30);
                while !dir.join(format!("release-{label}")).try_exists()? {
                    if std::time::Instant::now() >= end {return Err(anyhow!("turn preparation timed out"));}
                    std::thread::sleep(std::time::Duration::from_millis(2));
                }
                Ok(())
            })?;
        }
    }
 }
 `)
})

if(!baseline)revise('crates/chats/src/lib.rs',patch=>{
 const marker='let workspace = match worktree {'
 patch(marker,`let early = std::env::var("ORX_BENCH_GIT").as_deref()==Ok("early");
 let before_worktree = Store::bench_clock(); ` + marker)
 patch('Some(root) if pending.switched =>','Some(root) if early && pending.switched =>')
 const prepare='crate::handoff::STAGES.take(); let prepared = handoff::prepare_context('
 patch(prepare,`let after_worktree=Store::bench_clock();
 if workspace.is_some() {
   eprintln!("EARLY {} {}",session_id,serde_json::json!([before_worktree,after_worktree]));
 }
 `+prepare)
})
