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
