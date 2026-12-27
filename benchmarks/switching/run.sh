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
step=0
for key in paged next current; do
  case "$key" in
    paged) git apply --unidiff-zero benchmarks/switching/paged.patch ;;
    next) git apply --unidiff-zero --reverse benchmarks/switching/paged.patch ;;
    current) git apply --unidiff-zero --reverse benchmarks/switching/current.patch ;;
  esac
  sha256sum -c "benchmarks/switching/$key.sha256"
  if [ "$key" != current ]; then
    (cd ui && node node_modules/vite/bin/vite.js build > "$work/ui.log" 2>&1) || { tail -50 "$work/ui.log"; exit 1; }
    tail -1 "$work/ui.log"
    touch crates/store-sql/src/lib.rs crates/store/src/lib.rs
  fi
  touch crates/orx/build.rs
  cp crates/chats/src/switch.rs crates/chats/src/handoff.rs crates/turns/src/db/turns.rs "$work/"
  node benchmarks/switching/measure.mjs "$key"
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  cp "$work/handoff.rs" crates/chats/src/
  cp "$work/switch.rs" crates/chats/src/switch.rs
  cp "$work/turns.rs" crates/turns/src/db/turns.rs
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" ui/dist/index.html "$key/"
  sha256sum "$key/orx" "$key/index.html"
  step=$((step+1))
  printf '::orx:: {"step":%d}\n' "$step"
done
node benchmarks/switching/compare.mjs
