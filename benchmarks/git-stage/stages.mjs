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
appendFileSync('crates/system/src/clock.rs',`
pub fn children_us() -> i64 {
    let mut r: libc::rusage=unsafe { std::mem::zeroed() };
    assert_eq!(unsafe { libc::getrusage(libc::RUSAGE_CHILDREN,&mut r) },0);
    (r.ru_utime.tv_sec+r.ru_stime.tv_sec)*1000000+r.ru_utime.tv_usec as i64+r.ru_stime.tv_usec as i64
}
thread_local! { static COMMANDS: std::cell::RefCell<Option<Vec<(&'static str,u64,u64)>>> = const { std::cell::RefCell::new(None) }; }
pub fn record_git(kind: &'static str, start:u64) {
    COMMANDS.with_borrow_mut(|c| if let Some(items)=c { items.push((kind,start,handoff_ns())); });
}
pub fn git_calls<T>(f:impl FnOnce()->T)->(T,Vec<(&'static str,u64,u64)>) {
    COMMANDS.set(Some(Vec::new()));
    let x=f();
    (x,COMMANDS.take().unwrap())
}
`)
const project='crates/projects/src/git.rs'
const system='crates/system/src/git.rs'
replace(system,'let out = cmd\n        .args(long_paths())','let began=crate::clock::handoff_ns(); let out = cmd\n        .args(long_paths())')
replace(system,'if !out.status.success() {',`crate::clock::record_git(match args[0]{"log"=>"log","rev-parse" if args.contains(&"--verify")=>"verify","rev-parse"=>"branch",_=>"other"},began);
    if !out.status.success() {`)
const bytes='let out = cmd\n        .args(args)\n        .output()'
const byteBody=readFileSync(project,'utf8').split('fn git_bytes(')[1].split('fn cap_diff(')[0]
assert(byteBody.includes(bytes))
replace(project,byteBody,byteBody.replace(bytes,'let began=system::clock::handoff_ns(); '+bytes)
 .replace('let code = out.status','system::clock::record_git(if args.contains(&"diff"){"diff"}else{"others"},began); let code = out.status'))
const probe='if base.is_none() && head == "HEAD" {'
replace(project,probe,'if base.is_none() && head == "HEAD" && matches!(std::env::var("ORX_BENCH_GIT").as_deref(),Ok("fast"|"both")) {')
const h='crates/chats/src/handoff.rs'
const body=readFileSync(h,'utf8').split(' -> Result<Workspace> {')[1].split('    let text = worktree_state(')[0]
assert(body.includes('tokio::try_join!'))
replace(h,body,`
    use system::clock::{children_us,git_calls,handoff_ns};
    let key=std::env::var("ORX_BENCH_GIT").unwrap();
    let cwd=projects::git::Repo::open(&root);
    let cpu=children_us();
    let start=handoff_ns();
    let (branch,files,commits,mut calls)=if matches!(key.as_str(),"dual"|"both") {
        let files=tokio::task::spawn_blocking(move || git_calls(||cwd.changed_files("HEAD")));
        let cwd=projects::git::Repo::open(&root);
        let head=tokio::task::spawn_blocking(move ||git_calls(||(cwd.current_branch(),cwd.commits(None,"HEAD",15))));
        let ((files,mut calls),((branch,commits),other))=tokio::try_join!(files,head)?;
        calls.extend(other);
        (branch,files,commits,calls)
    } else {
        let ((branch,files,commits),calls)=tokio::task::spawn_blocking(move ||git_calls(||(cwd.current_branch(),cwd.changed_files("HEAD"),cwd.commits(None,"HEAD",15)))).await?;
        (branch,files,commits,calls)
    };
    let end=handoff_ns();
    let child_us=children_us()-cpu;
    calls.sort_by_key(|x|x.1);
    eprintln!("GIT_TIME {}",serde_json::json!([key,start,end,child_us,calls]));
`)
