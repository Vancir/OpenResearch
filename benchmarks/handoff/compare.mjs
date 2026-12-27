import {resolve} from 'node:path'
import {readFileSync, rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{base:resolve('target/debug/orx-before-handoff'),next:resolve('target/debug/orx')}:{base:resolve('base/orx'),next:resolve('next/orx')}
process.env.ORX_E2E_BINARY=paths.base
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(), outside=await startOutside()
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const rounds=small?1:12
const counts=small?[6,130]:[1500,4096]
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
function verifyContext(raw,delivered,truth){
 const marker='\n… [read this message by ref for the rest] …\n'
 const byId=new Map(truth.messages.map(m=>[m.id,m]))
 const users=[]
 const seen=new Set()
 for(let id=truth.activeLeafId;id;){
  assert(!seen.has(id))
  seen.add(id)
  const message=byId.get(id)
  assert(message)
  if(message.role==='user')users.push(id.slice(0,12))
  id=message.parentId
 }
 assert.equal(seen.size,truth.messages.length-2)
 if(truth.messages.length===1500){
  const label='User request refs (read each for the original words):\n'
  const refs=users.reverse().join(' ')
  assert(raw.endsWith(label+refs+'\n</orx-side-chat-context>'))
  assert(delivered.includes(label))
  const pieces=delivered.split(marker)
  assert.equal(pieces.length,2)
  const [head,tail]=pieces
  assert(head.includes(refs.slice(0,256)) && raw.startsWith(head))
  assert(tail.includes(refs.slice(-256)) && raw.endsWith(tail))
  assert(Buffer.byteLength(delivered)<=8000)
 }else{
  assert.equal(truth.messages.length,4096)
  assert(raw.includes('keep paging backward') && raw.includes(truth.activeLeafId.slice(0,12)))
  assert.equal(raw,delivered)
 }
 return {rawHash:hash(raw),rawBytes:Buffer.byteLength(raw),sentBytes:Buffer.byteLength(delivered)}
}
async function stages(id,truth,delivered) {
 if(small)return {}
 for(let n=0;n<50;n++){
  const log=readFileSync(orx.log,'utf8').split('\n')
  const lines=log.filter(line=>line.startsWith('HANDOFF '+id+' '))
  if(lines.length){
   const [, , actual,meta,body,total]=lines[0].split(' ')
   assert.equal(actual,truth.activeLeafId)
   const prefix='RAW_INDEX '+id+' '
   const raw=log.find(line=>line.startsWith(prefix))
   assert(raw)
   const proof=verifyContext(JSON.parse(raw.slice(prefix.length)),delivered,truth)
   assert(Number(total)>=Number(meta)+Number(body))
   return {...proof,meta:Number(meta)/1e6,body:Number(body)/1e6,render:(total-meta-body)/1e6,prep:Number(total)/1e6,calls:lines.length}
  }
  await delay(10)
 }
 throw Error('missing timing '+id)
}
async function mixed(path){
 const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
 const upload=await fetch(orx.url+'/api/chat/attachments?name=curve.png',{method:'POST',headers:{origin:orx.url},body:image})
 assert.equal(upload.status,200)
 const {fileName}=await upload.json()
 async function send(text,reply,extra={}){
  console.log('MIX',text)
  agent.script(text,[{think:'Considering the data.'},{run:'printf verified'},{say:reply}])
  await orx.api(path+(extra.messageId?'/fork':'/message'),{text,...extra})
  for(let n=0;n<1200;n++){
   const {messages}=await orx.api(path+'/messages')
   if(messages.at(-1)?.completedAt && JSON.stringify(messages.at(-1).parts).includes(reply) && (await orx.api(path)).session.busy===false)return messages
   await delay(25)
  }
  throw Error('unfinished '+text)
 }
 await send('Compare the curves – 初始样本。','Amber was stable.',{attachments:[{fileName,displayName:'curve.png'}]})
 const original=await send('Discard this question.','Hidden answer.')
 await send('Which curve won?','Amber won.',{messageId:original[2].id})
}
let orx
try{
 const hashes=Object.values(paths).map(path=>hash(readFileSync(path)))
 console.log('BINARIES',...hashes)
 assert.notEqual(...hashes)
 orx=await startOrx({agent,outside})
 await orx.onboard()
 const project=await orx.createProject('side')
 const create=async()=>'/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const parent=await create(),empty=await create(),writer=await create()
 const metrics={}
 await mixed(parent)
 let seeded=6
 for(const count of counts){
  const path=parent
  if(count>seeded){
   report({phase:'seed'+count,step:0,of:count-seeded,unit:'messages'})
   const initial=seeded
   while(seeded<count){
    await orx.api(path+'/shell',{command:"printf '%015000d' "+seeded})
    seeded++
    if(seeded%32===0||seeded===count)report({step:seeded-initial})
   }
  }
  const truth=await orx.api(path+'/messages')
  assert.equal(truth.messages.length,count)
  assert.equal(Boolean(truth.activeLeafId),count>0)
  const digest=hash(JSON.stringify(truth.messages))
  console.log('TREE',JSON.stringify({count,digest,bytes:Buffer.byteLength(JSON.stringify(truth))}))
  report({phase:'side'+count,step:0,of:2*rounds,unit:'visits'})
  let step=0,context,rawHash
  for(let j=0;j<rounds;j++){
   for(const key of j%2?['next','base']:['base','next']){
    await orx.restart('SIGTERM',{binary:paths[key]})
    await orx.api(empty+'/side',{})
    const open=async()=>{
     const start=performance.now()
     const {session}=await orx.api(path+'/side',{})
     const ms=performance.now()-start
     assert.equal(session.sideParentSessionId,path.split('/').at(-1))
     return {ms,id:session.id}
    }
    const timed=await open()
    const text='Measure side context '+count+' '+j+' '+key
    agent.script(text,[{hold:text},{say:'Read complete.'}])
    const chat='/api/chat/sessions/'+timed.id
    const start=performance.now()
    await orx.api(chat+'/message',{text})
    await Promise.race([agent.reached(text),delay(30000,null,{ref:false}).then(()=>{throw Error('agent timeout')})])
    const first=performance.now()-start
    const rss=small?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
    agent.release(text)
    const lines=readFileSync(orx.agentLog,'utf8').split('\n').filter(line=>line.includes('session/prompt')&&line.includes(text))
    const snapshots=lines.flatMap(line=>line.match(/<orx-side-chat-context>.*?<\/orx-side-chat-context>/g)??[])
    assert.equal(snapshots.length,1)
    const snapshot=JSON.parse('"'+snapshots[0]+'"')
    assert(!snapshot.includes('Hidden answer.')&&!snapshot.includes('Discard this question.'))
    if(count===6||count===130){
      for(const token of ['初始样本','Attachment:','curve.png','Amber was stable.','Which curve won?','Amber won.','latest answer'])assert(snapshot.includes(token),token)
    }
    if(count===4096)assert(snapshot.includes('keep paging backward')&&snapshot.includes(truth.activeLeafId.slice(0,12)))
    context??=hash(snapshots.join(''))
    assert.equal(hash(snapshots.join('')),context)
    for(let attempt=0;;attempt++){
     const reply=await orx.api(chat+'/messages')
     if(JSON.stringify(reply.messages).includes('Read complete.') && (await orx.api(chat)).session.busy===false)break
     assert(attempt<1000)
     await delay(20)
    }
    const timing=await stages(timed.id,truth,snapshot)
    if(!small){
     rawHash??=timing.rawHash
     assert.equal(timing.rawHash,rawHash)
     if(key==='next'&&count>=1500)assert.equal(timing.body,0)
     else assert(timing.body>0)
    }
    let write,writeAt
    if(count===4096 || small&&count===6){
     const parallel='/api/chat/sessions/'+(await open()).id
     const second='Concurrent '+count+' '+j+' '+key
     agent.script(second,[{say:'Parallel complete.'}])
     const start=performance.now()
     const send=orx.api(parallel+'/message',{text:second})
     const update=async()=>{
      await delay(5)
      const t=performance.now()
      writeAt=t-start
      await orx.api(writer,{title:second},'PATCH')
      write=performance.now()-t
     }
     await Promise.all([send,update()])
     for(let n=0;;n++){
      assert(n<1000)
      const reply=await orx.api(parallel+'/messages')
      if(JSON.stringify(reply.messages).includes('Parallel complete.')&&(await orx.api(parallel)).session.busy===false)break
      await delay(20)
     }
     const log=readFileSync(orx.agentLog,'utf8').split('\n').filter(line=>line.includes('session/prompt')&&line.includes(second))
     const extra=log.flatMap(line=>line.match(/<orx-side-chat-context>.*?<\/orx-side-chat-context>/g)??[])
     assert.deepEqual(extra,snapshots)
    }
    const trial={count,j,key,write,writeAt,create:timed.ms,first,total:timed.ms+first,...timing,rss,context}
    console.log('SIDE',JSON.stringify(trial))
    const m={}
    for(const name of ['create','first','total','meta','body','render','prep','rss','write']){
      if(trial[name]===undefined)continue
      const id=key+'_'+name+'_'+count
      const values=metrics[id]??=[]
      values.push(trial[name])
      m[id]=median(values)
    }
    report({step:++step,m})
   }
  }
  assert.equal(hash(JSON.stringify((await orx.api(path+'/messages')).messages)),digest)
 }
 assert.deepEqual(agent.finish(),[])
}catch(error){console.error(error);throw error}finally{
 try {
  await orx?.close()
  if (orx && /^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root)) rmSync(orx.root,{recursive:true})
 }finally{
  await outside.close()
  await agent.close()
 }
}
