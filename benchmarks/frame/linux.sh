set -euo pipefail
umask 077
volume=/data/local2/songliu
cache=$volume/orx-fix-build
build=$volume/orx-p4-build
export PATH=$cache/cargo/bin:$cache/node/bin:/usr/bin:/bin
export RUSTUP_HOME=$cache/rustup CARGO_HOME=$cache/cargo PLAYWRIGHT_BROWSERS_PATH=$cache/browsers
export CARGO_TARGET_DIR=$build/target CARGO_BUILD_JOBS=4 RAYON_NUM_THREADS=4 CARGO_NET_OFFLINE=true
export P4_BLOCKS=1
progress(){
  printf '::orx:: {"phase":"build","step":%s,"of":6,"unit":"checks"}\n' "$1"
}
progress 0
mkdir -p "$build"
exec 9>"$build/compile.lock"
flock -n 9
if [ ! -d "$CARGO_TARGET_DIR" ]; then
  cp -a --reflink=auto "$volume/orx-p3-build/target" "$CARGO_TARGET_DIR"
fi
work=$(mktemp -d "$build/work.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR=$work/tmp SQLITE_TMPDIR=$work/tmp GOMAXPROCS=4 TOKIO_WORKER_THREADS=4
mkdir -p "$TMPDIR" "$work/src"
cp -a . "$work/src/"
cd "$work/src"
rustc --version
node --version
uptime
cmp Cargo.lock "$cache/src/Cargo.lock"
cmp e2e/pnpm-lock.yaml "$cache/src/e2e/pnpm-lock.yaml"
cmp ui/package.json "$cache/src/ui/package.json"
cmp e2e/package.json "$cache/src/e2e/package.json"
cp -a "$cache/src/e2e/node_modules" e2e/
cp -a "$cache/src/ui/node_modules" ui/
cp -a "$cache/src/ui/project.inlang/cache" ui/project.inlang/
patch=patches/mdast-util-gfm-autolink-literal@2.0.1.patch
old=$(sha256sum "$cache/src/ui/$patch" | cut -d' ' -f1)
new=$(sha256sum "ui/$patch" | cut -d' ' -f1)
sed "s/$old/$new/g" "$cache/src/ui/pnpm-lock.yaml" | cmp - ui/pnpm-lock.yaml
module="ui/node_modules/.pnpm/mdast-util-gfm-autolink-literal@2.0.1_patch_hash=$old/node_modules/mdast-util-gfm-autolink-literal"
git -C "$module" apply --reverse "$cache/src/ui/$patch"
git -C "$module" apply "$PWD/ui/$patch"
echo "c343205a5e4d9ed0866b1042af2054a90e85602d027d9c7678f29728ad776099  $module/lib/index.js" | sha256sum -c -
node --input-type=module -e "import {createRequire} from 'node:module'; const pw=createRequire(process.cwd()+'/e2e/package.json')('@playwright/test'); const b=await pw.chromium.launch(); console.log(b.version()); await b.close()"
progress 1
export P4_CACHE=$(mktemp -d "$build/releases.XXXXXXXX")
export P4_VARIANTS=$P4_CACHE/ui
mkdir "$P4_VARIANTS"
echo "RELEASES $P4_CACHE"
ui_build(){
  (cd ui && nice -n 10 node node_modules/vite/bin/vite.js build > "$work/$1.log" 2>&1) || { tail -40 "$work/$1.log"; exit 1; }
  tail -1 "$work/$1.log"
  cp -a ui/dist "$P4_VARIANTS/$1"
}
server_build(){
  nice -n 10 cargo build --release --locked --offline --bin orx --bin orx-host
  mkdir "$P4_CACHE/$1"
  cp "$CARGO_TARGET_DIR/release/"{orx,orx-host} "$P4_CACHE/$1/"
  (cd "$P4_CACHE" && sha256sum "$1/"{orx,orx-host}) | tee -a "$P4_CACHE/services.sha256"
}
sha256sum -c benchmarks/frame/paced.sha256
ui_build integrated
progress 2
server_build paced
progress 3
git apply --unidiff-zero benchmarks/frame/immediate.patch
sha256sum -c benchmarks/frame/immediate.sha256
server_build immediate
progress 4
git apply --unidiff-zero benchmarks/frame/base.patch
sha256sum -c benchmarks/frame/base.sha256
ui_build base
progress 5
server_build base
(cd "$P4_VARIANTS" && sha256sum {base,integrated}/index.html {base,integrated}/assets/AppRoot-*.js | tee variants.sha256)
(cd "$P4_CACHE" && sha256sum -c services.sha256)
progress 6
printf '%s\n' '::orx:: {"phase":"setup","step":0,"of":17,"unit":"checks"}'
node benchmarks/frame/measure.mjs
