set -eu
umask 077
cache=/data/local2/songliu/orx-fix-build
if [ -x "$cache/cargo/bin/cargo" ]; then
    export PATH="$cache/cargo/bin:/usr/bin:/bin" RUSTUP_HOME="$cache/rustup" CARGO_HOME="$cache/cargo"
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export CARGO_TARGET_DIR="$work/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true
echo '::orx:: {"phase":"build","step":0,"of":1,"unit":"builds"}'
python3 benchmarks/reap/prepare.py "$work"
cargo build --offline --release --manifest-path "$work/Cargo.toml"
echo '::orx:: {"step":1}'
"$work/target/release/reap-probe" "$@"
