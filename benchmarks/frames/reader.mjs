import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {checkCursor,verifyPage} from './cursors.mjs'
const [input,output]=process.argv.slice(2)
const {chatId,ids,limit}=JSON.parse(readFileSync(input))
const collisions=new Set(),seen=new Set()
for(const id of ids){
 const ref=id.slice(0,12)
 if(seen.has(ref))collisions.add(ref)
 seen.add(ref)
}
const hash=value=>createHash('sha256').update(value).digest('hex')
function connect(){
const child=spawn('orx',['mcp'],{stdio:['pipe','pipe','inherit']})
const exited=once(child,'exit')
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
let id=0
async function call(method,params){
 const msg=JSON.stringify({jsonrpc:'2.0',id:++id,method,params})
 const start=performance.now()
 child.stdin.write(msg+'\n')
 const {value,done}=await lines.next()
 assert(!done)
 const response=JSON.parse(value)
 const end=performance.now(),elapsed=end-start
 assert.equal(response.id,id)
 assert(!response.error&&!response.result.isError,JSON.stringify(response.error??response.result.content?.[0]?.text?.slice(0,125)))
 return {result:response.result,elapsed,start,end}
}
const page=(before,session=chatId)=>call('tools/call',{name:'read',arguments:{chatId:session,before,...(limit===10?{}:{limit})}})
return {page,call,async close(){
 child.stdin.end()
 assert.deepEqual(await exited,[0,null])
}}
}
const client=connect()
const results=[]
async function next(session,list,end,record){
 const before=end===ids.length?undefined:record.at(-1)?.before
 checkCursor(before,list[end],collisions)
 const {result,elapsed,start:sent,end:received}=await client.page(before,session)
 const text=result.content[0].text
 const {start,rows,before:cursor}=verifyPage(text,list,end,limit,collisions)
 record.push({elapsed,start:sent,end:received,hash:hash(text),bytes:Buffer.byteLength(text),rows,before:cursor})
 return start
}
try{
 await client.call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'e2e',version:'1'}})
 writeFileSync(output+'.ready','')
 for(let i=0;!existsSync(output+'.go');i++){
  assert(i<15000,'read start timeout')
  await delay(2)
 }
 const begin=Number(process.hrtime.bigint())
 let end=ids.length
 while(!existsSync(output+'.stop')){
  assert(Number(process.hrtime.bigint())-begin<25e9)
  if(!end)end=ids.length
  end=await next(chatId,ids,end,results)
  if(results.length===1)writeFileSync(output+'.active','')
 }
 const stop=Number(process.hrtime.bigint())
 const pages=results.length
 await next(chatId,ids,end||ids.length,results)
 const verified=Number(process.hrtime.bigint())
 writeFileSync(output,JSON.stringify({begin,stop,pages,verified,results}))
}finally{await client.close()}
