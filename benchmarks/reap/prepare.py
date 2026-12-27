from pathlib import Path
import re
import sys

dest = Path(sys.argv[1])
lock = Path('Cargo.lock').read_text()
(dest/'Cargo.lock').write_text(lock)
def pinned(name):
    return '='+re.search(r'name = "'+name+r'"\nversion = "([^"]+)"', lock)[1]

(dest/'Cargo.toml').write_text(f"""[package]
name = "reap-probe"
version = "0.0.0"
edition = "2021"

[dependencies]
libc = "{pinned('libc')}"
tokio = {{ version = "{pinned('tokio')}", features = ["rt", "time"] }}
""")
(dest/'src').mkdir()
policy = Path('crates/agents-shared/src/lifecycle.rs').read_text()
policy = policy[policy.index('pub const MIN_IDLE'):policy.index('pub fn spawn_reaper')]
policy = policy[:policy.index('    pub fn current')] + policy[policy.index('    pub fn over_limit'):]
proc = Path('crates/system/src/process.rs').read_text()
proc = proc[proc.index('pub fn runs_a_detached_command'):proc.index('/// Kills `pid`')]
start = proc.index('    let snapshot = match command("ps")')
end = proc.index('    let snapshot = String::from_utf8_lossy', start)
assert '["-axo", "pid=,ppid="]' in proc[start:end] and 'return true;' in proc[start:end]
proc = proc[:start] + '    let Some(snapshot) = snapshot else { return true };\n' + proc[end:]
proc = proc.replace('pub fn runs_a_detached_command(pid: u32)', 'fn busy(pid: u32, snapshot: Option<&[u8]>)')
proc = proc.replace('String::from_utf8_lossy(&snapshot)', 'String::from_utf8_lossy(snapshot)')
host = Path('crates/agents-acp/src/process/host.rs').read_text()
assert 'policy.max_idle.is_some() || age >= policy.idle_timeout' in host
assert host.count('!client.running_a_command()') == 2
(dest/'src/main.rs').write_text(policy + proc + Path('benchmarks/reap/probe.rs').read_text())
