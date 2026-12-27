import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const db='crates/turns/src/db/'
const file=key=>db+'bench_'+key+'.rs'
const old=readFileSync(file('current'),'utf8')
const next=readFileSync(db+'transcript.rs','utf8')
function replace(s,marker,value){
 assert.equal(s.split(marker).length,2,marker)
 return s.replace(marker,value)
}
const keys=['current','next','strict']
writeFileSync(file('next'),next)
for(const [key,code] of [['current',old],['next',next],['strict',readFileSync(file('strict'),'utf8')]])console.log('SOURCE',key,createHash('sha256').update(code).digest('hex'))
let root=readFileSync(db+'mod.rs','utf8')
root=replace(root,'mod transcript;',keys.map(k=>'mod bench_'+k+';').join('\n'))
root=replace(root,'pub use transcript::transcript_page;',`pub fn transcript_page(store: &store::Store, session: &str, leaf: Option<&str>, before: Option<&str>, limit: usize) -> system::error::Result<(Vec<StoredChatMessage>,bool)> {
 static MODE:std::sync::LazyLock<String>=std::sync::LazyLock::new(||std::env::var("ORX_BENCH_MODE").expect("Missing bench mode"));
 match MODE.as_str() {
 ${keys.map(k=>'"'+k+'" => bench_'+k+'::transcript_page(store,session,leaf,before,limit),').join('\n')}
 _ => panic!("Unknown benchmark mode")
 }
}`)
writeFileSync(db+'mod.rs',root)
