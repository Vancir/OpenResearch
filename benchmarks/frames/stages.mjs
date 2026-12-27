import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'

const host='crates/agents-acp/src/process/host.rs'
function inject(file,needle,value){
 const source=readFileSync(file,'utf8')
 assert.equal(source.split(needle).length,2,needle)
 writeFileSync(file,source.replace(needle,()=>value))
}
const launch='agents_shared::lifecycle::spawn_reaper(self, None, Self::reap_idle_at);'
const baseline=readFileSync(new URL('baseline.in',import.meta.url),'utf8').replace('fn reap_idle_at','fn sequential')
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
            if arm=="sync" {
                host.sequential(now,policy).await;
            } else {
                host.reap_idle_at(now,policy).await;
            }
            eprintln!("PROBE end {}",started.elapsed().as_micros());
            std::fs::write(dir.join("done"),"done").unwrap();
        });`)
inject(host,'    async fn reap_idle_at(',baseline+'\n    async fn reap_idle_at(')
inject(host,'idle.retain(|(_, client, _)| !client.running_in(&scan));',`
            let arm = std::env::var("ORX_CHECK_ARM").unwrap();
            if arm=="async" {
                idle.retain(|(_,client,_)| !client.running_a_command());
            } else {
                idle.retain(|(_,client,_)| !client.running_in(&scan));
            }`)
inject(host,'            let Ok(mut saved) = slot.try_lock() else {',`
            if std::env::var("ORX_CHECK_ARM").unwrap()=="guard" {
                let dir=std::path::PathBuf::from(std::env::var_os("ORX_CHECK_DIR").unwrap());
                std::fs::write(dir.join("checked"),"checked").unwrap();
                for _ in 0..2000 {
                    if dir.join("release").exists() {break;}
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                assert!(dir.join("release").exists());
            }
            let Ok(mut saved) = slot.try_lock() else {`)
const end='client.end(Stop::Shutdown(true)).await;'
const src=readFileSync(host,'utf8')
assert.equal(src.split(end).length,3)
writeFileSync(host,src.replaceAll(end,'eprintln!("PROBE close {}",client.wire.keeper.pid()); '+end))
const cmd='match command("ps").args(["-axo", "pid=,ppid="]).output() {'
inject('crates/system/src/process.rs',cmd,'eprintln!("PROBE ps"); '+cmd)
