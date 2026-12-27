import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const key=process.argv[2]
const file='crates/chats/src/handoff.rs'
const other='crates/chats/src/forks.rs'
let source=readFileSync(file,'utf8'),forks=readFileSync(other,'utf8')
function sub(text,a,b){
 assert.equal(text.split(a).length,2,a)
 return text.replace(a,b)
}
const begin=source.indexOf('pub fn position_for(')
const end=source.indexOf('pub fn context(',begin)
assert(begin>0&&end>begin)
let part=source.slice(begin,end)
part=sub(part,'let Some(leaf) = session.active_leaf_id','let start=std::time::Instant::now(); let Some(leaf) = session.active_leaf_id')
if(key==='base'){
 part=sub(part,'Ok(position(', 'let loaded=messages.len(); let position=position(')
 part=sub(part,'    ))\n}', '    ); Ok(position)\n}')
}else{
 part=sub(part,'let history;', 'let history; let loaded;')
 part=sub(part,'active_path(&history, Some(leaf))','loaded=history.len(); active_path(&history, Some(leaf))')
 part=sub(part,'messages.iter().collect()', 'loaded=messages.len(); messages.iter().collect()')
}
part=sub(part,'Ok(position)',`let ns=start.elapsed().as_nanos();
 eprintln!("CONFIRM {} {}",leaf,serde_json::json!({"ns":ns,"loaded":loaded,"since":position.since,"switched":position.switched}));
 Ok(position)`)
source=source.slice(0,begin)+part+source.slice(end)
const anchor=forks.indexOf('let (Some(parent), Some(leaf))',forks.indexOf('pub fn effective_bootstrap_context('))
const a=forks.indexOf('};',anchor)+2,b=forks.indexOf('\n}',a)
assert(anchor>0&&b>a)
let body=forks.slice(a,b)
if(key==='next'){
 source=sub(source,'leaf: &str) -> Result<String> {\n    let bytes = budget(None);','leaf: &str, decoded:&mut usize) -> Result<String> {\n    let bytes = budget(None);')
 source=sub(source,'read.commit()?;\n    Ok(snapshot(&messages, bytes))','*decoded=messages.len(); read.commit()?;\n    Ok(snapshot(&messages, bytes))')
 body=sub(body,'branch_snapshot(store, parent, leaf)?','branch_snapshot(store, parent, leaf,&mut decoded)?')
}else{
 const fetch=key==='base'?'turns::Turns::messages(store, parent)?;':'turns::db::branch_messages_until(store, parent, leaf, |_| false)?;'
 body=sub(body,fetch,fetch+' decoded=messages.len();')
}
const wrapped=`
    use diesel::connection::{Connection, InstrumentationEvent};
    use std::sync::atomic::{AtomicU64,Ordering};
    let sql=Arc::new(AtomicU64::new(0));
    let events=sql.clone();
    store.conn().set_instrumentation(move |event: InstrumentationEvent<'_>| {
        if matches!(event,InstrumentationEvent::StartQuery{..}){
            events.fetch_add(1,Ordering::Relaxed);
        }
    });
    let mut decoded=0usize;
    let start=std::time::Instant::now();
    let output=(|| -> Result<Option<String>> { ${body}
    })();
    let ns=start.elapsed().as_nanos();
    store.conn().set_instrumentation(|_: InstrumentationEvent<'_>| {});
    if let Ok(Some(raw))=&output {
        eprintln!("MIXPREP {} {}",session.id,serde_json::json!({"leaf":leaf,"ns":ns,"decoded":decoded,"sql":sql.load(Ordering::Relaxed),"raw":raw}));
    }
    output`
writeFileSync(other,forks.slice(0,a)+wrapped+forks.slice(b))
writeFileSync(file,source)
