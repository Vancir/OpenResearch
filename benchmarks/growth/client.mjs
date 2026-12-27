import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {once} from 'node:events'
const [input,output]=process.argv.slice(2)
const {chatId,ids,writer,title,url,limit,side,mode,second,rotation,serial,gate,leaf}=JSON.parse(readFileSync(input))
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
const results=[],companion=[],writes=[]
async function next(session,list,end,record){
 const {result,elapsed,start:sent,end:received}=await page(list[end],session)
 const text=result.content[0].text
 const refs=Array.from(text.matchAll(/^(msg_[a-f0-9]{8}) /gm),m=>m[1])
 const start=Math.max(0,end-limit)
 assert.deepEqual(refs,list.slice(start,end))
 const cursor=text.match(/Older messages: .read (\{[^\n]+\}).\.$/)
 if(start){
  assert(cursor)
  assert.deepEqual(JSON.parse(cursor[1]),{before:refs[0],limit})
 }else assert.equal(cursor,null)
 record.push({elapsed,start:sent,end:received,hash:hash(text),bytes:Buffer.byteLength(text),rows:refs.length})
 return start
}
try{
 await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'e2e',version:'1'}})
 if(gate){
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
  const updated=messages.map(m=>m.id.slice(0,12))
  assert.deepEqual(updated.slice(0,ids.length),ids)
  await next(chatId,updated,updated.length,results)
  writeFileSync(output,JSON.stringify({pages:results,committed:messages[ids.length].id}))
 }else if(rotation){
  const remaining=rotation.map(chat=>chat.ids.length)
  const pages=rotation.map(()=>[])
  while(remaining.some(n=>n>0)){
   for(const [i,chat] of rotation.entries()){
    while(remaining[i]){
     remaining[i]=await next(chat.chatId,chat.ids,remaining[i],pages[i])
     if(!serial)break
    }
   }
  }
  writeFileSync(output,JSON.stringify(pages))
 }else{
 let end=ids.length-Number(mode==='growth'),other=second.ids.length
 const spans=[]
 const intervals=Math.min(24,Math.ceil(end/limit)-1)
 const schedule=new Set(Array.from({length:intervals},(_,i)=>1+Math.floor(i*(Math.ceil(end/limit)-1)/intervals)))
 async function append(index){
  const start=performance.now()
  const response=await fetch(url+writer+'/shell',{method:'POST',headers:{origin:url,'content-type':'application/json'},body:JSON.stringify({command:'echo progress-'+index})})
  assert.equal(response.status,200,await response.text())
  const finish=performance.now()
  writes.push(finish-start)
  spans.push([start,finish])
 }
 const started=performance.now()
 while(end){
  if(mode==='append'&&schedule.has(results.length)){
   const batch=async()=>{
    do{end=await next(chatId,ids,end,results)}while(end&&!schedule.has(results.length))
   }
   await Promise.all([append(results.length),batch()])
  }else{
   if(mode==='growth'&&schedule.has(results.length))await append(results.length)
   end=await next(chatId,ids,end,results)
  }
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
   const body=await response.text()
   assert.equal(response.status,200,body)
   assert.equal(JSON.parse(body).activeLeafId,leafId)
   for(let n=0;;n++){
    const state=await fetch(url+'/api/chat/sessions/'+chatId,{headers:{origin:url}})
    assert.equal(state.status,200)
    const {session}=await state.json()
    assert.equal(session.activeLeafId,leafId)
    if(!session.busy)break
    assert(n<300,'branch still busy '+leafId)
    await delay(50)
   }
  }
  await change(side.leaf)
  await change(side.activeLeafId)
  const older=await page(ids.at(-limit))
  assert.equal(hash(older.result.content[0].text),results[1].hash)
  assert.equal(hash((await page()).result.content[0].text),results[0].hash)
  await change(side.leaf)
  await call('tools/call',{name:'read',arguments:{chatId,before:ids.at(-limit),limit}},true)
  const fork=await page()
  assert.deepEqual(Array.from(fork.result.content[0].text.matchAll(/^(msg_[a-f0-9]{8}) /gm),match=>match[1]),side.sideIds)
  await change(side.activeLeafId)
  assert.equal(hash((await page()).result.content[0].text),results[0].hash)
  const target=side.probe.split('/').at(-1)
  const history=async()=>{
   const response=await fetch(url+side.probe+'/messages',{headers:{origin:url}})
   assert.equal(response.status,200)
   return (await response.json()).messages.map(m=>m.id.slice(0,12))
  }
  const initial=await history()
  const snapshot=[]
  const end=await next(target,initial,initial.length,snapshot)
  assert(end>0)
  const response=await fetch(url+side.probe+'/shell',{method:'POST',headers:{origin:url,'content-type':'application/json'},body:JSON.stringify({command:'echo new-page-marker'})})
  assert.equal(response.status,200,await response.text())
  const updated=await history()
  assert.deepEqual(updated.slice(0,-1),initial)
  await next(target,initial,end,snapshot)
  await next(target,updated,updated.length,snapshot)
 }
 writeFileSync(output,JSON.stringify({results,writes,companion,wall,spans,switched:!!side}))
 }
}finally{
 child.stdin.end()
 assert.deepEqual(await exited,[0,null])
}
