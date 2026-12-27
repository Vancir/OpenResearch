import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const current=process.argv[2]==='current'
function insert(file,before,after,report){
 const text=readFileSync(file,'utf8')
 const from=text.indexOf(before),to=text.indexOf(after,from)
 assert(from>0&&to>from)
 writeFileSync(file,text.slice(0,from)+'let measured=std::time::Instant::now();\n'+text.slice(from,to)+
  'let ns=measured.elapsed().as_nanos();\n'+report+'\n'+text.slice(to))
}
insert('crates/chats/src/switch.rs',
 current?'let messages = turns::Turns::messages(&store, session_id)?;':'let forks = forks_at_message(&agent.harness);',
 'let mut part = WirePart::tool("provider_switch"',
 `eprintln!("SELECT {} {}",session_id,serde_json::json!({"ns":ns,"loaded":${current?'messages.len()':'0'},"resume":resume,"at":fork_at}));`)
insert('crates/chats/src/handoff.rs',
 current?'let messages = turns::Turns::messages(store, &session.id)?;':'let prior = if since.is_none() {',
 'Ok(shorten(\n        &format!("{header}{transcript}{footer}")',
 `eprintln!("CONTEXT {} {}",session.id,serde_json::json!({"ns":ns,"loaded":${current?'messages.len()':'path.len()'},"since":since}));`)
