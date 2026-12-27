import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'

const host='crates/agents-acp/src/process/host.rs'
function inject(file,needle,value){
 const source=readFileSync(file,'utf8')
 assert.equal(source.split(needle).length,2,needle)
 writeFileSync(file,source.replace(needle,()=>value))
}
const launch='agents_shared::lifecycle::spawn_reaper(self, None, Self::reap_idle_at);'
const candidate=readFileSync(new URL('candidate.in',import.meta.url),'utf8')
inject(host,launch,`
        let host = Arc::downgrade(self);
        tokio::spawn(async move {
            let dir = std::path::PathBuf::from(std::env::var_os("ORX_CHECK_DIR").unwrap());
            let go = dir.join("go");
            while !go.exists() {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            let data = std::fs::read_to_string(go).unwrap();
            let (arm,kind) = data.split_once(' ').unwrap();
            let policy = if kind=="low" { agents_shared::lifecycle::IdlePolicy::LOW_MEMORY } else { agents_shared::lifecycle::IdlePolicy::DEFAULT };
            let now = Instant::now() + std::time::Duration::from_secs(if kind=="low" {45} else {901});
            let host = host.upgrade().unwrap();
            let started = Instant::now();
            eprintln!("PROBE begin {arm} {kind}");
            host.reap_idle_at(now,policy).await;
            eprintln!("PROBE end {}",started.elapsed().as_micros());
            std::fs::write(dir.join("done"),"done").unwrap();
        });`)
const input=readFileSync(host,'utf8')
const start=input.indexOf('        for (index, _) in agents_shared::lifecycle::pick_idle(policy, &ages) {')
const stop=input.indexOf('\n    }\n}',start)
assert(start>0&&stop>start)
const control=input.slice(start,stop)
assert(candidate.includes('for_each_concurrent(4,'))
inject(host,control,`
        let arm=std::env::var("ORX_CHECK_ARM").unwrap();
        let limit=match arm.as_str() {"serial"=>1,"two"=>2,"four"|"guard"=>4,_=>unreachable!()};
        if limit==1 {
${control}
        } else {
${candidate.replace('for_each_concurrent(4,','for_each_concurrent(limit,')}
        }`)
inject(host,'        self.prune_slots();\n        let slots:',`
        let clock = Instant::now();
        self.prune_slots();
        let slots:`)
inject(host,'let mut saved = slot.try_lock_owned().ok()?;',`
            if std::env::var("ORX_CHECK_ARM").unwrap()=="guard" {
                let dir=std::path::PathBuf::from(std::env::var_os("ORX_CHECK_DIR").unwrap());
                std::fs::write(dir.join("checked"),"checked").unwrap();
                for _ in 0..2000 {
                    if dir.join("release").exists() {break;}
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                assert!(dir.join("release").exists());
            }
            let mut saved = slot.try_lock_owned().ok()?;`)
const end='client.end(Stop::Shutdown(true)).await;'
const src=readFileSync(host,'utf8')
assert.equal(src.split(end).length,3)
writeFileSync(host,src.replaceAll(end,`
    let pid=client.wire.keeper.pid();
    eprintln!("PROBE close {} {}",pid,clock.elapsed().as_micros());
    ${end}
    eprintln!("PROBE ended {} {}",pid,clock.elapsed().as_micros());`))
const cmd='match command("ps").args(["-axo", "pid=,ppid="]).output() {'
inject('crates/system/src/process.rs',cmd,'eprintln!("PROBE ps"); '+cmd)
