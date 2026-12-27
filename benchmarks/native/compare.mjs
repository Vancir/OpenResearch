import {resolve} from 'node:path'
import {readFileSync, rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{base:resolve('target/debug/orx-before-position'),next:resolve('target/debug/orx')}:{base:resolve('base/orx'),next:resolve('next/orx')}
process.env.ORX_E2E_BINARY=paths.base
process.env.TEST_PARALLEL_INDEX='32'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(), outside=await startOutside()
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const rounds=small?1:12
const counts=small?[10]:[130,1024,4096]
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
let orx
const metrics={}
const order=j=>j%2?['next','base']:['base','next']
const sidebar='/api/chat/sessions?scope=sidebar&archived=false'
async function close(){
 if(!orx)return
 await orx.close()
 if(/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 orx=undefined
}
async function send(path,text){
 agent.script(text,[{hold:text},{say:'Confirmed '+text}])
 const start=performance.now()
 await orx.api(path+'/message',{text})
 const accepted=performance.now()-start
 await Promise.race([agent.reached(text),delay(45000,null,{ref:false}).then(()=>{throw Error('delivery timeout '+text)})])
 const delivery=performance.now()-start
 agent.release(text)
 for(let n=0;n<450;n++){
  const {session}=await orx.api(path)
  if(!session.busy){
   assert.equal(session.nativeModels[0].id,'e2e')
   return {accepted,delivery,session}
  }
  await delay(20)
 }
 throw Error('unfinished '+text)
}
function record(step,trial,names){
 console.log('NATIVE',JSON.stringify(trial))
 const m={}
 for(const name of names){
  if(trial[name]===undefined)continue
  const id=trial.key+'_'+name+'_'+trial.count
  const values=metrics[id]??=[]
  values.push(trial[name])
  m[id]=median(values)
 }
 report({step,m})
}
async function sample(count){
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 const project=await orx.createProject('native')
 const {session:{id}}=await orx.api('/api/chat/sessions',{projectId:project.id})
 const path='/api/chat/sessions/'+id
 report({phase:'seed'+count,step:0,of:count-2,unit:'messages'})
 for(let i=1;i<=count-2;i++){
  await orx.api(path+'/shell',{command:"printf '%015000d' "+i})
  if(i%32===0||i===count-2)report({step:i})
 }
 const {session}=await send(path,'Check the ledger.')
 const leaf=session.activeLeafId
 assert(session.harness.startsWith('acp:') && session.nativeConfiguration.sessionId)
 const truth=async()=>{
  const {messages,activeLeafId}=await orx.api(path+'/messages')
  assert.equal(messages.length,count)
  assert.equal(activeLeafId,leaf)
  assert.equal(messages.at(-1).id,leaf)
  assert(JSON.stringify(messages.at(-1)).includes('Confirmed Check the ledger.'))
  const json=JSON.stringify(messages)
  return {hash:hash(json),bytes:Buffer.byteLength(json)}
 }
 const tree=await truth()
 console.log('TREE',JSON.stringify({count,leaf,...tree}))
 report({phase:'read'+count,step:0,of:rounds*2,unit:'visits'})
 const saved={}
 let step=0
 for(let j=0;j<rounds;j++){
  for(const key of order(j)){
   await orx.restart('SIGTERM',{binary:paths[key]})
   const times={list:[],detail:[]}
   const loaded=[],position=[]
   async function get(name,timed){
    const start=performance.now()
    const response=await orx.api(name==='detail'?path:sidebar)
    const elapsed=performance.now()-start
    const row=name==='detail'?response.session:response.sessions.find(s=>s.id===id)
    assert.equal(row.activeLeafId,leaf)
    assert.equal(row.nativeConfiguration.sessionId,session.nativeConfiguration.sessionId)
    assert.deepEqual(row.nativeModels,session.nativeModels)
    const digest=hash(JSON.stringify(response))
    saved[name]??=digest
    assert.equal(digest,saved[name],name+' changed')
    if(timed)times[name].push(elapsed)
   }
   await get('list',false)
   await get('detail',false)
   const trace=()=>readFileSync(orx.log,'utf8').split('\n').filter(line=>line.startsWith('POSITION '+id+' '+leaf+' '))
   const initial=small?0:trace().length
   const repeats=small?2:5
   for(let i=0;i<repeats;i++){
    for(const name of (i+j)%2?['list','detail']:['detail','list'])await get(name,true)
   }
   const rss=small?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
   if(!small){
    let entries=trace().slice(initial)
    for(let attempt=0;entries.length<2*repeats && attempt<50;attempt++){
     await delay(10)
     entries=trace().slice(initial)
    }
    assert(entries.length>=2*repeats,'missing position measurements '+entries.length)
    for(const line of entries){
     const [,,,ns,n,since,switched]=line.split(' ')
     assert.equal(since,leaf)
     assert.equal(switched,'false')
     assert.equal(Number(n),key==='base'?count:1)
     loaded.push(Number(n))
     position.push(Number(ns)/1e6)
    }
   }
   record(++step,{phase:'read',count,j,key,list:median(times.list),detail:median(times.detail),times,position:position.length?median(position):undefined,loaded:loaded[0],calls:loaded.length,rss,checks:saved},['list','detail','position','rss'])
  }
 }
 assert.deepEqual(await truth(),tree)
 report({phase:'append'+count,step:0,of:rounds*2,unit:'turns'})
 step=0
 for(let j=0;j<rounds;j++){
  for(const key of order(j)){
   await orx.restart('SIGTERM',{binary:paths[key]})
   await orx.api(path)
   const text='Append sample '+count+' '+String(step).padStart(2,'0')+'.'
   const {accepted,delivery}=await send(path,text)
   const prompts=readFileSync(orx.agentLog,'utf8').split('\n').filter(s=>s.includes('session/prompt')&&s.includes(text))
   assert.equal(prompts.length,1)
   assert(!prompts[0].includes('<orx-handoff>'))
   record(++step,{phase:'append',count,j,key,before:count+2*(step-1),accepted,delivery},['accepted','delivery'])
  }
 }
 const {messages}=await orx.api(path+'/messages')
 assert.equal(messages.length,count+4*rounds)
 assert.equal(hash(JSON.stringify(messages.slice(0,count))),tree.hash)
 for(let i=0;i<rounds*2;i++){
  const text='Append sample '+count+' '+String(i).padStart(2,'0')+'.'
  assert(JSON.stringify(messages[count+2*i].parts).includes(text))
  assert(JSON.stringify(messages[count+2*i+1].parts).includes('Confirmed '+text))
 }
 await close()
}
try{
 const hashes=Object.values(paths).map(path=>hash(readFileSync(path)))
 console.log('BINARIES',...hashes)
 assert.notEqual(...hashes)
 for(const count of counts)await sample(count)
 assert.deepEqual(agent.finish(),[])
}finally{
 try{await close()}finally{
  await outside.close()
  await agent.close()
 }
}
