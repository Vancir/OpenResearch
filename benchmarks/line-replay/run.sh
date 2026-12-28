set -euo pipefail
umask 077
echo '::orx:: {"phase":"prepare","step":0,"of":2,"unit":"checks"}'
if [[ $(uname -s) = Linux ]]; then
  cache=/data/local2/songliu/orx-fix-build
  export RUSTUP_HOME=$cache/rustup CARGO_HOME=$cache/cargo PATH=$cache/cargo/bin:/usr/bin:/bin
  export TMPDIR=/data/local2/songliu/orx-p4-build
fi
dir=$(mktemp -d "${TMPDIR:-/tmp}/lines.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
cd benchmarks/line-replay
cp ../../crates/keep/src/lib.rs "$dir/new.rs"
patch -s -o "$dir/old.rs" "$dir/new.rs" < base.patch
cp replay.rs "$dir"
cd "$dir"
rustc --version
if [[ $(uname -s) = Darwin ]]; then
  shasum -a 256 *.rs
else
  sha256sum *.rs
fi
python3 - <<'PY'
from pathlib import Path
from hashlib import sha256
for name,expected in [('old','42fb6c2a59e4fe2c7425b6ea834eb7965eeeaeb3f2ee31b7bb20a3ab8adba3a9'),('new','28e846fbb622e202790af42f033d4beb7f0b51e2233ddde89732bb2873b483e5')]:
    source=Path(name+'.rs').read_bytes()
    assert sha256(source).hexdigest()==expected
    text=source.decode()
    init=text[text.index('    pub fn lines(self)'):text.index('    pub async fn chunk(')]
    init=init.replace("pub fn lines(",f"pub fn {name}(")
    reader=text[text.index('pub struct KeptLines {'):]
    Path(name+'-lines.rs').write_text('use super::*; impl KeptStdout {\n'+init+'}\n'+reader)
PY
echo '::orx:: {"phase":"prepare","step":1,"of":2,"unit":"checks"}'
rustc --edition 2021 -O replay.rs
echo '::orx:: {"phase":"prepare","step":2,"of":2,"unit":"checks"}'
./replay
