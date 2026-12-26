set -eu
out="$1"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
cd "$out/embedded"
printf '%s\n' '::orx:: {"phase":"build","step":0,"of":2,"unit":"variants"}'
shasum -a 256 "$here/chat-startup.mjs" "$here/compare-panels.sh"
test -x locale-only/orx
diff -qr "$out/locale-only/ui/dist" locale-only/dist
i=0
for v in lead panel; do
  src="$out/$v/ui/dist"
  grep -q 'modulepreload.*AppRoot' "$src/index.html"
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
shasum -a 256 locale-only/orx lead/orx panel/orx "$here/chat-startup.mjs"
node "$here/chat-startup.mjs" 6 130 "$PWD/locale-only" "$PWD/lead" "$PWD/panel"
