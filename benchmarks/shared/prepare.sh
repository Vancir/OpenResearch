set -euo pipefail
db=crates/turns/src/db
sha256sum -c benchmarks/shared/next.sha256
git apply --unidiff-zero --reverse benchmarks/shared/current.patch
sha256sum -c benchmarks/shared/current.sha256
cp "$db/transcript.rs" "$db/bench_current.rs"
git apply --unidiff-zero benchmarks/shared/current.patch
sha256sum -c benchmarks/shared/next.sha256
node benchmarks/shared/variants.mjs
cmp "$db/transcript.rs" "$db/bench_next.rs"
node benchmarks/shared/measure.mjs
