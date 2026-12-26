set -eu
out=$1
base="$out/embedded/anchor-default"
test -d "$MENU_SOURCE/e2e/node_modules/@playwright/test"
test -x "$base/orx"
test -f "$base/dist/index.html"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":1,"unit":"variant"}'
commit=$(git -C "$MENU_SOURCE" rev-parse orx/page-history-across-chat-forks)
src=$(mktemp -d "$out/branch-release.XXXXXXXX")
echo "SOURCE $commit $src"
git -C "$MENU_SOURCE" archive --format=tar "$commit" > "$src/tree.tar"
cd "$src"
tar -xf tree.tar
cmp scripts/branch-pairs.mjs "$here/branch-pairs.mjs"
cmp scripts/compare-branch.sh "$here/compare-branch.sh"
cp -R "$base/dist" ui/dist
diff -qr "$base/dist" ui/dist
shasum -a 256 scripts/branch-pairs.mjs scripts/compare-branch.sh crates/turns/src/db/history.rs ui/dist/index.html "$base/orx"
export CARGO_TARGET_DIR="$out/embedded/target"
cargo build --offline --locked --release -j 3 --bin orx
cp "$CARGO_TARGET_DIR/release/orx" "$src/orx"
printf '%s\n' '::orx:: {"step":1}'
ORX_E2E_BINARY="$base/orx" WINDOW_BINARY="$src/orx" node scripts/branch-pairs.mjs
