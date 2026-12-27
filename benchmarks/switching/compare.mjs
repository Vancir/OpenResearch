import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{current:resolve('target/debug/orx-before-switch'),next:resolve('target/debug/orx-before-assets'),paged:resolve('target/debug/orx-before-warm')}:
 Object.fromEntries(['current','next','paged'].map(key=>[key,resolve(key,'orx')]))
const orders=[['current','next','paged'],['paged','next','current'],['next','current','paged'],['paged','current','next'],['current','paged','next'],['next','paged','current']]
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
  const id=row.key+'_'+name+'_'+row.size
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
async function prepare(size,total,distance){
 const path=await create()
 const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
 const upload=await fetch(orx.url+'/api/chat/attachments?name=curve.png',{method:'POST',headers:{origin:orx.url},body:image})
 assert.equal(upload.status,200)
 const {fileName}=await upload.json()
 const shells=total-2

 let n=0
 async function append(count){
  for(let i=0;i<count;i++){
   await orx.api(path+'/shell',{command:"printf '%015000d' "+n})
   n++
   if(n%32===0||n===shells)report({step:n})
  }
 }
 await append(shells-distance)
 agent.script('Initial trial.',[{say:'Confirmed checkpoint.'}])
 await orx.api(path+'/message',{text:'Initial trial.'})
 const {activeLeafId:confirmed,harness,nativeConfiguration}=await idle(path)
 assert(harness.startsWith('acp:')&&nativeConfiguration.sessionId)
 await append(distance)
 await orx.api(path,{harness:'codex'},'PATCH')
 agent.script('Review image.',[{say:'Codex checkpoint.'}])
 await orx.api(path+'/message',{text:'Review image.',attachments:[{fileName,displayName:'curve.png'}]})
 await idle(path)
 const {messages}=await orx.api(path+'/messages')
 assert.equal(messages.length,total+3)
 assert.equal(messages[total-distance-1].id,confirmed)
 const checkpoint=messages[total-distance-1]
 const stored=JSON.stringify(checkpoint.parts).includes('Confirmed checkpoint.')
 console.log('CHECKPOINT',JSON.stringify({size,confirmed,role:checkpoint.role,stored}))
 assert.equal(checkpoint.role,'assistant')
 assert(stored,'missing stored confirmation before benchmark')
 assert.equal(messages[total-distance-2].parentId,messages[total-distance-3].id)
 assert(JSON.stringify(messages.at(-2)).includes('curve.png'))
 assert(JSON.stringify(messages.at(-1)).includes('Codex checkpoint.'))
 console.log('TREE',JSON.stringify({size,confirmed,count:messages.length,bytes:Buffer.byteLength(JSON.stringify(messages))}))
 return {path,harness,native:nativeConfiguration.sessionId,confirmed,anchor:messages.at(-2).id}
}
async function compare(writer,size,total,distance){
 report({phase:'seed'+size,step:0,of:total-2,unit:'messages'})
 const {path,harness,native,confirmed,anchor}=await prepare(size,total,distance)
 report({phase:'return'+size,step:0,of:rounds*orders[0].length,unit:'visits'})
 let step=0,digest
 for(let j=0;j<rounds;j++){
  for(const key of orders[j%orders.length]){
   console.log('BEGIN',JSON.stringify({size,key,j}))
   if(step){
    await orx.api(path,{harness:'codex'},'PATCH')
    agent.script('Review image.',[{say:'Codex checkpoint.'}])
    await orx.api(path+'/fork',{messageId:anchor})
    await idle(path)
   }
   await orx.restart('SIGTERM',{binary:paths[key]})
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
   const hasText=actual.includes('Confirmed checkpoint.')
   const hasRef=actual.includes(confirmed.slice(0,12))
   if(!hasText||!hasRef){
    const contexts=since(orx.log,offset).filter(line=>line.startsWith('CONTEXT '+path.slice(root.length)+' '))
    console.log('MISMATCH',JSON.stringify({size,key,j,confirmed,hasText,hasRef,bytes:Buffer.byteLength(actual),
     through:actual.match(/conversation through (msg_[a-f0-9]{8})/)?.[1]??null,
     digest:hash(actual),contexts}))
   }
   assert(hasText,'missing confirmed reply text')
   assert(hasRef,'missing confirmed reply reference')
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
   let selection,context,switchRows,contextRows
   if(!small){
    const [a]=await trace(offset,'SELECT '+path.slice(root.length)+' ')
    const [b]=await trace(offset,'CONTEXT '+path.slice(root.length)+' ')
    assert.equal(a.resume,native)
    assert.equal(a.at,null)
    assert.equal(b.since,confirmed)
    assert.equal(b.seen,true)
    selection=a.ns/1e6
    context=b.ns/1e6
    switchRows=a.loaded
    contextRows=b.loaded
    assert.equal(a.kind,key==='current'?'messages':'metadata')
    if(key==='paged')assert(switchRows>=1&&switchRows<=total+3+5*step)
    else assert.equal(switchRows,total+3+5*step)
    if(key!=='current'){
     assert(contextRows<=distance+8)
     if(distance===2048)assert.equal(contextRows,1)
    }else assert(switchRows>=total&&contextRows>=total)
   }
   measure(++step,{size,j,key,switchMs,delivery,send:delivery-switchMs,...overlap,selection,context,switchRows,switchKind:key==='current'?'messages':'metadata',contextRows,rss,digest},['switchMs','delivery','send','write','selection','context','rss','switchRows'])
  }
 }
}
try{
 const hashes=Object.values(paths).map(path=>hash(readFileSync(path)))
 assert.equal(new Set(hashes).size,3)
 console.log('BINARIES',...hashes)
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 project=await orx.createProject('switching')
 const writer=await create()
 if(small)await compare(writer,64,82,64)
 else for(const distance of [64,2048])await compare(writer,distance,4096,distance)
 assert.deepEqual(agent.finish(),[])
 console.log('VERIFIED',rounds)
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
