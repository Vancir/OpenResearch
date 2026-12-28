set -eu
printf '%s\n' '::orx:: {"phase":"setup","step":0,"of":1,"unit":"environments"}'
export PATH=/opt/homebrew/bin:$PATH
export P4_CACHE=${P4_CACHE:-/private/tmp/orx-p4.Aq8UTIhk/release}
export P4_VARIANTS=${P4_VARIANTS:-/private/tmp/orx-p4.Aq8UTIhk/variants}
test -d "$P4_CACHE/modules"
test -e e2e/node_modules || ln -s "$P4_CACHE/modules" e2e/node_modules
printf '%s  %s\n' 'c94963c0ba95c2aee1533b3870fc3fc818f1524f4075d116307346f0954a3450' "$P4_CACHE/candidate/orx" | shasum -a 256 -c -
manifest=$PWD/benchmarks/frame/variants.sha256
(cd "$P4_VARIANTS" && shasum -a 256 -c "$manifest")
node benchmarks/frame/measure.mjs
