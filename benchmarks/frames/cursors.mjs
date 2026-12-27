import assert from 'node:assert/strict'

export function checkCursor(value,id,collisions){
 if(id===undefined){
  assert.equal(value,undefined)
  return
 }
 const short=id.slice(0,12)
 if(value!==short)assert.equal(value,id)
 else assert(!collisions.has(short),'ambiguous cursor '+short)
}

export function verifyPage(text,list,end,limit,collisions){
 const refs=Array.from(text.matchAll(/^(msg_[a-f0-9]{8}) /gm),m=>m[1])
 const start=Math.max(0,end-limit)
 assert.deepEqual(refs,list.slice(start,end).map(id=>id.slice(0,12)))
 const cursor=text.match(/Older messages: .read (\{[^\n]+\}).\.$/)
 let before
 if(start){
  assert(cursor)
  const args=JSON.parse(cursor[1])
  before=args.before
  checkCursor(before,list[start],collisions)
  assert.deepEqual(args,{before,limit})
 }else assert.equal(cursor,null)
 return {start,rows:refs.length,before}
}
