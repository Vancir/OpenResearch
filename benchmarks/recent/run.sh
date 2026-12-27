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
trap 'rm -rf -- "$ORX_BENCH_ROOT" "$work" "$check"' EXIT
export TMPDIR=$work/tmp
mkdir -p "$TMPDIR" "$work/src" "$CARGO_TARGET_DIR"
cp -a . "$work/src/"
cd "$work/src"
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":2,"unit":"builds"}'
sha256sum -c benchmarks/recent/source.sha256
for f in Cargo.lock e2e/pnpm-lock.yaml;do cmp "$f" "$cache/src/$f";done
cp -a "$cache/src/ui/node_modules" ui/
cp -a "$cache/src/e2e/node_modules" e2e/
cp -a "$cache/src/ui/project.inlang/cache" ui/project.inlang/
old=b6c92ec682456ca4b035718f71ee2b4a77d00da4c08cbc5e235e99eaabd96c45
new=3049228272013099942065215b2f311b888d75deadafea33d375c381508b563c
pkg=$(realpath ui/node_modules/.pnpm/mdast-util-gfm@3.1.0/node_modules/mdast-util-gfm-autolink-literal)
[[ $pkg == "$work/src/ui/node_modules/.pnpm/"* ]]
if ! cmp -s ui/pnpm-lock.yaml "$cache/src/ui/pnpm-lock.yaml";then
  sed "s/$old/$new/g" "$cache/src/ui/pnpm-lock.yaml" | cmp - ui/pnpm-lock.yaml
  echo "8255fe0d5f83b2b389397db39a8b37d9ad17f9dfa862e5c4d1ff91606afebb75  $pkg/lib/index.js" | sha256sum -c -
  (cd "$pkg" && git apply --unidiff-zero "$work/src/benchmarks/recent/offline.patch")
fi
echo "c343205a5e4d9ed0866b1042af2054a90e85602d027d9c7678f29728ad776099  $pkg/lib/index.js" | sha256sum -c -
(cd ui && node node_modules/vite/bin/vite.js build > "$work/ui.log" 2>&1) || { tail -40 "$work/ui.log"; exit 1; }
touch crates/orx/build.rs crates/store-sql/src/lib.rs crates/store/src/lib.rs crates/system/src/lib.rs
file=crates/turns/src/db/history.rs
for key in next current; do
  if [[ "$key" == current ]]; then
    git apply -R benchmarks/recent/next.patch
  fi
  sha256sum -c "benchmarks/recent/$key.sha256"
  cp "$file" "$work/history.rs"
  cp crates/chats/src/lib.rs "$work/chats.rs"
  node benchmarks/recent/stages.mjs
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  cp "$work/history.rs" "$file"
  cp "$work/chats.rs" crates/chats/src/lib.rs
  mkdir "$key"
  cp "$CARGO_TARGET_DIR/release/orx" "$CARGO_TARGET_DIR/release/orx-host" "$key/"
  sha256sum "$key/orx"
  if [[ "$key" == next ]]; then printf '%s\n' '::orx:: {"step":1}'; fi
done
printf '%s\n' '::orx:: {"step":2}' '::orx:: {"phase":"smoke","step":0,"of":1,"unit":"checks"}'
ORX_BENCH_ROOT="$check" node benchmarks/recent/compare.mjs --smoke
printf '%s\n' '::orx:: {"step":1}'
node benchmarks/recent/compare.mjs
