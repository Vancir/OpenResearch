set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH
export WORKLOG_CACHE=${WORKLOG_CACHE:-/private/tmp/orx-p4.Aq8UTIhk/worklog}
modules=${P4_MODULES:-/private/tmp/orx-p4.Aq8UTIhk/modules}
pins="$PWD/benchmarks/worklog/pins.sha256"
echo '::orx:: {"phase":"setup","step":0,"of":6,"unit":"checks"}'
test "$(uname -s)" = Darwin
test -d "$modules"
test -e e2e/node_modules || ln -s "$modules" e2e/node_modules
(cd "$WORKLOG_CACHE" && shasum -a 256 -c "$pins" && shasum -a 256 -c --quiet assets.sha256)
node --version
echo '::orx:: {"phase":"setup","step":1,"of":6,"unit":"checks"}'
node benchmarks/worklog/measure.mjs
