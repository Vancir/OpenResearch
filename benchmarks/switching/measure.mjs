import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const current=process.argv[2]==='current'
const paged=process.argv[2]==='paged'
if(paged){
 const file='crates/turns/src/db/turns.rs'
 let text=readFileSync(file,'utf8')
 function before(line,prefix){
  assert.equal(text.split(line).length,2)
  text=text.replace(line,prefix+'\n'+line)
 }
 before('pub fn visit_branch_until(', 'std::thread_local! {pub static FETCHED: std::cell::Cell<usize> = const {std::cell::Cell::new(0)};}')
 before('let Some((message, possible)) = first else {','FETCHED.set(usize::from(first.is_some()));')
 before('for (message, possible) in fallback {','FETCHED.set(fallback.len());')
 before('for NativeAncestor { message, possible } in page {','FETCHED.set(FETCHED.get()+page.len());')
 writeFileSync(file,text)
}
function insert(file,before,after,report){
 const text=readFileSync(file,'utf8')
 const from=text.indexOf(before),to=text.indexOf(after,from)
 assert(from>0&&to>from)
 let body=text.slice(from,to)
 if(paged&&file.endsWith('switch.rs')){
  body='turns::db::FETCHED.set(0);\n'+body+'let metadata_rows=turns::db::FETCHED.get();\n'
 }else if(!current&&file.endsWith('switch.rs')){
  const lookup='let rows = turns::db::branch_rows(&store, session_id)?;'
  assert.equal(body.split(lookup).length,2)
  body='let mut metadata_rows = None;\n'+body.replace(lookup,lookup+'\nmetadata_rows = Some(rows.len());')
 }
 writeFileSync(file,text.slice(0,from)+'let measured=std::time::Instant::now();\n'+body+
  'let ns=measured.elapsed().as_nanos();\n'+report+'\n'+text.slice(to))
}
insert('crates/chats/src/switch.rs',
 current?'let messages = turns::Turns::messages(&store, session_id)?;':'let forks = forks_at_message(&agent.harness);',
 'let mut part = WirePart::tool("provider_switch"',
 `eprintln!("SELECT {} {}",session_id,serde_json::json!({"ns":ns,"loaded":${current?'messages.len()':'metadata_rows'},"kind":"${current?'messages':'metadata'}","resume":resume,"at":fork_at}));`)
insert('crates/chats/src/handoff.rs',
 current?'let messages = turns::Turns::messages(store, &session.id)?;':'let prior = if since.is_none() {',
 'Ok(shorten(\n        &format!("{header}{transcript}{footer}")',
 `eprintln!("CONTEXT {} {}",session.id,serde_json::json!({"ns":ns,"loaded":${current?'messages.len()':'path.len()'},"since":since,"seen":seen.is_some(),"headerBytes":header.len(),"transcriptBytes":transcript.len(),"budget":budget(context_window)}));`)
