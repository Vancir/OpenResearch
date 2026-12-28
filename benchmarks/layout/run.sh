set -eu
printf '%s\n' '::orx:: {"phase":"setup","step":0,"of":1,"unit":"browsers"}'
export PATH=/opt/homebrew/bin:$PATH
export P4_CACHE=${P4_CACHE:-/private/tmp/orx-p4.Aq8UTIhk/release}
test -d "$P4_CACHE/modules"
test -e e2e/node_modules || ln -s "$P4_CACHE/modules" e2e/node_modules
node benchmarks/layout/measure.mjs
