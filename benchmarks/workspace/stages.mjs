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
