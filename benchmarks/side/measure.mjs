import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'

const file = 'crates/chats/src/forks.rs'
let source = readFileSync(file, 'utf8')
function after(statement, line) {
  assert.equal(source.split(statement).length, 2)
  source = source.replace(statement, statement + '\n        ' + line)
}
after('let transaction = store.begin_immediate()?;', 'let measured = std::time::Instant::now();')
after('transaction.commit()?;', 'eprintln!("SIDE_TX {} {} {}", session.id, measured.elapsed().as_nanos(), session.side_parent_leaf_id.as_deref().unwrap_or("-"));')
writeFileSync(file, source)
