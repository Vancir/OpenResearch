set -euo pipefail
umask 077
volume=/data/local2/songliu
cache=$volume/orx-fix-build
build=$volume/orx-p4-build
export PATH=$cache/node/bin:/usr/bin:/bin PLAYWRIGHT_BROWSERS_PATH=$cache/browsers
export P4_BLOCKS=8 TOKIO_WORKER_THREADS=4
progress(){
  printf '::orx:: {"phase":"verify","step":%s,"of":4,"unit":"checks"}\n' "$1"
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
printf '%s\n' '::orx:: {"phase":"setup","step":0,"of":22,"unit":"checks"}'
node benchmarks/frame/measure.mjs
