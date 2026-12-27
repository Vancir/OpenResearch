import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const file='crates/chats/src/handoff.rs'
const source=readFileSync(file,'utf8')
const start=source.indexOf('pub fn position_for(')
const end=source.indexOf('pub fn context(',start)
assert(start>0 && end>start)
let fn=source.slice(start,end)
function change(before,after){
 assert.equal(fn.split(before).length,2,before)
 fn=fn.replace(before,after)
}
const next=process.argv[2]==='next'
const leaf='let Some(leaf) = session.active_leaf_id'
change(leaf,'let start = std::time::Instant::now();\n    '+leaf)
if(next){
 change('let history;', 'let history; let loaded;')
 change('active_path(&history, Some(leaf))','loaded=history.len(); active_path(&history, Some(leaf))')
 change('messages.iter().collect()', 'loaded=messages.len(); messages.iter().collect()')
}else{
 change('Ok(position(', 'let loaded=messages.len(); let position=position(')
 change('    ))\n}', '    );\n    Ok(position)\n}')
}
change('    Ok(position)', '    eprintln!("POSITION {} {} {} {} {} {} {}", session.id, leaf, start.elapsed().as_nanos(), loaded, position.since.as_deref().unwrap_or("-"), position.switched, position.context_window.unwrap_or_default());\n    Ok(position)')
writeFileSync(file,source.slice(0,start)+fn+source.slice(end))
