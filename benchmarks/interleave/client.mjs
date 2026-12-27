import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {once} from 'node:events'
const [input,output]=process.argv.slice(2)
const {chatId,ids,writer,title,url,limit,side,mode,second}=JSON.parse(readFileSync(input))
const hash=value=>createHash('sha256').update(value).digest('hex')
const child=spawn('orx',['mcp'],{stdio:['pipe','pipe','inherit']})
const exited=once(child,'exit')
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
let id=0
async function call(method,params,rejected=false){
 const msg=JSON.stringify({jsonrpc:'2.0',id:++id,method,params})
 const start=performance.now()
 child.stdin.write(msg+'\n')
 const {value,done}=await lines.next()
 assert(!done)
 const response=JSON.parse(value)
 const elapsed=performance.now()-start
 assert.equal(response.id,id)
 if(rejected){
  assert(response.result?.isError||response.error)
  assert.match(JSON.stringify(response),/The message is not on this chat.s active branch/)
  return
 }
 assert(!response.error&&!response.result.isError,JSON.stringify(response.error??response.result.content?.[0]?.text?.slice(0,125)))
 return {result:response.result,elapsed}
}
const page=(before,session=chatId)=>call('tools/call',{name:'read',arguments:{chatId:session,before,...(limit===10?{}:{limit})}})
const results=[],companion=[],writes=[]
async function next(session,list,end,record){
 const {result,elapsed}=await page(list[end],session)
 const text=result.content[0].text
 const refs=Array.from(text.matchAll(/^(msg_[a-f0-9]{8}) /gm),m=>m[1])
 const start=Math.max(0,end-limit)
 assert.deepEqual(refs,list.slice(start,end))
 const cursor=text.match(/Older messages: .read (\{[^\n]+\}).\.$/)
 if(start){
  assert(cursor)
  assert.deepEqual(JSON.parse(cursor[1]),{before:refs[0],limit})
 }else assert.equal(cursor,null)
 record.push({elapsed,hash:hash(text),bytes:Buffer.byteLength(text),rows:refs.length})
 return start
}
try{
 await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'e2e',version:'1'}})
 let end=ids.length,other=second.ids.length
 const started=performance.now()
 while(end){
  end=await next(chatId,ids,end,results)
  if(!end)break
  if(mode==='alternate'){
   if(other<=limit)other=second.ids.length
   other=await next(second.chatId,second.ids,other,companion)
  }else if(mode==='writes'){
   const t=performance.now()
   const response=await fetch(url+writer,{method:'PATCH',headers:{origin:url,'content-type':'application/json'},body:JSON.stringify({title:title+' '+end})})
   await response.arrayBuffer()
   assert.equal(response.status,200)
   writes.push(performance.now()-t)
  }
 }
 const wall=performance.now()-started
 if(side){
  const again=await page()
  assert.equal(hash(again.result.content[0].text),results[0].hash)
  const change=async leafId=>{
   const response=await fetch(url+'/api/chat/sessions/'+chatId+'/branch',{method:'POST',headers:{origin:url,'content-type':'application/json'},body:JSON.stringify({leafId})})
   assert.equal(response.status,200,await response.text())
  }
  await change(side.leaf)
  await call('tools/call',{name:'read',arguments:{chatId,before:ids.at(-limit),limit}},true)
  const fork=await page()
  assert.deepEqual(Array.from(fork.result.content[0].text.matchAll(/^(msg_[a-f0-9]{8}) /gm),match=>match[1]),side.sideIds)
  await change(side.activeLeafId)
 }
 writeFileSync(output,JSON.stringify({results,writes,companion,wall,switched:!!side}))
}finally{
 child.stdin.end()
 assert.deepEqual(await exited,[0,null])
}
