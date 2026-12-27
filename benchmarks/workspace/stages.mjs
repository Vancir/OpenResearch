import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs'

function replace(file,needle,value){
 const source=readFileSync(file,'utf8')
 assert.equal(source.split(needle).length,2,needle)
 writeFileSync(file,source.replace(needle,()=>value))
}

appendFileSync('crates/system/src/clock.rs',`
pub fn handoff_ns() -> u64 {
    static ORIGIN: std::sync::LazyLock<u64> = std::sync::LazyLock::new(||
        std::env::var("ORX_BENCH_ORIGIN").map_or(0, |v| v.parse().unwrap())
    );
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    #[cfg(target_os="macos")]
    let clock = libc::CLOCK_MONOTONIC_RAW;
    #[cfg(not(target_os="macos"))]
    let clock = libc::CLOCK_MONOTONIC;
    assert_eq!(unsafe { libc::clock_gettime(clock, &mut ts) }, 0);
    (ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64) - *ORIGIN
}
`)
const acp='crates/agents-acp/src/process/launch.rs'
const before='let kept = keep::spawn(keep::Keep {'
replace(acp,before,'let before_spawn=system::clock::handoff_ns(); '+before)
const after='connect(\n        definition,\n        cwd,\n        session_id,\n        Some(events),'
replace(acp,after,`eprintln!("SPAWN {} {}",session_id,serde_json::json!([before_spawn,system::clock::handoff_ns(),kept.handle().pid()]));
    `+after)
const file='e2e/src/fake-agent.ts'
const origin='const control = process.env.ORX_E2E_AGENT'
replace(file,origin,'const loadedAt = process.hrtime.bigint()\n'+origin)
for(const arrow of ['←','→']){
 const match='${process.pid} '+arrow+' ${line}'
 replace(file,match,'${process.pid} '+arrow+' ${loadedAt} ${process.hrtime.bigint()} ${line}')
}
const submit='submit_chat_message(cx, id, req, None).await'
replace('crates/chats/src/commands/mod.rs',submit,'eprintln!("SUBMIT {} {}",id,system::clock::handoff_ns()); '+submit)
const launched='let launched = launching.launch(start)?;'
replace('crates/chats/src/lib.rs',launched,launched+' eprintln!("SLOT {} [{}]",session_id,system::clock::handoff_ns());')
const driver='crates/agents-acp/src/driver.rs'
const book='let (cwd, _) = ctx\n        .events\n        .playbook(Some(crate::SPEC.session_skills_dir))'
replace(driver,book,'let before_book=system::clock::handoff_ns(); '+book)
const open='let session = open_session(ctx, definition, &cwd, true, None, None).await?;'
replace(driver,open,'let after_book=system::clock::handoff_ns(); '+open+' eprintln!("BOOK {} [{},{}]",ctx.session_id,before_book,after_book);')
const stale='ctx.sink.record(Record::StalePrompts)?;'
replace(driver,stale,'let before_stale=system::clock::handoff_ns(); '+stale+' let after_stale=system::clock::handoff_ns();')
const get='let mut client = host\n        .get(&session, definition, cwd, log, ctx.harness.copies)\n        .await?;'
replace(driver,get,'let before_get=system::clock::handoff_ns(); '+get+' eprintln!("CLIENT {} [{},{},{},{}]",ctx.session_id,before_stale,after_stale,before_get,system::clock::handoff_ns());')
const host='crates/agents-acp/src/process/host.rs'
const skills='let skills_fingerprint = session.skills_fingerprint;'
replace(host,skills,'let before_skills=system::clock::handoff_ns(); '+skills)
const loaded='.map_err(|error| anyhow!("skill catalog task failed: {error}"))?;'
replace(host,loaded,loaded+' eprintln!("SKILLS {} [{},{}]",session_id,before_skills,system::clock::handoff_ns());')
const fixture='self.upsert_part(part);'
replace('crates/turns/src/sink.rs',fixture,`
if part.prompt.as_ref().and_then(|p| p.header.as_deref())==Some("Interrupted workspace fixture") {
    let mut group=WirePart::text("fixture-group","Diagnostic");
    for name in ["orphan","held","local","answered"] {
        let mut prompt=part.prompt.clone().unwrap();
        prompt.header=Some(name.to_owned());
        prompt.native_id=(name!="local").then(|| name.to_owned());
        prompt.resolved=name=="answered";
        if prompt.resolved {prompt.approved=Some(false);}
        group.children.push(WirePart::prompt(format!("fixture-{name}"),prompt));
    }
    self.upsert_part(group);
    self.flush().unwrap();
    let read=|| {
        let data=Turns::message(&Store::open().unwrap(),&self.assistant.id).unwrap().unwrap();
        let msg=stored_to_wire(&data);
        let children=&msg.parts.iter().find(|p|p.id=="fixture-group").unwrap().children;
        assert_eq!(children[3].prompt.as_ref().unwrap().approved,Some(false));
        let states=children.iter().map(|p|p.prompt.as_ref().unwrap().resolved).collect::<Vec<_>>();
        (states,msg.parts)
    };
    let held=self.host.hold_card(&mut self.host.pending_permissions.lock().unwrap(),&self.session_id,"fixture-held".to_owned());
    assert_eq!(read().0,[false,false,false,true]);
    self.host.permissions().resolve_stale_prompts(&self.session_id).unwrap();
    assert_eq!(read().0,[true,false,false,true]);
    drop(held);
    self.host.permissions().resolve_stale_prompts(&self.session_id).unwrap();
    let (states,parts)=read();
    assert_eq!(states,[true,true,false,true]);
    self.assistant.parts=parts;
    eprintln!("NESTED_OK {}",self.session_id);
}
`+fixture)

appendFileSync('crates/system/src/clock.rs',`
pub mod bench_reads {
    use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
    pub static QUERIES: AtomicU64=AtomicU64::new(0);
    pub static SQL: AtomicU64=AtomicU64::new(0);
    pub static TURNS: AtomicU64=AtomicU64::new(0);
    pub static BYTES: AtomicU64=AtomicU64::new(0);
    pub fn snapshot() -> [u64;4] {
        [QUERIES.load(Relaxed),SQL.load(Relaxed),TURNS.load(Relaxed),BYTES.load(Relaxed)]
    }
}
`)
const store='crates/store/src/open.rs'
const configured='store_sql::configure(&mut conn, BUSY_TIMEOUT)'
replace(store,configured,`
    use diesel::connection::{Connection,InstrumentationEvent};
    use std::sync::atomic::Ordering::Relaxed;
    let mut begin=None;
    conn.set_instrumentation(move |event: InstrumentationEvent<'_>| match event {
        InstrumentationEvent::StartQuery{..}=>begin=Some(std::time::Instant::now()),
        InstrumentationEvent::FinishQuery{..}=>{
            if let Some(t)=begin.take(){
                system::clock::bench_reads::SQL.fetch_add(t.elapsed().as_nanos() as u64,Relaxed);
                system::clock::bench_reads::QUERIES.fetch_add(1,Relaxed);
            }
        }
        _=>{}
    });
    `+configured)
const turns='crates/turns/src/db/turns.rs'
const field='pub prepared_input: String,'
replace(turns,field,'#[diesel(deserialize_as=MeasuredInput)]\n    '+field)
appendFileSync(turns,`
#[derive(diesel::deserialize::FromSqlRow)]
pub struct MeasuredInput(String);
impl diesel::deserialize::FromSql<Text,diesel::sqlite::Sqlite> for MeasuredInput {
    fn from_sql(value: <diesel::sqlite::Sqlite as diesel::backend::Backend>::RawValue<'_>) -> diesel::deserialize::Result<Self> {
        use std::sync::atomic::Ordering::Relaxed;
        let text=<String as diesel::deserialize::FromSql<Text,diesel::sqlite::Sqlite>>::from_sql(value)?;
        system::clock::bench_reads::TURNS.fetch_add(1,Relaxed);
        system::clock::bench_reads::BYTES.fetch_add(text.len() as u64,Relaxed);
        Ok(Self(text))
    }
}
impl From<MeasuredInput> for String {
    fn from(input:MeasuredInput)->String {input.0}
}
`)
const check='unconfirmed.insert(turns::db::unconfirmed_chat_replies(store, &session.id)?)'
replace('crates/chats/src/handoff.rs',check,`{
    let start=system::clock::handoff_ns();
    let rows=turns::db::unconfirmed_chat_replies(store,&session.id)?;
    let stop=system::clock::handoff_ns();
    if matches!(scan,Scan::Position) {
        eprintln!("REPLIES {} [{},{},{}]",session.id,start,stop,rows.len());
    }
    unconfirmed.insert(rows)
}`)
const state='let prepared = handoff::prepare_context(owners, &store, &session, &turn, workspace);'
replace('crates/chats/src/lib.rs',state,`eprintln!("STORED_INPUT {} {}",session_id,turn.prepared_input.len());
        `+state)
function snapshot(path,anchor,tag,id){
 replace(path,anchor,'eprintln!("DB_'+tag+' {} {:?}",'+id+',system::clock::bench_reads::snapshot()); '+anchor)
}
snapshot('crates/chats/src/commands/mod.rs',submit,'START','id')
snapshot('crates/chats/src/lib.rs',launched,'LAUNCH','session_id')
snapshot(driver,get,'CLIENT','ctx.session_id')
