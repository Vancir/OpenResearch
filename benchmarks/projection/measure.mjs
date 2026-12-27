import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const file='crates/chats/src/commands/mod.rs'
let text=readFileSync(file,'utf8')
const start=text.indexOf('if q.scope.as_deref() == Some("sidebar") {')
const from=text.indexOf('return Ok(ChatSessionList::Sidebar {',start)
const end=text.indexOf('});',from)
assert(start>0&&from>start&&end>from)
const init=`
            use diesel::connection::{Connection, InstrumentationEvent};
            use std::sync::atomic::{AtomicU64,Ordering};
            let sql=Arc::new((AtomicU64::new(0),AtomicU64::new(0)));
            let events=sql.clone();
            let mut last=None;
            store.conn().set_instrumentation(move |event: InstrumentationEvent<'_>| {
                match event {
                    InstrumentationEvent::StartQuery{..} => {
                        last=Some(std::time::Instant::now());
                        events.0.fetch_add(1,Ordering::Relaxed);
                    }
                    InstrumentationEvent::FinishQuery{..} => {
                        if let Some(t)=last.take() {
                            events.1.fetch_add(t.elapsed().as_nanos() as u64,Ordering::Relaxed);
                        }
                    }
                    _=>()
                }
            });
            let began=std::time::Instant::now();
`
const report=`
            let elapsed=began.elapsed().as_nanos();
            store.conn().set_instrumentation(|_: InstrumentationEvent<'_>| {});
            eprintln!("SIDEDB {} {} {}", sql.0.load(Ordering::Relaxed), sql.1.load(Ordering::Relaxed), elapsed);
            return Ok(response);`
text=text.slice(0,from)+'let response='+text.slice(from+'return Ok('.length,end)+'};'+report+text.slice(end+3)
const opening=text.indexOf('{',start)+1
writeFileSync(file,text.slice(0,opening)+init+text.slice(opening))
const key=process.argv[2]
const handoff='crates/chats/src/handoff.rs'
const code=readFileSync(handoff,'utf8')
const a=code.indexOf('pub fn position_for('),b=code.indexOf('pub fn context(',a)
assert(a>0&&b>a)
let part=code.slice(a,b)
function instrument(needle,patch){
 assert.equal(part.split(needle).length,2,needle)
 part=part.replace(needle,patch)
}
instrument('let snapshot = store.begin_read()?;', 'let started=std::time::Instant::now(); let snapshot = store.begin_read()?;')
if(key==='current'){
 instrument('let history;', 'let history; let loaded;')
 instrument('active_path(&history, Some(leaf))','loaded=history.len(); active_path(&history, Some(leaf))')
 instrument('messages.iter().collect()','loaded=messages.len(); messages.iter().collect()')
}else{
 instrument('for id in candidates {','let mut loaded=0usize; for id in candidates {loaded+=1;')
}
instrument('Ok(position)',`let ns=started.elapsed().as_nanos();
    eprintln!("CONFIRM {} {}",leaf,serde_json::json!({"ns":ns,"loaded":loaded,"since":position.since,"switched":position.switched,"window":position.context_window}));
    Ok(position)`)
writeFileSync(handoff,code.slice(0,a)+part+code.slice(b))
