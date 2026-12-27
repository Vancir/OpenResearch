use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

static CALLS: AtomicUsize = AtomicUsize::new(0);

struct Fixture(Child);

impl Fixture {
    fn new() -> Self {
        let mut child = Command::new("python3")
            .args(["-u", "-c", r#"
import subprocess, sys
children = []
try:
    print("ready")
    for cmd in sys.stdin:
        children.append(subprocess.Popen(["cat"], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, start_new_session=cmd.strip()=="detached"))
        print("ready")
finally:
    for p in children:
        p.stdin.close()
        p.wait()
"#])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        Self::ready(&mut child);
        let mut fixture = Self(child);
        fixture.add("ordinary");
        fixture
    }

    fn ready(child: &mut Child) {
        let mut line = String::new();
        BufReader::new(child.stdout.as_mut().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert_eq!(line, "ready\n");
    }

    fn add(&mut self, kind: &str) {
        writeln!(self.0.stdin.as_mut().unwrap(), "{kind}").unwrap();
        Self::ready(&mut self.0);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.0.stdin.take();
        assert!(self.0.wait().unwrap().success());
    }
}

fn scan() -> Vec<u8> {
    CALLS.fetch_add(1, Ordering::Relaxed);
    let result = Command::new("ps")
        .args(["-axo", "pid=,ppid="])
        .output()
        .unwrap();
    assert!(result.status.success() && !result.stdout.is_empty());
    result.stdout
}

fn cpu(who: i32) -> f64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
    let u = unsafe {
        assert_eq!(libc::getrusage(who, usage.as_mut_ptr()), 0);
        usage.assume_init()
    };
    (u.ru_utime.tv_sec + u.ru_stime.tv_sec) as f64 * 1000.0
        + (u.ru_utime.tv_usec + u.ru_stime.tv_usec) as f64 / 1000.0
}

async fn inspect<T: Send + 'static>(arm: &str, f: impl FnOnce() -> T + Send + 'static) -> T {
    if arm == "sync" {
        f()
    } else {
        tokio::task::spawn_blocking(f).await.unwrap()
    }
}

fn eligible(ids: &[u32], ages: &[Duration], policy: IdlePolicy, shared: bool) -> Vec<usize> {
    let mut snapshot = None;
    let idle: Vec<_> = ids
        .iter()
        .enumerate()
        .filter_map(|(i, &pid)| {
            let age = ages[i];
            if policy.max_idle.is_none() && age < policy.idle_timeout {
                return None;
            }
            let running = if shared {
                busy(pid, Some(snapshot.get_or_insert_with(scan)))
            } else {
                busy(pid, Some(&scan()))
            };
            (!running).then_some(i)
        })
        .collect();
    let durations: Vec<_> = idle.iter().map(|&i| ages[i]).collect();
    pick_idle(policy, &durations)
        .into_iter()
        .map(|(i, _)| idle[i])
        .collect()
}

#[derive(Clone, Copy, PartialEq)]
struct Idle {
    pid: u32,
    since: u64,
}

async fn confirm(arm: &str, selected: Idle, current: Idle, permission: bool) -> bool {
    if selected != current || permission {
        return false;
    }
    !inspect(arm, move || busy(current.pid, Some(&scan()))).await
}

async fn guards() {
    let mut a = Fixture::new();
    let mut b = Fixture::new();
    let ids = [a.0.id(), b.0.id()];
    let old = Idle {
        pid: ids[0],
        since: 1,
    };
    let ages = [Duration::from_secs(901); 2];
    let snapshot = scan();
    assert!(busy(ids[0], None) && !busy(ids[0], Some(&snapshot)));
    for arm in ["sync", "async", "batch"] {
        assert!(confirm(arm, old, old, false).await);
        assert!(!confirm(arm, old, Idle { since: 2, ..old }, false).await);
        assert!(!confirm(arm, old, Idle { pid: ids[1], ..old }, false).await);
        assert!(!confirm(arm, old, old, true).await);
    }
    assert_eq!(eligible(&ids, &ages, IdlePolicy::DEFAULT, true), [0, 1]);
    a.add("detached");
    assert!(!busy(ids[0], Some(&snapshot)));
    for arm in ["sync", "async", "batch"] {
        assert!(!confirm(arm, old, old, false).await);
        assert_eq!(
            eligible(&ids, &ages, IdlePolicy::DEFAULT, arm == "batch"),
            [1]
        );
        assert!(eligible(
            &ids,
            &[Duration::from_secs(45); 2],
            IdlePolicy::LOW_MEMORY,
            arm == "batch"
        )
        .is_empty());
    }
    b.add("detached");
    assert!(eligible(&ids, &ages, IdlePolicy::DEFAULT, true).is_empty());
    println!("GUARDS_VERIFIED");
}

async fn trial(arm: &str, roots: &[u32], name: &str, j: usize, step: usize) {
    let low = name == "low";
    let policy = if low {
        IdlePolicy::LOW_MEMORY
    } else {
        IdlePolicy::DEFAULT
    };
    let ids = roots.to_vec();
    let n = ids.len();
    let ages: Vec<_> = (0..n)
        .map(|i| Duration::from_secs((if low { 45 } else { 901 }) + i as u64))
        .collect();
    let shared = arm == "batch";
    let pulse = tokio::spawn(async {
        let mut now = Instant::now();
        let mut gaps = Vec::new();
        loop {
            tokio::time::sleep(Duration::from_millis(10)).await;
            gaps.push(now.elapsed().as_secs_f64() * 1000.);
            now = Instant::now();
            if FINISHED.load(Ordering::Acquire) != 0 {
                return gaps;
            }
        }
    });
    tokio::time::sleep(Duration::from_millis(15)).await;
    CALLS.store(0, Ordering::Relaxed);
    let user = cpu(libc::RUSAGE_SELF);
    let child = cpu(libc::RUSAGE_CHILDREN);
    let start = Instant::now();
    let picked = inspect(arm, move || eligible(&ids, &ages, policy, shared)).await;
    let pre = start.elapsed().as_secs_f64() * 1000.;
    let limit = if name == "mixed" { n / 2 } else { n };
    assert_eq!(picked, (usize::from(low)..limit).collect::<Vec<_>>());
    for &i in &picked {
        let old = Idle {
            pid: roots[i],
            since: 1,
        };
        assert!(confirm(arm, old, old, false).await);
    }
    let wall = start.elapsed().as_secs_f64() * 1000.;
    let child = cpu(libc::RUSAGE_CHILDREN) - child;
    let own = cpu(libc::RUSAGE_SELF) - user;
    let scans = CALLS.load(Ordering::Relaxed);
    assert_eq!(scans, if shared { 1 } else { n } + picked.len());
    FINISHED.store(1, Ordering::Release);
    let gap = pulse.await.unwrap().into_iter().fold(0.0, f64::max);
    FINISHED.store(0, Ordering::Release);
    let total = child + own;
    println!(
        r#"REAP {{"arm":"{arm}","case":"{name}","n":{n},"j":{j},"calls":{scans},"pre":{pre:.5},"wall":{wall:.5},"child":{child:.5},"own":{own:.5},"cpu":{total:.5},"gap":{gap:.5}}}"#
    );
    println!(
        r#"::orx:: {{"step":{step},"m":{{"{arm}_{name}_{n}_cpu":{total:.5},"{arm}_{name}_{n}_wall":{wall:.5},"{arm}_{name}_{n}_gap":{gap:.5}}}}}"#
    );
}

static FINISHED: AtomicUsize = AtomicUsize::new(0);

fn main() {
    let smoke = std::env::args().nth(1).as_deref() == Some("--smoke");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    runtime.block_on(async {
        println!(r#"::orx:: {{"phase":"guards","step":0,"of":1,"unit":"checks"}}"#);
        guards().await;
        println!(r#"::orx:: {{"step":1}}"#);
        let orders = [
            [0, 1, 2],
            [2, 1, 0],
            [1, 2, 0],
            [0, 2, 1],
            [2, 0, 1],
            [1, 0, 2],
        ];
        let arms = ["sync", "async", "batch"];
        let cases = [
            (16, "due"),
            (1, "low"),
            (4, "due"),
            (16, "low"),
            (1, "due"),
            (4, "low"),
            (if smoke { 4 } else { 16 }, "mixed"),
        ];
        let fixtures: Vec<_> = (0..if smoke { 4 } else { 16 })
            .map(|_| Fixture::new())
            .collect();
        let ids: Vec<_> = fixtures.iter().map(|f| f.0.id()).collect();
        let detached: Vec<_> = (0..ids.len() / 2)
            .map(|_| {
                let mut f = Fixture::new();
                f.add("detached");
                f
            })
            .collect();
        let mut mixed = ids[..ids.len() / 2].to_vec();
        mixed.extend(detached.iter().map(|f| f.0.id()));
        let rounds = if smoke { 1 } else { 12 };
        let count = if smoke { 15 } else { 252 };
        println!(r#"::orx:: {{"phase":"probe","step":0,"of":{count},"unit":"visits"}}"#);
        let mut step = 0;
        for j in 0..rounds {
            for k in 0..cases.len() {
                let i = (j + k) % cases.len();
                let (n, name) = cases[i];
                if n > ids.len() {
                    continue;
                }
                for index in orders[(j + i) % 6] {
                    step += 1;
                    let roots = if name == "mixed" { &mixed } else { &ids[..n] };
                    trial(arms[index], roots, name, j, step).await;
                }
            }
        }
        assert_eq!(step, count);
        println!("REAP_VERIFIED {step}");
    });
}
