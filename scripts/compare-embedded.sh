set -eu
out="$1"
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
cd "$out/embedded"
test -f anchor-default/orx
if ! test -f partition/dist/index.html; then
  echo "Waiting for the existing partition build to finish"
  node --input-type=module - <<'NODE'
import {watch, existsSync} from 'node:fs'
import {setTimeout} from 'node:timers'
const check=()=>{
 if(existsSync('partition/orx') && existsSync('partition/dist/index.html'))process.exit(0)
}
setTimeout(()=>{throw Error('Partition build still unavailable')},300000)
watch('.',check)
watch('ui',check)
check()
NODE
fi
test -f partition/orx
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
