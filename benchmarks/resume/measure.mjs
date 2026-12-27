import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const key=process.argv[2]
function inject(file,marker,insert){
 const s=readFileSync(file,'utf8')
 assert.equal(s.split(marker).length,2,marker)
 writeFileSync(file,s.replace(marker,insert))
}
if(key!=='base'){
 const links='crates/turns/src/db/links.rs'
 const marker='let page = store_sql::chat_ancestor_page(conn, session, &id, page_size as i64)?;'
 const name='pub fn branch_message_ids('
 inject(links,name,'std::thread_local! {pub static VISITS: std::cell::Cell<usize> = const {std::cell::Cell::new(0)};}\n'+name)
 if(key!=='current')inject(links,marker,marker+'\n        VISITS.set(VISITS.get()+page.len());')
 const file='crates/chats/src/delegation.rs'
 const start='pub fn transcript('
 const s=readFileSync(file,'utf8')
 const index=s.indexOf(') -> Result<String> {',s.indexOf(start))
 assert(index>s.indexOf(start)&&s.indexOf(start)>0)
 const anchor=s.slice(s.indexOf(start),index+21)
 inject(file,anchor,anchor+'\n    turns::db::VISITS.set(0);')
 const end='    let recent: Vec<String> = selected'
 const body=key==='current'?'messages':'selected'
 const cursor=key==='next'?'0':'usize::from(before.is_some())'
 const meta=key==='next'?'usize::from(location.is_some())':'0'
 inject(file,end,'    eprintln!("DECODE {} {} {} {} {}", session_id, '+body+'.len(), '+cursor+', '+meta+', turns::db::VISITS.get());\n'+end)
}
