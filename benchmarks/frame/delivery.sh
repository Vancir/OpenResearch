set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH
export P4_CACHE=${P4_CACHE:-/private/tmp/orx-p4.Aq8UTIhk/tcp-pair}
export P4_VARIANTS="$P4_CACHE/ui"
modules=${P4_MODULES:-/private/tmp/orx-p4.Aq8UTIhk/modules}
pin=$PWD/benchmarks/frame
echo '::orx:: {"phase":"verify","step":0,"of":3,"unit":"checks"}'
test "$(uname -s)" = Darwin
test -d "$modules"
test -e e2e/node_modules || ln -s "$modules" e2e/node_modules
node --version
echo '::orx:: {"phase":"verify","step":1,"of":3,"unit":"checks"}'
(cd "$P4_CACHE" && shasum -a 256 -c "$pin/services.sha256")
cat "$pin/services.sha256"
echo '::orx:: {"phase":"verify","step":2,"of":3,"unit":"checks"}'
(cd "$P4_VARIANTS" && shasum -a 256 -c "$pin/manifest.sha256" && shasum -a 256 -c --quiet variants.sha256)
echo '::orx:: {"phase":"verify","step":3,"of":3,"unit":"checks"}'
echo '::orx:: {"phase":"setup","step":0,"of":17,"unit":"checks"}'
node benchmarks/frame/measure.mjs
