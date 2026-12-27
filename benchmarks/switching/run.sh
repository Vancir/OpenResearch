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
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":2,"unit":"builds"}'
for key in next current; do
  if [ "$key" != next ]; then
    git apply --unidiff-zero --reverse "benchmarks/switching/$key.patch"
  fi
  sha256sum -c "benchmarks/switching/$key.sha256"
  if [ "$key" = next ]; then
    (cd ui && node node_modules/vite/bin/vite.js build > "$work/ui.log" 2>&1) || { tail -50 "$work/ui.log"; exit 1; }
    tail -1 "$work/ui.log"
    touch crates/store-sql/src/lib.rs crates/store/src/lib.rs
  fi
  cp crates/chats/src/switch.rs crates/chats/src/handoff.rs "$work/"
  node benchmarks/switching/measure.mjs "$key"
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  cp "$work/handoff.rs" crates/chats/src/
  cp "$work/switch.rs" crates/chats/src/switch.rs
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" ui/dist/index.html "$key/"
  sha256sum "$key/orx" "$key/index.html"
  if [ "$key" = next ]; then
    printf '%s\n' '::orx:: {"step":1}'
  fi
done
printf '%s\n' '::orx:: {"step":2}'
node benchmarks/switching/startup.mjs next/orx
node benchmarks/switching/compare.mjs
