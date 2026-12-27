import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const paths=smoke?{current:resolve('target/debug/orx-before-native-page'),next:resolve('target/debug/orx')}:
 Object.fromEntries(['current','next'].map(key=>[key,resolve(key,'orx')]))
const orders=smoke?[['current','next']]:[['current','fixed','next'],['next','fixed','current'],['fixed','next','current'],['current','next','fixed'],['next','current','fixed'],['fixed','current','next']]
const variants=orders[0].length
async function restart(key){
 orx.env.ORX_FIXED_PAGE=key==='fixed'?'1':'0'
 await orx.restart('SIGTERM',{binary:paths[key==='fixed'?'next':key]})
}
process.env.TEST_PARALLEL_INDEX='37'
process.env.ORX_E2E_BINARY=paths.next
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside()
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
const median=a=>{const s=a.toSorted((x,y)=>x-y);return (s[Math.floor(s.length/2)]+s[Math.ceil(s.length/2)-1])/2}
const rounds=smoke?1:12
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const route='/api/chat/sessions'
const list=route+'?scope=sidebar&archived=false'
let orx
async function measure(path,stage,pending){
 const ids={}
 let step=0
 const samples={}
 const leaf=(await orx.api(path)).session.activeLeafId
 report({phase:stage,step,of:rounds*variants,unit:'visits'})
 for(let j=0;j<rounds;j++){
  for(const key of orders[j%orders.length]){
   await restart(key)
   function check(data,kind){
    const session=kind==='detail'?data.session:data.sessions.find(s=>s.id===path.split('/').at(-1))
    assert.equal(session.activeLeafId,leaf)
    if(pending){
     assert.equal(session.nativeConfiguration,null)
     assert.equal(session.nativeModels,null)
    }else{
     if(stage==='resumed')assert.equal(session.nativeConfiguration.models.currentModelId,'e2e')
     else assert(session.nativeConfiguration.sessionId)
     assert.equal(session.nativeModels[0].id,'e2e')
    }
    const digest=hash(data)
    ids[kind]??=digest
    assert.equal(digest,ids[kind])
   }
   check(await orx.api(path),'detail')
   check(await orx.api(list),'list')
   const offset=statSync(orx.log).size
   const times={detail:[],list:[]}
   for(let i=0;i<5;i++){
    for(const [kind,url] of [['detail',path],['list',list]]){
     const t=performance.now()
     const data=await orx.api(url)
     times[kind].push(performance.now()-t)
     check(data,kind)
    }
   }
   const result={key,j,stage,ids,times,detail:median(times.detail),list:median(times.list)}
   if(!smoke){
    const prefix='SCAN '+leaf+' '
    let records=[]
    for(let n=0;n<50;n++){
     records=readFileSync(orx.log).subarray(offset).toString().split('\n').filter(line=>line.startsWith(prefix)).map(line=>JSON.parse(line.slice(prefix.length)))
     if(records.length>=10)break
     await delay(20)
    }
    assert(records.length>=10)
    assert(records.every(r=>r.switched===pending))
    assert(records.every(r=>r.fetched>=r.rows&&r.rows>=1&&r.sql>0&&!r.delivery))
    for(const m of ['rows','bodies','fetched'])result[m]=median(records.map(r=>r[m]))
    result.scan=median(records.map(r=>r.ns))/1e6
    result.sql=median(records.map(r=>r.sql))
   }
   console.log('PENDING',JSON.stringify(result))
   const m={}
   for(const metric of ['detail','list','sql']){
    if(result[metric]===undefined)continue
    if(metric==='sql'&&stage!=='tail2048'||metric==='list'&&stage==='resumed')continue
    const id=[key,stage,metric].join('_')
    const values=samples[id]??=[]
    values.push(result[metric])
    m[id]=median(values)
   }
   report({step:++step,m})
  }
 }
}
try{
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 const project=await orx.createProject('pending')
 const {session}=await orx.api(route,{projectId:project.id})
 const path=route+'/'+session.id
 const text='Check this example.'
 agent.script(text,[{think:'Evaluating provider_switch as text.'},{run:'echo provider_switch'},{say:'Ready.'}])
 await orx.api(path+'/message',{text})
 for(let n=0;;n++){
  const state=(await orx.api(path)).session
  if(!state.busy&&state.nativeConfiguration?.sessionId)break
  assert(n<600)
  await delay(50)
 }
 const native=(await orx.api(path)).session.nativeConfiguration.sessionId
 await measure(path,'fresh',false)
 let n=0
 for(const distance of smoke?[1,35]:[1,64,2048]){
  const initial=n
  report({phase:'seed'+distance,step:0,of:distance-initial,unit:'messages'})
  while(n<distance){
   await orx.api(path+'/shell',{command:"printf '%015000d' "+n})
   n++
   if(n%32===0||n===distance)report({step:n-initial})
  }
  await measure(path,'tail'+distance,false)
 }
 await orx.api(path,{harness:'codex'},'PATCH')
 await orx.api(path,{harness:session.harness},'PATCH')
 await orx.api(path+'/shell',{command:'echo provider_switch'})
 await measure(path,'pending',true)
 const follow='Resume this analysis.'
 agent.script(follow,[{say:'Resumed.'}])
 const start=statSync(orx.agentLog).size
 await orx.api(path+'/message',{text:follow})
 for(let n=0;;n++){
  const state=(await orx.api(path)).session
  if(!state.busy&&state.nativeModels?.[0]?.id==='e2e')break
  assert(n<600)
  await delay(50)
 }
 const sent=readFileSync(orx.agentLog).subarray(start).toString().split('\n').filter(line=>line.includes('session/prompt')&&line.includes(follow)).map(line=>JSON.parse(line.slice(line.indexOf('{'))))
 assert.equal(sent.length,1)
 assert.equal(sent[0].params.sessionId,native)
 assert(JSON.stringify(sent[0].params.prompt).includes('<orx-handoff>'))
 const last=(await orx.api(path+'/history')).messages.at(-1)
 assert.equal(last.role,'assistant')
 assert(last.parts.some(p=>p.text==='Resumed.'))
 await measure(path,'resumed',false)
 assert.deepEqual(agent.finish(),[])
 console.log('PENDING_VERIFIED')
}finally{
 try{await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
