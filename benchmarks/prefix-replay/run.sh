set -euo pipefail
umask 077
export PATH=/data/local2/songliu/orx-fix-build/node/bin:/usr/bin:/bin
export TMPDIR=/tmp
node --version
sha256sum -c benchmarks/prefix-replay/source.sha256
nice -n 15 node --v8-pool-size=1 benchmarks/prefix-replay/measure.mjs
