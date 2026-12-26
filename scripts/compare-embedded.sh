set -eu
out="$1"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
cd "$out/embedded"
test -f partition/orx
test -f anchor-default/orx
lazy="$out/locale-only/ui/dist"
grep -q 'modulepreload.*AppRoot' "$lazy/index.html"
if ! test -f locale-only/orx; then
  if ! test -d ui/dist; then cp -R "$lazy" ui/dist; fi
  diff -qr "$lazy" ui/dist
  touch ui/dist/index.html
  cargo build --offline --locked --release -j 3 --bin orx
  mkdir -p locale-only
  mv ui/dist locale-only/dist
  cp target/release/orx locale-only/orx
fi
diff -qr "$lazy" locale-only/dist
shasum -a 256 anchor-default/orx partition/orx locale-only/orx
node "$here/startup-http.mjs" 6 130 "$PWD/anchor-default" "$PWD/partition" "$PWD/locale-only"
