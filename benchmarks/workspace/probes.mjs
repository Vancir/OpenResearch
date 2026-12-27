import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'

function inject(file,marker,body){
 const src=readFileSync(file,'utf8')
 assert.equal(src.split(marker).length,2,marker)
 writeFileSync(file,src.replace(marker,()=>body+marker))
}
function timeline(file,tag,markers,session){
 const prefix=tag.toLowerCase()
 const variables=markers.map((_,i)=>prefix+i)
 for(const [i,line] of markers.entries()){
  const log=i===markers.length-1?'eprintln!("'+tag+' {} {}", '+session+', serde_json::json!(['+variables+'])); ':''
  inject(file,line,'let '+variables[i]+'=system::clock::handoff_ns(); '+log)
 }
}
timeline('crates/chats/src/playbook.rs','FILES',[
 '\n    let store = store::Store::open()?;',
 'let playbook = workdir.join(PLAYBOOK_REL);',
 'let _guard = AGENT_FILES_LOCK',
 'let current = std::fs::read(&playbook)',
 'projects::skills::install_into(&workdir, session_skills_dir)?;',
 'exclude_agent_files(&common_git_dir);',
 'let _ = system::paths::create_dir_all(&projects::artifacts::dir(project));',
],'session_id')
timeline('crates/chats/src/lib.rs','ADMIT',[
 'let has_messages = turns::db::has_chat_messages(&store, session_id)?;',
 'let pending = shell::pending_input(&store, session.active_leaf_id.as_deref())?;',
 'let prepared = handoff::prepare_context(owners, &store, &session, &turn, workspace);',
 'let Some(launching) = self\n            .turns\n            .admit(session_id)',
 'let guard = launching.reservation();\n        let start = {',
 'if starts_session {\n            account::telemetry::capture',
 'self.emit(ChatEvent::ChatSession {\n            session: Box::new(session_json(&session, true)),\n        });\n        guard.announce(delegator);',
 'let launched = launching.launch(start)?;'
],'session_id')

const file='crates/chats/src/handoff.rs'
const narrow=process.argv[2]==='next'
const src=readFileSync(file,'utf8')
const calls=narrow?[
 'turns::db::unconfirmed_chat_replies(store, &session.id, Some(&message.id))?',
 /turns::db::unconfirmed_chat_replies\(\s*store,\s*&session.id,\s*None,\s*\)\?/
]:['turns::db::unconfirmed_chat_replies(store, &session.id)?']
let body=src
for(const [i,call] of calls.entries()){
 assert.equal(body.split(call).length,2)
 body=body.replace(call,query=>`{
    let start=system::clock::handoff_ns();
    let rows=${query};
    let stop=system::clock::handoff_ns();
    eprintln!("REPLIES {} [{},{},{},{},${narrow&&i===0}]",session.id,start,stop,rows.len(),matches!(scan,Scan::Switch));
    rows
 }`)
}
writeFileSync(file,body)
