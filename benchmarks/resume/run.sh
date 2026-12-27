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
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":4,"unit":"builds"}'
touch crates/store-sql/src/lib.rs crates/store/src/lib.rs
for key in next paged current base; do
  if [ "$key" != next ]; then
    git apply --unidiff-zero --reverse "benchmarks/resume/$key.patch"
  fi
  sha256sum -c "benchmarks/resume/$key.sha256"
  if [ "$key" = paged ]; then
    cmp next/index.html ui/dist/index.html
    if grep -q '^diff --git a/ui/' benchmarks/resume/paged.patch; then exit 1; fi
  else
    (cd ui && node node_modules/vite/bin/vite.js build > "$work/$key.log" 2>&1) || { tail -50 "$work/$key.log"; exit 1; }
    tail -1 "$work/$key.log"
  fi
  cp crates/turns/src/db/links.rs crates/chats/src/delegation.rs "$work/"
  node benchmarks/resume/measure.mjs "$key"
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  cp "$work"/links.rs crates/turns/src/db/
  cp "$work"/delegation.rs crates/chats/src/
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" ui/dist/index.html "$key/"
  sha256sum "$key/orx" "$key/index.html"
  if [ "$key" = next ]; then
    printf '%s\n' '::orx:: {"step":1}'
  elif [ "$key" = paged ]; then
    printf '%s\n' '::orx:: {"step":2}'
  elif [ "$key" = current ]; then
    printf '%s\n' '::orx:: {"step":3}'
  fi
done
printf '%s\n' '::orx:: {"step":4}'
node benchmarks/resume/paint.mjs
node benchmarks/resume/compare.mjs
