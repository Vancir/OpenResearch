set -eu
out=$1
base="$out/embedded/exact-p2"
test -d "$MENU_SOURCE/e2e/node_modules/@playwright/test"
test -x "$base/orx"
test -f "$base/dist/index.html"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":1,"unit":"variant"}'
commit=$(git -C "$MENU_SOURCE" rev-parse orx/compare-integrated-builds-on-both-branch-tips)
src=$(mktemp -d "$out/tips-release.XXXXXXXX")
echo "SOURCE $commit $src"
git -C "$MENU_SOURCE" archive --format=tar "$commit" > "$src/tree.tar"
cd "$src"
tar -xf tree.tar
cmp scripts/tips.mjs "$here/tips.mjs"
cmp scripts/compare-tips.sh "$here/compare-tips.sh"
frontend="$out/tips-frontend/ui"
test "$(git -C "$MENU_SOURCE" rev-parse "$commit:ui")" = "$(cat "$frontend/../ui-tree")"
test "$(shasum -a 256 "$base/orx" | cut -d' ' -f1)" = 98bd56edf2400d27a21842e3ed057e49e7615bbc25d98ebb37dc474d562c5d21
(cd "$frontend" && shasum -a 256 -c ../assets.sha256 > "$src/assets-check")
cp -R "$frontend/dist" ui/dist
grep -q 'modulepreload.*AppRoot' ui/dist/index.html
mkdir -p served
cp -R ui/dist served/dist
shasum -a 256 scripts/tips.mjs scripts/compare-tips.sh crates/turns/src/db/history.rs ui/dist/index.html "$base/orx"
export CARGO_TARGET_DIR="$out/embedded/target"
cargo build --offline --locked --release -j 3 --bin orx
cp "$CARGO_TARGET_DIR/release/orx" "$src/served/orx"
printf '%s\n' '::orx:: {"step":1}'
ORX_E2E_BINARY="$base/orx" WINDOW_BINARY="$src/served/orx" node scripts/tips.mjs
