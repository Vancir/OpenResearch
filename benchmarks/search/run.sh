set -euo pipefail
umask 077
volume=/data/local2/songliu
cache=$volume/orx-fix-build
build=$volume/orx-p4-build
export PATH=$cache/cargo/bin:$cache/node/bin:/usr/bin:/bin
export RUSTUP_HOME=$cache/rustup CARGO_HOME=$cache/cargo
export CARGO_TARGET_DIR=$build/target CARGO_BUILD_JOBS=4 RAYON_NUM_THREADS=4 CARGO_NET_OFFLINE=true
export GOMAXPROCS=4 TOKIO_WORKER_THREADS=4
pin=$PWD/benchmarks/search
progress(){
  printf '::orx:: {"phase":"build","step":%s,"of":6}\n' "$1"
}
progress 0
test -d "$CARGO_TARGET_DIR"
exec 9>"$build/compile.lock"
flock -n 9
work=$(mktemp -d "$build/search.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR=$work/tmp SQLITE_TMPDIR=$work/tmp SEARCH_RELEASES=$work/bin
mkdir -p "$TMPDIR" "$work/src" "$SEARCH_RELEASES/candidate"
release=$(cat "$pin/release-dir")
[[ $release =~ ^releases\.[a-zA-Z0-9]{8}$ ]]
ref=$build/$release
rustc --version
node --version
uptime
sha256sum -c "$pin/candidate.sha256"
(cd "$ref" && sha256sum --strict -c "$pin/control.sha256")
cat "$pin/control.sha256"
ln -s "$ref/immediate" "$SEARCH_RELEASES/immediate"
progress 1
(cd "$ref/ui" && LC_ALL=C find base integrated -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum) | cmp - "$pin/assets.sha256"
cmp Cargo.lock "$cache/src/Cargo.lock"
cmp e2e/package.json "$cache/src/e2e/package.json"
cmp e2e/pnpm-lock.yaml "$cache/src/e2e/pnpm-lock.yaml"
cp -a . "$work/src/"
cd "$work/src"
ln -s "$cache/src/e2e/node_modules" e2e/node_modules
cp -a "$ref/ui/integrated" ui/dist
progress 2
nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host --message-format=json-render-diagnostics | node --input-type=module -e '
  import {createInterface} from "node:readline"
  const wanted = new Set(["turns","chats","orx"])
  for await(const line of createInterface({input:process.stdin})) {
    const msg=JSON.parse(line)
    if(msg.reason==="compiler-artifact" && wanted.delete(msg.target.name)) {
      console.log("BUILT",msg.target.name)
      console.log("::orx:: "+JSON.stringify({phase:"build",step:5-wanted.size,of:6}))
    }
  }
  if(wanted.size) throw Error("Missing artifacts: "+[...wanted])
'
cp "$CARGO_TARGET_DIR/release/"{orx,orx-host} "$SEARCH_RELEASES/candidate/"
(cd "$SEARCH_RELEASES" && sha256sum candidate/{orx,orx-host})
flock -u 9
progress 6
node benchmarks/search/measure.mjs
