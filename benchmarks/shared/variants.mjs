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
function between(s,first,last){
 const a=s.indexOf(first),b=s.indexOf(last,a)
 assert(a>=0&&b>a)
 return s.slice(a,b)
}
function layout(access,storage){
 const index=s=>between(s,'const MAX_APPENDED','struct Continuation')
 const bytes=s=>between(s,'+ table_bytes(&self.path.messages','+ table_bytes(&self.path.other)')
 const cost=s=>s===old?bytes(s):between(s,'+ path.messages.iter()', '+ table_bytes(&path.other)')
 return replace(replace(access,index(access),index(storage)),cost(access),cost(storage).replaceAll(access===old?'path.':'self.path.',access===old?'self.path.':'path.'))
}
function compact(s){
 s=replace(s,'HashMap<Uuid, i64>','HashMap<Uuid, i32>')
 s=replace(s,between(s,'        match message_uuid(id)','    }\n\n    fn visit'),`        message_uuid(id)
            .and_then(|key| self.messages.iter().find_map(|block| block.get(&key)))
            .map(|rank| i64::from(*rank))
            .or_else(|| self.other.get(id).copied())
`)
 s=replace(s, '                    return *previous == position;', '                    return i64::from(*previous) == position;')
 s=replace(s, '            self.messages[target].insert(key, position);\n            return true;',`            if let Ok(rank) = i32::try_from(position) {
                if !self.other.is_empty() && self.other.contains_key(id) {
                    return false;
                }
                self.messages[target].insert(key, rank);
                return true;
            }`)
 return replace(replace(s,'fn table_bytes<K>(map: &HashMap<K, i64>)','fn table_bytes<K, V>(map: &HashMap<K, V>)'),'size_of::<(K, i64)>()','size_of::<(K, V)>()')
}
const variants={current:old,share:layout(next,old),split:layout(old,next),next,packed:compact(next)}
assert.equal(layout(old,next).includes('self.path.messages.iter()'),true)
assert.equal(layout(next,old).includes('table_bytes(&path.messages)'),true)
for(const [key,source] of Object.entries(variants)){
 writeFileSync(file(key),source)
 console.log('SOURCE',key,createHash('sha256').update(source).digest('hex'))
}
const keys=Object.keys(variants)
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
