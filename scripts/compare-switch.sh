set -eu
out=$1
base="$out/embedded/exact-p2"
prior="$out/tips-release.IYjMV5dI/served"
frontend="$out/split-front/ui"
test -d "$MENU_SOURCE/e2e/node_modules/@playwright/test"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":3,"unit":"variants"}'
commit=$(git -C "$MENU_SOURCE" rev-parse orx/compare-compact-branch-reads-and-metadata)
parent=de1426954a8bb1adf4045a1ed44d9142014c39fd
src=$(mktemp -d "$out/switch-release.XXXXXXXX")
echo "SOURCE $commit $parent $src"
git -C "$MENU_SOURCE" archive --format=tar "$commit" > "$src/tree.tar"
cd "$src"
tar -xf tree.tar
cmp scripts/switch-real.mjs "$here/switch-real.mjs"
cmp scripts/compare-switch.sh "$here/compare-switch.sh"
node --check scripts/switch-real.mjs
test "$(git -C "$MENU_SOURCE" rev-parse "${commit}:ui")" = "$(cat "$frontend/../ui-tree")"
test "$(shasum -a 256 "$base/orx" | cut -d' ' -f1)" = 98bd56edf2400d27a21842e3ed057e49e7615bbc25d98ebb37dc474d562c5d21
test "$(shasum -a 256 "$prior/orx" | cut -d' ' -f1)" = fa39b1792d6ef5b5137c3e6a63afb4a6f575428fbd82a0b3ed815abbf21a38ef
(cd "$frontend" && shasum -a 256 -c ../assets.sha256 > "$src/assets-check")
(cd "$prior" && shasum -a 256 -c "$out/tips-frontend/assets.sha256" > "$src/prior-check")
grep -q 'modulepreload.*AppRoot' "$frontend/dist/index.html"
export CARGO_TARGET_DIR="$out/embedded/target"
restore_sources() {
 ref=$1
 shift
 git -C "$MENU_SOURCE" archive --format=tar "$ref" "$@" > parts.tar
 tar -xf parts.tar
 touch "$@"
}
build_variant() {
 echo "BUILD $1"
 shasum -a 256 scripts/switch-real.mjs scripts/compare-switch.sh crates/turns/src/db/turns.rs crates/chats/src/forks.rs crates/turns/src/db/history.rs crates/chats/src/commands/mod.rs ui/dist/index.html
 cargo build --offline --locked --release -j 3 --bin orx
 mkdir "$src/$1"
 cp "$CARGO_TARGET_DIR/release/orx" "$src/$1/orx"
 cp -R ui/dist "$src/$1/dist"
 printf '::orx:: {"step":%s}\n' "$2"
}
restore_sources "$parent" crates/turns/src/db/history.rs crates/chats/src/commands/mod.rs
cp -R "$prior/dist" ui/dist
build_variant index 1
restore_sources "$commit" crates/turns/src/db/history.rs crates/chats/src/commands/mod.rs
mv ui/dist previous-dist
cp -R "$frontend/dist" ui/dist
touch ui/dist/index.html
build_variant both 2
restore_sources "$parent" crates/turns/src/db/turns.rs crates/chats/src/forks.rs
build_variant compact 3
ORX_E2E_BINARY="$base/orx" WINDOW_BINARY="$prior/orx" INDEX_BINARY="$src/index/orx" COMPACT_BINARY="$src/compact/orx" BOTH_BINARY="$src/both/orx" node scripts/switch-real.mjs
