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
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":2,"unit":"builds"}'
for key in next current; do
  if [ "$key" = current ]; then
    git apply --unidiff-zero --reverse benchmarks/pending/current.patch
    sha256sum -c benchmarks/interleave/source.sha256
  else
    sha256sum -c benchmarks/pending/next.sha256
    (cd ui && node node_modules/vite/bin/vite.js build > "$work/ui.log" 2>&1) || { tail -50 "$work/ui.log"; exit 1; }
    tail -1 "$work/ui.log"
    touch crates/store-sql/src/lib.rs crates/store/src/lib.rs crates/orx/build.rs
  fi
  cp crates/chats/src/handoff.rs crates/turns/src/db/links.rs crates/turns/src/db/transcript.rs "$work/"
  node benchmarks/interleave/measure.mjs
  node benchmarks/pending/measure.mjs
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  cp "$work/handoff.rs" crates/chats/src/
  cp "$work/links.rs" "$work/transcript.rs" crates/turns/src/db/
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" "$key/"
  sha256sum "$key/orx"
  if [ "$key" = next ]; then
    printf '%s\n' '::orx:: {"step":1}'
  fi
done
printf '%s\n' '::orx:: {"step":2}'
node benchmarks/pending/compare.mjs
ORX_E2E_BINARY="$PWD/current/orx" node benchmarks/interleave/compare.mjs
