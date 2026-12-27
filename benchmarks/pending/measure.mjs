import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const file='crates/chats/src/handoff.rs'
const source=readFileSync(file,'utf8')
const start=source.indexOf('fn position_for(')
const end=source.indexOf('struct ContextHistory',start)
assert(start>0&&end>start)
let part=source.slice(start,end)
function inject(needle,value){
 assert.equal(part.split(needle).length,2)
 part=part.replace(needle,value)
}
inject('let snapshot = store.begin_read()?;',`
    use diesel::connection::{Connection, InstrumentationEvent};
    use std::sync::{Arc,atomic::{AtomicU64,Ordering}};
    let total=Arc::new(AtomicU64::new(0));
    let sql=total.clone();
    store.conn().set_instrumentation(move |event: InstrumentationEvent<'_>| {
        if matches!(event,InstrumentationEvent::StartQuery{..}) {
            sql.fetch_add(1,Ordering::Relaxed);
        }
    });
    let started=std::time::Instant::now();
    let mut rows=0usize;
    let snapshot = store.begin_read()?;`)
inject('|message, possible| {','|message, possible| {rows+=1;')
inject('Ok(position)',`
    let ns=started.elapsed().as_nanos();
    store.conn().set_instrumentation(|_: InstrumentationEvent<'_>| {});
    eprintln!("SCAN {} {}",leaf,serde_json::json!({"ns":ns,"rows":rows,"switched":position.switched,"sql":total.load(Ordering::Relaxed)}));
    Ok(position)`)
writeFileSync(file,source.slice(0,start)+part+source.slice(end))
