set -euo pipefail
umask 077
root=benchmarks/reply-pages
cargo=/data/local2/songliu/orx-fix-build/cargo
if [[ "${1:-}" == --smoke ]]; then cargo=${CARGO_HOME:-$HOME/.cargo}; fi
src=("$cargo"/registry/src/*/libsqlite3-sys-0.30.1/sqlite3)
test -f "${src[0]}/sqlite3.c"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
printf '%s\n' '::orx:: {"phase":"compile","step":0,"of":1}'
digest=$(shasum -a 256 "${src[0]}/sqlite3.c" 2>/dev/null || sha256sum "${src[0]}/sqlite3.c")
test "${digest%% *}" = c01235302fe80da901fb70c7622c39147e29d9f29b7f6eb746b23517f320c90d
sed -n '/^CREATE TABLE chat_turns (/,/^END;$/p' crates/store/migrations/0001_store/up.sql > "$temp/schema.sql"
cc -O2 -DSQLITE_ENABLE_STMT_SCANSTATUS -DSQLITE_ENABLE_STAT4 -DSQLITE_ENABLE_DBSTAT_VTAB \
  -DSQLITE_ENABLE_MEMORY_MANAGEMENT -DSQLITE_ENABLE_API_ARMOR -DSQLITE_DEFAULT_FOREIGN_KEYS=1 \
  -c "${src[0]}/sqlite3.c" -o "$temp/db.o"
cc -Wall -Wextra -Werror -O2 -I"${src[0]}" "$root/trace.c" "$temp/db.o" -lm -ldl -pthread -o "$temp/trace"
printf '%s\n' '::orx:: {"step":1}'
cd "$temp"
./trace "$@"
