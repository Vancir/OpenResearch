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
