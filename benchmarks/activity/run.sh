set -eu
printf '%s\n' '::orx:: {"phase":"setup","step":0,"of":2,"unit":"services"}'
export PATH=/opt/homebrew/bin:$PATH
export P4_CACHE=${P4_CACHE:-/private/tmp/orx-p4.Aq8UTIhk}
manifest=$PWD/benchmarks/activity/binaries.sha256
(cd "$P4_CACHE" && shasum -a 256 -c "$manifest")
test -d "$P4_CACHE/modules"
test -e e2e/node_modules || ln -s "$P4_CACHE/modules" e2e/node_modules
node benchmarks/activity/measure.mjs
