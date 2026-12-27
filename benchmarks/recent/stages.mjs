import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
const f='crates/turns/src/db/history.rs'
let code=readFileSync(f,'utf8')
const start=code.indexOf('{',code.indexOf('pub fn unconfirmed_chat_replies('))+1
const end=code.indexOf('\n}',start)
assert(start>0&&end>start)
const body=code.slice(start,end)
assert(body.includes('.load::<String>'))
code=code.slice(0,start)+`
    let began=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_micros();
    let timer=std::time::Instant::now();
    let result: Result<std::collections::HashSet<String>> = (|| {${body}
    })();
    let ns=timer.elapsed().as_nanos();
    eprintln!("LOOKUP {} {} {} {}",session_id,assistant_message_id.unwrap_or("*"),began,ns);
    result`+code.slice(end)
writeFileSync(f,code)
const g='crates/chats/src/lib.rs'
const chats=readFileSync(g,'utf8')
const source='    Ok(turns::Turns::messages(&store, session_id)?\n        .iter()'
assert.equal(chats.split(source).length,2)
writeFileSync(g,chats.replace(source,`    let records = turns::Turns::messages(&store, session_id)?;
    let mut answers = records.iter().filter(|r| r.role == "assistant");
    if let Some(seed) = answers.next() {
        let depth = answers.count() + 1;
        let snapshot = store.begin_read()?;
        let started = std::time::Instant::now();
        let pending = turns::db::unconfirmed_chat_replies(&store, session_id, Some(&seed.id))?;
        let elapsed = started.elapsed().as_nanos();
        snapshot.commit()?;
        eprintln!("RECHECK {} {} {} {} {}", session_id, seed.id, depth, elapsed, pending.len());
    }
    Ok(records
        .iter()`))
