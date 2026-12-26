set -eu
out="$1"
test -d "$MENU_SOURCE/e2e/node_modules/@playwright/test"
test -f "$MENU_SOURCE/e2e/src/fake-codex.ts"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
cd "$out/embedded"
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":2,"unit":"variants"}'
shasum -a 256 "$here/integrated.mjs" "$here/compare-integrated.sh"
diff -qr "$out/exact-p2/ui/dist" "$out/p2-dist"
i=0
for v in exact-p2 combined; do
  src="$out/$v/ui/dist"
  if test "$v" = combined; then grep -q 'modulepreload.*AppRoot' "$src/index.html"; fi
  if ! test -f "$v/orx"; then
    if ! test -d ui/dist; then cp -R "$src" ui/dist; fi
    diff -qr "$src" ui/dist
    touch ui/dist/index.html
    cargo build --offline --locked --release -j 3 --bin orx
    mkdir -p "$v"
    test ! -e "$v/dist"
    mv ui/dist "$v/dist"
    cp target/release/orx "$v/orx"
  fi
  diff -qr "$src" "$v/dist"
  i=$((i+1))
  printf '::orx:: {"step":%s}\n' "$i"
done
shasum -a 256 exact-p2/orx combined/orx "$here/integrated.mjs"
node "$here/integrated.mjs" "$PWD/exact-p2" "$PWD/combined" 10
