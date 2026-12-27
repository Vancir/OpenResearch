set -euo pipefail
umask 077
volume=/data/local2/songliu
cache=$volume/orx-fix-build
export PATH=$cache/cargo/bin:$cache/node/bin:/usr/bin:/bin
export RUSTUP_HOME=$cache/rustup CARGO_HOME=$cache/cargo PLAYWRIGHT_BROWSERS_PATH=$cache/browsers
export CARGO_TARGET_DIR=$volume/orx-p3-build/target CARGO_BUILD_JOBS=4
export CARGO_NET_OFFLINE=true RAYON_NUM_THREADS=4
work=$(mktemp -d "$volume/orx-p3.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR=$work/tmp
mkdir -p "$TMPDIR" "$work/src" "$CARGO_TARGET_DIR"
cp -a . "$work/src/"
cd "$work/src"
rustc --version
node --version
uptime
for f in Cargo.lock e2e/pnpm-lock.yaml ui/pnpm-lock.yaml; do
  cmp "$f" "$cache/src/$f"
done
cp -a "$cache/src/ui/node_modules" ui/
cp -a "$cache/src/e2e/node_modules" e2e/
cp -a "$cache/src/ui/project.inlang/cache" ui/project.inlang/
node --input-type=module -e "import {createRequire} from 'node:module'; const pw=createRequire(process.cwd()+'/e2e/package.json')('@playwright/test'); const b=await pw.chromium.launch(); console.log(b.version()); await b.close()"
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":3,"unit":"builds"}'
for key in filtered next current; do
  if [ "$key" != filtered ]; then
    git apply --unidiff-zero --reverse benchmarks/browser/$key.patch
  fi
  sha256sum -c "benchmarks/browser/$key.sha256"
  (cd ui && node node_modules/vite/bin/vite.js build > "$work/ui.log" 2>&1) || { tail -50 "$work/ui.log"; exit 1; }
  tail -1 "$work/ui.log"
  (cd ui/dist && find . -type f ! -name '*.gz' -print0 | sort -z | xargs -0 sha256sum > "$work/$key.assets")
  if [ "$key" != current ]; then
    if [ "$key" = filtered ]; then touch crates/store-sql/src/lib.rs crates/store/src/lib.rs; fi
    node --input-type=module <<'JS'
import {readdirSync,readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
const files=readdirSync('ui/dist/assets').filter(p=>p.endsWith('.gz'))
assert(files.length)
for(const p of files){
 const path='ui/dist/assets/'+p
 assert(gunzipSync(readFileSync(path)).equals(readFileSync(path.slice(0,-3))),path)
}
console.log('GZIP_VERIFIED',files.length)
JS
  else
    cmp "$work/current.assets" "$work/next.assets"
    test -z "$(find ui/dist/assets -name '*.gz' -print -quit)"
  fi
  touch crates/orx/build.rs
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" ui/dist/index.html "$key/"
  sha256sum "$key/orx" "$key/index.html"
  if [ "$key" = filtered ]; then
    echo '::orx:: {"step":1}'
  elif [ "$key" = next ]; then
    echo '::orx:: {"step":2}'
  fi
done
echo '::orx:: {"step":3}'
node benchmarks/browser/compare.mjs
node benchmarks/browser/filter.mjs
