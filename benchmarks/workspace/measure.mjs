import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const file='crates/turns/src/answer.rs'
const source=readFileSync(file,'utf8')
const key=process.argv[2]
assert(['next','current'].includes(key))
const call='assistant_prompt_candidates'
const start='let stale: Vec<_> = '+call+'(&store, session_id)?'
const stop='if stale.is_empty() {'
for(const anchor of [start,stop])assert.equal(source.split(anchor).length,2,anchor)
writeFileSync(file,source.replace(start,`let began=system::clock::handoff_ns();
        let candidates=${call}(&store, session_id)?;
        let loaded=system::clock::handoff_ns();
        let count=candidates.len();
        let stale: Vec<_> = candidates`).replace(stop,`eprintln!("CLEAN {} [{},{},{},{},{},${Number(key==='next')}]", session_id,began,loaded,system::clock::handoff_ns(),count,stale.len()); ${stop}`))

const updated=readFileSync(file,'utf8')
const saved='messages.save(session_id, msg)?;\n                }\n            }\n            Ok(())'
assert.equal(updated.split(saved).length,2)
writeFileSync(file,updated.replace(saved,saved.replace('msg)?;', 'msg)?; eprintln!("WRITEBACK {} {}",session_id,id);')))
