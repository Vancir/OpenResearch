import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{current:resolve('target/debug/orx-before-native-page'),next:resolve('target/debug/orx')}:
 Object.fromEntries(['current','next'].map(key=>[key,resolve(key,'orx')]))
const orders=small?[['current','next']]:[['current','fixed','next'],['next','fixed','current'],['fixed','next','current'],['current','next','fixed'],['next','current','fixed'],['fixed','current','next']]
const variants=orders[0].length
async function restart(key){
 orx.env.ORX_FIXED_PAGE=key==='fixed'?'1':'0'
 await orx.restart('SIGTERM',{binary:paths[key==='fixed'?'next':key]})
}
process.env.ORX_E2E_BINARY=paths.next
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const rounds=small?1:12
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
const metrics={}
function measure(step,row,names){
 console.log('RETURN',JSON.stringify(row))
 const m={}
 for(const name of names){
  if(row[name]===undefined)continue
  assert(Number.isFinite(row[name])&&row[name]>=0)
  const id=[row.key,row.size,name].join('_')
  const data=metrics[id]??=[]
  data.push(row[name])
  m[id]=median(data)
 }
 report({step,m})
}
function since(file,offset){
 const fd=openSync(file,'r')
 try{
  const buf=Buffer.alloc(statSync(file).size-offset)
  assert.equal(readSync(fd,buf,0,buf.length,offset),buf.length)
  return buf.toString('utf8').split('\n')
 }finally{closeSync(fd)}
}
async function trace(offset,prefix,minimum=1){
 for(let n=0;n<60;n++){
  const lines=since(orx.log,offset).filter(line=>line.startsWith(prefix))
  if(lines.length>=minimum)return lines.map(line=>JSON.parse(line.slice(prefix.length)))
  await delay(15)
 }
 throw Error('missing '+prefix)
}
const agent=await startAgentScripts(),outside=await startOutside()
let orx
const root='/api/chat/sessions/'
async function idle(path){
 for(let n=0;n<1500;n++){
  const {session}=await orx.api(path)
  if(!session.busy)return session
  await delay(20)
 }
 throw Error('unfinished '+path)
}
let project
const create=async()=>root+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
async function prepare(size,total,distance,after,replica){
 const path=await create()
 const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
 const upload=await fetch(orx.url+'/api/chat/attachments?name=curve.png',{method:'POST',headers:{origin:orx.url},body:image})
 assert.equal(upload.status,200)
 const {fileName}=await upload.json()
 const shells=total-2
 const width=size==='thin'?8:15000

 let n=0
 async function append(count){
  for(let i=0;i<count;i++){
   await orx.api(path+'/shell',{command:"printf '%0"+width+"d' "+n})
   n++
   if(n%32===0||n===shells)report({step:replica*shells+n})
  }
 }
 await append(shells-distance)
 const head=distance?null:(await orx.api(path+'/messages')).messages[0].id
 const offset=statSync(orx.agentLog,{throwIfNoEntry:false})?.size??0
 agent.script('Initial trial.',[{say:'Confirmed checkpoint.'}])
 if(distance)await orx.api(path+'/message',{text:'Initial trial.'})
 else await orx.api(path+'/fork',{messageId:head,text:'Initial trial.'})
 const {activeLeafId:confirmed,harness,nativeConfiguration}=await idle(path)
 assert(harness.startsWith('acp:')&&nativeConfiguration.sessionId)
 const protocol=since(orx.agentLog,offset).filter(s=>s.includes('session/prompt')||s.includes('session/update'))
  .map(s=>JSON.parse(s.slice(s.indexOf('{')))).filter(m=>m.params.sessionId===nativeConfiguration.sessionId)
 const prompts=protocol.filter(m=>m.method==='session/prompt').map(m=>m.params.prompt.map(p=>p.text??'').join('\n'))
 const response=protocol.filter(m=>m.params.update?.sessionUpdate==='agent_message_chunk').map(m=>m.params.update.content?.text??'').join('')
 const input=prompts[0]??''
 const commands=input.match(/<command cwd=/g)?.length??0
 console.log('INPUT',JSON.stringify({size,replica,confirmed,prompts:prompts.length,commands,bytes:Buffer.byteLength(input),gotText:input.includes('Initial trial.'),gotReply:response==='Confirmed checkpoint.'}))
 let digest
 async function verify(stage,expected){
  const {messages}=await orx.api(path+'/messages')
  const checkpoint=messages[total-distance-1]
  const body=JSON.stringify(checkpoint?.parts??[])
  const stored=body.includes('Confirmed checkpoint.')
  console.log('CHECK',JSON.stringify({size,replica,stage,count:messages.length,confirmed,stored,digest:hash(body),types:checkpoint?.parts.map(p=>p.type)}))
  assert.equal(messages.length,expected)
  assert.equal(checkpoint.id,confirmed)
  assert.equal(checkpoint.role,'assistant')
  assert(stored,'missing checkpoint at '+stage)
  digest??=hash(body)
  assert.equal(hash(body),digest)
  return messages
 }
 await verify('first',total-distance)
 assert.equal(prompts.length,1)
 assert(input.includes('Initial trial.'))
 assert.equal(response,'Confirmed checkpoint.')
 if(distance)assert.equal(commands,shells-distance)
 await append(distance-after)
 if(distance>after)await verify('appended',total-after)
 await orx.api(path,{harness:'codex'},'PATCH')
 await verify('switched',total-after+1)
 await append(after)
 if(after)await verify('appended',total+1)
 agent.script('Review image.',[{say:'Codex checkpoint.'}])
 await orx.api(path+'/message',{text:'Review image.',attachments:[{fileName,displayName:'curve.png'}]})
 await idle(path)
 const messages=await verify('replied',total+3)
 const outbound=messages[total-after]
 assert(JSON.stringify(outbound.parts).includes('provider_switch'))
 for(let i=total-distance;i<messages.length;i++)assert.equal(messages[i].parentId,messages[i-1].id)
 assert.equal(messages[total-distance-2].parentId??null,distance?messages[total-distance-3].id:null)
 assert(JSON.stringify(messages.at(-2)).includes('curve.png'))
 assert(JSON.stringify(messages.at(-1)).includes('Codex checkpoint.'))
 console.log('TREE',JSON.stringify({size,confirmed,distance,after,outbound:outbound.id,count:messages.length,bytes:Buffer.byteLength(JSON.stringify(messages))}))
 return {path,harness,native:nativeConfiguration.sessionId,confirmed,anchor:messages.at(-2).id}
}
async function compare(writer,size,total,distance,after=0){
 assert(after>=0&&after<=distance&&distance<=total-2)
 const copies=size==='short'?rounds:1
 report({phase:'tree'+size,step:0,of:copies*(total-2),unit:'messages'})
 const chats=[]
 for(let n=0;n<copies;n++)chats.push(await prepare(size,total,distance,after,n))
 report({phase:'return'+size,step:0,of:rounds*variants,unit:'visits'})
 let step=0,digest
 for(let j=0;j<rounds;j++){
  const {path,harness,native,confirmed,anchor}=chats[j%copies]
  if(copies>1)digest=undefined
  for(const key of orders[j%orders.length]){
   console.log('BEGIN',JSON.stringify({size,key,j,distance,after}))
   if(copies>1?step%variants:step){
    await orx.api(path,{harness:'codex'},'PATCH')
    agent.script('Review image.',[{say:'Codex checkpoint.'}])
    await orx.api(path+'/fork',{messageId:anchor})
    await idle(path)
   }
   await restart(key)
   const state=await idle(path)
   assert.equal(state.harness,'codex')
   const reply=state.activeLeafId
   const text='Return to ACP.',token=[size,key,j].join('-')
   agent.script(text,[{hold:token},{say:'Acknowledged.'}])
   const offset=statSync(orx.log).size,agentOffset=statSync(orx.agentLog).size
   const start=performance.now()
   const change=orx.api(path,{harness},'PATCH').then(()=>performance.now()-start)
   const write=(async()=>{
    await delay(5)
    const t=performance.now()
    await orx.api(writer,{title:token},'PATCH')
    return {writeAt:t-start,write:performance.now()-t}
   })()
   const switchMs=await change
   const send=orx.api(path+'/message',{text})
   const reached=agent.reached(token).then(()=>performance.now()-start)
   const [,delivery,overlap]=await Promise.race([Promise.all([send,reached,write]),delay(45000,null,{ref:false}).then(()=>{throw Error('delivery timeout '+token)})])
   const rss=small?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
   agent.release(token)
   const session=await idle(path)
   assert.equal(session.harness,harness)
   assert.equal(session.nativeModels[0].id,'e2e')
   const sent=since(orx.agentLog,agentOffset).filter(s=>s.includes('session/prompt')&&s.includes(text))
    .map(s=>JSON.parse(s.slice(s.indexOf('{')))).filter(r=>r.method==='session/prompt'&&r.params.sessionId===native)
   assert.equal(sent.length,1)
   const prompt=sent[0].params.prompt.map(p=>p.text??'').join('\n')
   const snapshots=prompt.match(/<orx-handoff>[\s\S]*?<\/orx-handoff>/g)??[]
   assert.equal(snapshots.length,1)
   let actual=snapshots[0]
   const {messages,activeLeafId}=await orx.api(path+'/history')
   const byId=new Map(messages.map(m=>[m.id,m]))
   const user=byId.get(byId.get(activeLeafId).parentId),marker=byId.get(user.parentId)
   assert.equal(marker.parentId,reply)
   assert.equal(byId.get(reply).parentId,anchor)
   assert.equal(user.role,'user')
   assert.equal(marker.role,'assistant')
   assert(JSON.stringify(marker.parts).includes('provider_switch'))
   assert(actual.includes('Confirmed checkpoint.'),'missing confirmed reply text')
   assert(actual.includes(confirmed.slice(0,12)),'missing confirmed reply reference')
   assert(!actual.includes('Initial trial.')&&!actual.includes('Acknowledged.'))
   if(distance<2048){
    assert(actual.includes('curve.png')&&actual.includes('Review image.'))
    assert(actual.includes('Codex checkpoint.')&&actual.includes(reply.slice(0,12)))
    assert.equal(actual.match(/Agent switched:/g)?.length,2)
   }else{
    assert(actual.includes('keep paging backward'))
    const cursor=actual.match(/"before":"(msg_[a-f0-9]{8})"/)?.[1]
    assert([marker.id,activeLeafId].some(id=>id.slice(0,12)===cursor))
   }
   for(const [label,id] of Object.entries({reply,marker:marker.id,user:user.id,assistant:activeLeafId}))actual=actual.replaceAll(id.slice(0,12),'['+label+']')
   digest??=hash(actual)
   assert.equal(hash(actual),digest)
   let counters={}
   if(!small){
    const [a]=await trace(offset,'SELECT '+path.slice(root.length)+' ')
    assert.equal(a.resume,native)
    assert.equal(a.at,null)
    assert(a.sql>0&&a.rows>=1&&a.fetched>=a.rows)
    assert.equal(a.rows,after+3)
    const records=since(orx.log,offset).filter(x=>x.startsWith('SCAN ')).map(x=>JSON.parse(x.slice(x.indexOf('{'))))
    const record=records.find(r=>r.delivery&&r.since===confirmed)
    assert(record&&record.switched&&record.rows<=record.fetched)
    counters={selection:a.ns/1e6,visited:a.rows,fetched:a.fetched,sql:a.sql,scan:record.ns/1e6,scanRows:record.rows,scanFetched:record.fetched,bodies:record.bodies,scanSql:record.sql}
   }
   measure(++step,{size,j,key,distance,after,switchMs,delivery,send:delivery-switchMs,...overlap,...counters,rss,digest},['switchMs','delivery','fetched'])
  }
 }
}
try{
 const hashes=Object.values(paths).map(path=>hash(readFileSync(path)))
 assert.notEqual(...hashes)
 console.log('BINARIES',...hashes)
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 project=await orx.createProject('switching')
 const writer=await create()
 await compare(writer,'short',16,0)
 const thin=small?82:4096
 report({phase:'treethin',step:0,of:thin-2,unit:'messages'})
 await prepare('thin',thin,64,0,0)
 if(!small)await compare(writer,0,4096,0)
 for(const distance of small?[2,64]:[64,2048]){
  const total=small?distance+18:4096
  await compare(writer,distance,total,distance)
  await compare(writer,'after'+distance,total,distance,distance)
 }
 assert.deepEqual(agent.finish(),[])
 console.log('VERIFIED',rounds)
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
