set -euo pipefail
umask 077
volume=/data/local2/songliu
cache=$volume/orx-fix-build
build=$volume/orx-p4-build
export PATH=$cache/node/bin:/usr/bin:/bin PLAYWRIGHT_BROWSERS_PATH=$cache/browsers
export P4_BLOCKS=6 GOMAXPROCS=4 TOKIO_WORKER_THREADS=4
progress(){
  printf '::orx:: {"phase":"verify","step":%s,"of":6,"unit":"checks"}\n' "$1"
}
progress 0
pin=$PWD/benchmarks/frame
release=$(cat "$pin/release-dir")
[[ $release =~ ^releases\.[a-zA-Z0-9]{8}$ ]]
export P4_CACHE=$build/$release
export P4_VARIANTS=$P4_CACHE/ui
work=$(mktemp -d "$build/check.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR=$work SQLITE_TMPDIR=$work
echo "RELEASES $P4_CACHE"
cmp "$pin/services.sha256" "$P4_CACHE/services.sha256"
(cd "$P4_CACHE" && sha256sum --strict -c "$pin/services.sha256")
cat "$pin/services.sha256"
progress 1
cmp "$pin/variants.sha256" "$P4_VARIANTS/variants.sha256"
(cd "$P4_VARIANTS" && sha256sum --strict -c "$pin/variants.sha256")
(cd "$P4_VARIANTS" && LC_ALL=C find base integrated -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum) | tee "$work/assets.sha256"
cmp "$pin/assets.sha256" "$work/assets.sha256"
cat "$pin/variants.sha256"
progress 2
cmp e2e/pnpm-lock.yaml "$cache/src/e2e/pnpm-lock.yaml"
cmp e2e/package.json "$cache/src/e2e/package.json"
ln -s "$cache/src/e2e/node_modules" e2e/node_modules
node --version
node --input-type=module -e "import {writeCounters} from './benchmarks/frame/output.mjs'; console.log('IO',writeCounters(process.pid))"
progress 3
node --input-type=module -e "import {createRequire} from 'node:module'; const pw=createRequire(process.cwd()+'/e2e/package.json')('@playwright/test'); const b=await pw.chromium.launch(); console.log(b.version()); await b.close()"
progress 4
sha256sum -c "$pin/candidate.sha256"
cp -a ui "$work/ui"
pushd "$work" > /dev/null
cmp ui/package.json "$cache/src/ui/package.json"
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
progress 5
export P4_VARIANTS=$work/bundles
mkdir "$P4_VARIANTS"
ln -s "$P4_CACHE/ui/integrated" "$P4_VARIANTS/integrated"
ui_build(){
  (cd ui && nice -n 10 node node_modules/vite/bin/vite.js build > "$work/$1.log" 2>&1) || { tail -40 "$work/$1.log"; exit 1; }
  tail -1 "$work/$1.log"
  cp -a ui/dist "$P4_VARIANTS/$1"
}
ui_build reuse
popd > /dev/null
(cd "$P4_VARIANTS" && sha256sum {integrated,reuse}/index.html {integrated,reuse}/assets/AppRoot-*.js | tee variants.sha256)
(cd "$P4_VARIANTS" && LC_ALL=C find reuse -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum)
progress 6
printf '%s\n' '::orx:: {"phase":"setup","step":0,"of":7,"unit":"checks"}'
node benchmarks/frame/measure.mjs
