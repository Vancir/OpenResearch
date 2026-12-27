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
entry=$(mktemp -d "$volume/eXXXXXX")
entryCheck=$(mktemp -d "$volume/eXXXXXX")
trap 'rm -rf -- "$ORX_BENCH_ROOT" "$work" "$check" "$entry" "$entryCheck"' EXIT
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
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":3,"unit":"builds"}'
step=0
for key in next middle base; do
  if [ "$key" != next ]; then
    git apply --unidiff-zero --reverse "benchmarks/flow/$key.patch"
  fi
  sha256sum -c "benchmarks/flow/$key.sha256"
  (cd ui && node node_modules/vite/bin/vite.js build > "$work/$key.log" 2>&1) || { tail -50 "$work/$key.log"; exit 1; }
  touch crates/orx/build.rs crates/store-sql/src/lib.rs crates/store/src/lib.rs crates/system/src/lib.rs
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" ui/dist/index.html "$key/"
  sha256sum "$key/orx" "$key/index.html"
  step=$((step+1))
  printf '::orx:: {"step":%s}\n' "$step"
done
if cmp -s next/index.html middle/index.html; then echo "missing UI delta"; exit 1; fi
printf '%s\n' '::orx:: {"phase":"smoke","step":0,"of":1,"unit":"checks"}'
ORX_BENCH_ROOT="$check" node benchmarks/flow/compare.mjs --smoke --output-only
ORX_BENCH_ROOT="$entryCheck" node benchmarks/flow/sidebar.mjs --smoke
printf '%s\n' '::orx:: {"step":1}'
status=0
ORX_BENCH_ROOT="$entry" node benchmarks/flow/sidebar.mjs || status=$?
node benchmarks/flow/compare.mjs --output-only || status=$?
exit "$status"
