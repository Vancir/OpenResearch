import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {once} from 'node:events'
const [input,output]=process.argv.slice(2)
const {chatId,ids,url,limit,rotation,serial,lead,parallel,gate,leaf,growth}=JSON.parse(readFileSync(input))
const hash=value=>createHash('sha256').update(value).digest('hex')
function connect(){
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
 const end=performance.now(),elapsed=end-start
 assert.equal(response.id,id)
 if(rejected){
  assert(response.result?.isError||response.error)
  assert.match(JSON.stringify(response),/The message is not on this chat.s active branch/)
  return
 }
 assert(!response.error&&!response.result.isError,JSON.stringify(response.error??response.result.content?.[0]?.text?.slice(0,125)))
 return {result:response.result,elapsed,start,end}
}
const page=(before,session=chatId)=>call('tools/call',{name:'read',arguments:{chatId:session,before,...(limit===10?{}:{limit})}})
return {page,call,async close(){
 child.stdin.end()
 assert.deepEqual(await exited,[0,null])
}}
}
const clients=Array.from({length:parallel?2:1},connect)
const results=[]
async function next(session,list,end,record,index=0,seed){
 const before=seed===null?undefined:seed??record.at(-1)?.before
 assert.equal(before,list[end]?.slice(0,12))
 const {result,elapsed,start:sent,end:received}=await clients[index].page(before,session)
 const text=result.content[0].text
 const refs=Array.from(text.matchAll(/^(msg_[a-f0-9]{8}) /gm),m=>m[1])
 const start=Math.max(0,end-limit)
 assert.deepEqual(refs,list.slice(start,end).map(id=>id.slice(0,12)))
 const cursor=text.match(/Older messages: .read (\{[^\n]+\}).\.$/)
 if(start){
  assert(cursor)
  assert.deepEqual(JSON.parse(cursor[1]),{before:refs[0],limit})
 }else assert.equal(cursor,null)
 record.push({elapsed,start:sent,end:received,hash:hash(text),bytes:Buffer.byteLength(text),rows:refs.length,before:cursor?JSON.parse(cursor[1]).before:undefined})
 return start
}
try{
 await Promise.all(clients.map(client=>client.call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'e2e',version:'1'}})))
 if(growth){
  const headers={origin:url,'content-type':'application/json'}
  const route=url+'/api/chat/sessions/'+chatId
  const post=async(path,body)=>{
   const response=await fetch(route+'/'+path,{method:'POST',headers,body:JSON.stringify(body)})
   assert.equal(response.status,200,await response.text())
  }
  const seed=(chat,list,rows,offset=growth.end)=>next(chat,list,offset,rows,0,list[offset].slice(0,12))
  let end=await seed(chatId,ids,results)
  for(const other of growth.others)await seed(other.chatId,other.ids,[])
  const updates=[]
  for(const gap of [0,1,8,9]){
   if(gap>=8){
    const offset=gap===8?growth.end/2:Math.floor(growth.end/4)
    for(const other of growth.others)await seed(other.chatId,other.ids,[],offset)
   }
   const writes=[]
   for(let j=0;j<gap;j++){
    const start=performance.now()
    await post('shell',{command:'echo add-'+gap+'-'+j})
    writes.push(performance.now()-start)
   }
   updates.push(writes)
   end=await next(chatId,ids,end,results)
  }
  const response=await fetch(route+'/messages',{headers})
  assert.equal(response.status,200)
  const {messages,activeLeafId}=await response.json()
  const parents=new Map(messages.map(m=>[m.id,m.parentId]))
  let previous=activeLeafId
  for(let j=0;j<18;j++)previous=parents.get(previous)
  assert.equal(previous,leaf)
  const before=results.at(-1).before
  assert(before)
  await post('branch',{leafId:growth.otherLeaf})
  await clients[0].call('tools/call',{name:'read',arguments:{chatId,before,limit}},true)
  await post('branch',{leafId:activeLeafId})
  await next(chatId,ids,end,results)
  writeFileSync(output,JSON.stringify({pages:results,updates}))
 }else if(gate){
  const route=url+'/api/chat/sessions/'+chatId
  const headers={origin:url,'content-type':'application/json'}
  const grow=async n=>{
   for(let i=0;i<n;i++){
    const response=await fetch(route+'/shell',{method:'POST',headers,body:JSON.stringify({command:'echo snapshot-'+n+'-'+i})})
    assert.equal(response.status,200,await response.text())
   }
  }
  const release=async()=>{
   try{
    for(let i=0;!existsSync(gate+'/reading');i++){
     assert(i<2000,'snapshot not opened')
     await delay(5)
    }
    await grow(1)
    assert.equal(readFileSync(gate+'/reading','utf8'),leaf)
   }finally{writeFileSync(gate+'/committed','done')}
  }
  const [end]=await Promise.all([next(chatId,ids,ids.length,results),release()])
  await grow(7)
  const more=await next(chatId,ids,end,results)
  await grow(9)
  await next(chatId,ids,more,results)
  const response=await fetch(route+'/messages',{headers})
  assert.equal(response.status,200)
  const {messages,activeLeafId}=await response.json()
  assert.equal(messages.length,ids.length+17)
  assert.equal(activeLeafId,messages.at(-1).id)
  for(let i=ids.length;i<messages.length;i++)assert.equal(messages[i].parentId,messages[i-1].id)
  const updated=messages.map(m=>m.id)
  assert.deepEqual(updated.slice(0,ids.length),ids)
  await next(chatId,updated,updated.length,results,0,null)
  writeFileSync(output,JSON.stringify({pages:results,committed:messages[ids.length].id}))
 }else if(rotation){
  const remaining=rotation.map(chat=>chat.ids.length)
  const pages=rotation.map(()=>[])
  const started=performance.now()
  const take=async i=>{
   const chat=rotation[i]
   remaining[i]=await next(chat.chatId,chat.ids,remaining[i],pages[i],parallel?i:0)
  }
  for(let i=0;i<lead;i++)await take(0)
  let pairs=0
  if(parallel){
   assert.equal(rotation.length,2)
   assert.equal(rotation[0].chatId,rotation[1].chatId)
   while(remaining.every(n=>n>0)){
    await Promise.all([take(0),take(1)])
    pairs++
   }
  }
  while(remaining.some(n=>n>0)){
   for(let step=0;step<rotation.length;step++){
    const i=lead?1-step:step
    while(remaining[i]){
     await take(i)
     if(!serial)break
    }
   }
  }
  writeFileSync(output,JSON.stringify({pages,pairs,wall:performance.now()-started}))
 }
}finally{
 await Promise.all(clients.map(client=>client.close()))
}
