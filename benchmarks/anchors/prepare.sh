set -euo pipefail
db=crates/turns/src/db
sha256sum -c benchmarks/anchors/next.sha256
git apply --unidiff-zero --reverse benchmarks/anchors/current.patch
sha256sum -c benchmarks/anchors/current.sha256
cp "$db/transcript.rs" "$db/bench_current.rs"
git apply --unidiff-zero benchmarks/anchors/current.patch
sha256sum -c benchmarks/anchors/next.sha256
git apply --unidiff-zero --reverse benchmarks/anchors/strict.patch
sha256sum -c benchmarks/anchors/strict.sha256
cp "$db/transcript.rs" "$db/bench_strict.rs"
git apply --unidiff-zero benchmarks/anchors/strict.patch
sha256sum -c benchmarks/anchors/next.sha256
node benchmarks/anchors/variants.mjs
cmp "$db/transcript.rs" "$db/bench_next.rs"
node benchmarks/anchors/measure.mjs
