import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const file='crates/turns/src/answer.rs'
const source=readFileSync(file,'utf8')
const key=process.argv[2]
assert(['next','current'].includes(key))
const call=key==='next'?'assistant_prompt_candidates':'Turns::messages'
const start='let stale: Vec<_> = '+call+'(&store, session_id)?'
const stop='if stale.is_empty() {'
for(const anchor of [start,stop])assert.equal(source.split(anchor).length,2,anchor)
writeFileSync(file,source.replace(start,`let began=system::clock::handoff_ns();
        let candidates=${call}(&store, session_id)?;
        let loaded=system::clock::handoff_ns();
        let count=candidates.len();
        let stale: Vec<_> = candidates`).replace(stop,`eprintln!("CLEAN {} [{},{},{},{},{},${Number(key==='next')}]", session_id,began,loaded,system::clock::handoff_ns(),count,stale.len()); ${stop}`))
