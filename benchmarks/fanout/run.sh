set -euo pipefail
umask 077
cache=/data/local2/songliu/orx-fix-build
build=/data/local2/songliu/orx-p4-build
export PATH=$cache/node/bin:/usr/bin:/bin
export TOKIO_WORKER_THREADS=4 RAYON_NUM_THREADS=4
pin=$PWD/benchmarks/fanout
progress(){
  printf '::orx:: {"phase":"verify","step":%s,"of":3}\n' "$1"
}
progress 0
release=$(cat "$pin/release-dir")
[[ $release =~ ^releases\.[a-zA-Z0-9]{8}$ ]]
ref=$build/$release
(cd "$ref" && sha256sum --strict -c "$pin/control.sha256")
cat "$pin/control.sha256"
export ORX_E2E_BINARY=$ref/immediate/orx
progress 1
cmp e2e/package.json "$cache/src/e2e/package.json"
cmp e2e/pnpm-lock.yaml "$cache/src/e2e/pnpm-lock.yaml"
ln -s "$cache/src/e2e/node_modules" e2e/node_modules
node --version
progress 2
getconf CLK_TCK
uptime
node --check benchmarks/fanout/measure.mjs
progress 3
node benchmarks/fanout/measure.mjs
