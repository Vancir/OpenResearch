import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
const file='crates/chats/src/forks.rs'
const source=readFileSync(file,'utf8')
const pos=source.indexOf('pub fn effective_bootstrap_context(')
const read=process.argv[2]==='next'?'    let messages = turns::db::branch_messages(store, parent, leaf)?;':'    let messages = turns::Turns::messages(store, parent)?;'
const begin=source.indexOf(read,pos)
const end=source.indexOf('\n}',begin)
const probe=source.indexOf('    if let Some(index) =\n        handoff::oversized_request_index',pos)
assert(pos>0 && begin>pos && end>begin)
assert(probe>pos&&probe<begin)
const pre=probe>pos?probe:begin
const sample=`    let start = std::time::Instant::now();
    let mut body = 0u128;
    let mut loaded = 0usize;
    let mut meta = 0u128;
    let result = (|| -> Result<Option<String>> {
`
const record=`    })();
    let total = start.elapsed().as_nanos();
    let meta = if body == 0 { total } else { meta };
    eprintln!("HANDOFF {} {} {} {} {} {}",session.id,leaf,meta,body,total,loaded);
    result`
const check=source.slice(pre,begin)
const tail=source.slice(begin+read.length,end)
writeFileSync(file,source.slice(0,pre)+sample+check+
 (check?'    meta = start.elapsed().as_nanos();\n':'')+
 read+'\n    loaded = messages.len();\n    body = start.elapsed().as_nanos() - meta;'+tail+'\n'+record+source.slice(end))
