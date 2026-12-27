import {resolve} from 'node:path'
import {readFileSync, rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{base:resolve('target/debug/orx-before-branch-history'),next:resolve('target/debug/orx')}:{base:resolve('base/orx'),next:resolve('next/orx')}
process.env.ORX_E2E_BINARY=paths.base
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(), outside=await startOutside()
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const rounds=small?1:12
const counts=small?[130]:[130,1024,4096]
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
async function stages(id,leaf) {
 if(small)return {}
 for(let n=0;n<50;n++){
  const lines=readFileSync(orx.log,'utf8').split('\n').filter(line=>line.startsWith('HANDOFF '+id+' '))
  if(lines.length){
   const [, , actual,meta,body,total,loaded]=lines[0].split(' ')
   assert.equal(actual,leaf)
   assert(Number(total)>=Number(meta)+Number(body))
   return {meta:Number(meta)/1e6,body:Number(body)/1e6,render:(total-meta-body)/1e6,prep:Number(total)/1e6,calls:lines.length,loaded:Number(loaded)}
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
 return original[3].id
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
 const other=await mixed(parent)
 let seeded=6,shortDigest
 const path=parent
 report({phase:'setup',step:0,of:60,unit:'messages'})
 while(seeded<66){
  await orx.api(path+'/shell',{command:'echo active-'+seeded})
  seeded++
  if(seeded%16===0||seeded===66)report({step:seeded-6})
 }
 const saved=(await orx.api(path+'/messages')).activeLeafId
 for(const size of counts){
  await orx.api(path+'/branch',{leafId:other})
  report({phase:'seed'+size,step:0,of:size-seeded,unit:'messages'})
  const initial=seeded
  while(seeded<size){
   await orx.api(path+'/shell',{command:"printf '%015000d' "+seeded})
   seeded++
   if(seeded%32===0||seeded===size)report({step:seeded-initial})
  }
  const long=(await orx.api(path+'/messages')).activeLeafId
  for(const dense of [false,true]){
  const count=dense?size-62:size
  const leafId=dense?long:saved
  await orx.api(path+'/branch',{leafId})
  const truth=await orx.api(path+'/messages')
  assert.equal(truth.messages.length,size)
  assert.equal(truth.activeLeafId,leafId)
  const byId=new Map(truth.messages.map(m=>[m.id,m]))
  const branch=[]
  for(let id=leafId;id;id=byId.get(id).parentId){
   branch.push(id)
   assert(branch.length<=size)
  }
  assert.equal(branch.length,dense?size-62:64)
  const digest=hash(JSON.stringify(truth.messages))
  console.log('TREE',JSON.stringify({count,size,dense,length:branch.length,digest,bytes:Buffer.byteLength(JSON.stringify(truth))}))
  report({phase:'side'+count,step:0,of:2*rounds,unit:'visits'})
  let step=0,context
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
    const snapshot=snapshots[0]
    if(!dense){
     shortDigest??=hash(snapshot)
     assert.equal(hash(snapshot),shortDigest)
     assert(!snapshot.includes('Hidden answer.')&&!snapshot.includes('Discard this question.'))
     for(const token of ['初始样本','Attachment:','curve.png','Amber was stable.','Which curve won?','Amber won.','latest answer'])assert(snapshot.includes(token),token)
     for(const id of branch)assert(snapshot.includes(id.slice(0,12)))
    }else if(size===130){
     assert(snapshot.includes('Hidden answer.')&&snapshot.includes('Discard this question.'))
     assert(!snapshot.includes('Amber won.'))
    }else if(size===4096){
     assert(snapshot.includes('keep paging backward')&&snapshot.includes(leafId.slice(0,12)))
    }
    context??=hash(snapshots.join(''))
    assert.equal(hash(snapshots.join('')),context)
    for(let attempt=0;;attempt++){
     const reply=await orx.api(chat+'/messages')
     if(JSON.stringify(reply.messages).includes('Read complete.') && (await orx.api(chat)).session.busy===false)break
     assert(attempt<1000)
     await delay(20)
    }
    const timing=await stages(timed.id,truth.activeLeafId)
    if(!small){
     assert.equal(timing.loaded,dense&&size===4096?0:key==='next'?branch.length:size)
     if(dense&&size===4096)assert.equal(timing.body,0)
     else assert(timing.body>0)
    }
    let write,writeAt
    if(count===4096 || small&&count===130){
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
    const trial={count,size,dense,length:branch.length,j,key,write,writeAt,create:timed.ms,first,total:timed.ms+first,...timing,rss,context}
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
