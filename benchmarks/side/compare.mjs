import {resolve} from 'node:path'
import {readFileSync, rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{base:resolve('target/debug/orx-before-side'),next:resolve('target/debug/orx')}:{base:resolve('base/orx'),next:resolve('next/orx')}
process.env.ORX_E2E_BINARY=paths.base
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(), outside=await startOutside()
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const rounds=small?2:12
const counts=small?[0,130]:[0,130,1024,4096]
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
async function duration(id, leaf) {
 if (small) return
 for (let n=0; n<50; n++) {
  const record=readFileSync(orx.log,'utf8').split('\n').find(line=>line.startsWith('SIDE_TX '+id+' '))
  if (record) {
   const [, , nanos, actual]=record.split(' ')
   assert.equal(actual,leaf??'-')
   assert(Number(nanos)>0)
   return Number(nanos)/1e6
  }
  await delay(10)
 }
 throw Error('missing transaction '+id)
}
let orx
try{
 console.log('BINARIES',hash(readFileSync(paths.base)),hash(readFileSync(paths.next)))
 assert.notEqual(hash(readFileSync(paths.base)),hash(readFileSync(paths.next)))
 orx=await startOrx({agent,outside})
 await orx.onboard()
 const project=await orx.createProject('side')
 const create=async()=>'/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const parent=await create(),empty=await create(),writer=await create()
 const metrics={}
 let seeded=0
 for(const count of counts){
  const path=count?parent:empty
  if(count){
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
    agent.release(text)
    const lines=readFileSync(orx.agentLog,'utf8').split('\n').filter(line=>line.includes('session/prompt')&&line.includes(text))
    const snapshots=lines.flatMap(line=>line.match(/<orx-side-chat-context>.*?<\/orx-side-chat-context>/g)??[])
    assert.equal(snapshots.length,count?1:0)
    context??=hash(snapshots.join(''))
    assert.equal(hash(snapshots.join('')),context)
    for(let attempt=0;;attempt++){
     const reply=await orx.api(chat+'/messages')
     if(JSON.stringify(reply.messages).includes('Read complete.'))break
     assert(attempt<200)
     await delay(20)
    }
    const concurrent=open()
    await delay(1)
    const writeStart=performance.now()
    await orx.api(writer,{title:text},'PATCH')
    const write=performance.now()-writeStart
    const other=await concurrent
    const overlap=other.ms
    const tx=await duration(timed.id,truth.activeLeafId)
    const concurrentTx=await duration(other.id,truth.activeLeafId)
    const trial={count,j,key,create:timed.ms,first,total:timed.ms+first,write,overlap,tx,concurrentTx,context}
    console.log('SIDE',JSON.stringify(trial))
    const m={}
    for(const name of ['create','first','total','write','tx']){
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
}finally{
 try {
  await orx?.close()
  if (orx && /^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root)) rmSync(orx.root,{recursive:true})
 }finally{
  await outside.close()
  await agent.close()
 }
}
