set -euo pipefail
umask 077
volume=/data/local2/songliu
cache=$volume/orx-fix-build
export PATH=$cache/cargo/bin:$cache/node/bin:/usr/bin:/bin
export RUSTUP_HOME=$cache/rustup CARGO_HOME=$cache/cargo PLAYWRIGHT_BROWSERS_PATH=$cache/browsers
export CARGO_TARGET_DIR=$volume/orx-p3-build/target CARGO_BUILD_JOBS=4
export CARGO_NET_OFFLINE=true RAYON_NUM_THREADS=4
work=$(mktemp -d "$volume/orx-p3.XXXXXXXX")
export ORX_BENCH_ROOT
ORX_BENCH_ROOT=$(mktemp -d "$volume/eXXXXXX")
check=$(mktemp -d "$volume/eXXXXXX")
trap 'rm -rf -- "$ORX_BENCH_ROOT" "$check" "$work"' EXIT
export TMPDIR=$work/tmp
mkdir -p "$TMPDIR" "$work/src" "$CARGO_TARGET_DIR"
cp -a . "$work/src/"
cd "$work/src"
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const file='e2e/src/orx.ts'
const source=readFileSync(file,'utf8')
const marker="realpathSync(mkdtempSync('/tmp/orx-e2e-'))"
assert.equal(source.split(marker).length,2)
writeFileSync(file,source.replace(marker,'realpathSync(process.env.ORX_BENCH_ROOT!)'))
JS
rustc --version
node --version
uptime
for f in Cargo.lock e2e/pnpm-lock.yaml ui/pnpm-lock.yaml; do
  cmp "$f" "$cache/src/$f"
done
cp -a "$cache/src/ui/node_modules" ui/
cp -a "$cache/src/e2e/node_modules" e2e/
cp -a "$cache/src/ui/project.inlang/cache" ui/project.inlang/
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":2,"unit":"builds"}'
for key in next current; do
  if [ "$key" = current ]; then
    git apply --unidiff-zero --reverse benchmarks/shared/current.patch
    sha256sum -c benchmarks/shared/current.sha256
  else
    sha256sum -c benchmarks/shared/next.sha256
    (cd ui && node node_modules/vite/bin/vite.js build > "$work/ui.log" 2>&1) || { tail -50 "$work/ui.log"; exit 1; }
    tail -1 "$work/ui.log"
    touch crates/store-sql/src/lib.rs crates/store/src/lib.rs crates/orx/build.rs
  fi
  cp crates/chats/src/delegation.rs crates/chats/src/shell.rs crates/store/src/open.rs crates/turns/src/db/links.rs crates/turns/src/db/transcript.rs "$work/"
  node benchmarks/shared/measure.mjs "$key"
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  cp "$work/delegation.rs" "$work/shell.rs" crates/chats/src/
  cp "$work/open.rs" crates/store/src/
  cp "$work/links.rs" "$work/transcript.rs" crates/turns/src/db/
  sha256sum -c "benchmarks/shared/$key.sha256"
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" "$key/"
  sha256sum "$key/orx"
  if [ "$key" = next ]; then
    printf '%s\n' '::orx:: {"step":1}'
  fi
done
printf '%s\n' '::orx:: {"step":2}'
printf '%s\n' '::orx:: {"phase":"smoke","step":0,"of":1,"unit":"checks"}'
ORX_CURRENT="$PWD/current/orx" ORX_NEXT="$PWD/next/orx" ORX_BENCH_ROOT="$check" node benchmarks/shared/compare.mjs --smoke
printf '%s\n' '::orx:: {"step":1}'
node benchmarks/shared/compare.mjs
