import {clock,origin,timeline} from './timeline.mjs'
import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log((small?'SMOKE ':'::orx:: ')+JSON.stringify(data))
const rounds=small?1:12
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
const keys=['base','fast','dual','both']
const orders=keys.map((_,i)=>[0,1,3,2].map(n=>keys[(n+i)%4]))
const metrics={}
const fields=['git','delivery','childCpu','postLaunch','write']
function measure(row,step){
 console.log(small?'SMOKE_GIT':'GIT',JSON.stringify(row))
 const m={}
 for(const field of fields){
  if(field==='write'&&row.lag==='alone')continue
  assert(Number.isFinite(row[field])&&row[field]>=0)
  const id=[row.key,row.lag,field].join('_')
  const series=metrics[id]??=[]
  series.push(row[field])
  m[id]=median(series)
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
   const command=n===0?[
    'set -e',
    'echo tracked > before.txt',
    'echo tracked > modified.txt',
    'git add before.txt modified.txt',
    'GIT_COMMITTER_DATE="'+new Date(Date.now()+60000).toISOString()+'" git commit -qm "Handoff sample"',
    'git mv before.txt "new name.txt"',
    'echo edited >> modified.txt',
    'echo new > untracked.txt',
   ].join(' && '):"printf '%0"+width+"d' "+n
   await orx.api(path+'/shell',{command})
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
async function compare(writer){
 const size=64,total=small?8:4096,distance=small?3:64
 report({phase:'seed',step:0,of:total-2,unit:'messages'})
 const {path,harness,native,confirmed,anchor}=await prepare(size,total,distance,0,0)
 const visits=[]
 const lags=['alone','send','message']
 for(let j=0;j<rounds;j++){
  for(const lag of lags.slice(j%3).concat(lags.slice(0,j%3))){
   for(const key of orders[(j+lags.indexOf(lag))%4])visits.push({j,lag,key})
  }
 }
 report({phase:'compare',step:0,of:visits.length,unit:'visits'})
 let step=0,digest
 for(const {j,lag,key} of visits){
   const competing=lag==='message',mode='cold'
   console.log('BEGIN',JSON.stringify({j,lag,key}))
   if(step){
    await orx.api(path,{harness:'codex'},'PATCH')
    agent.script('Review image.',[{say:'Codex checkpoint.'}])
    await orx.api(path+'/fork',{messageId:anchor})
    await idle(path)
   }
   orx.env.ORX_BENCH_GIT=key
   await orx.restart('SIGTERM')
   const state=await idle(path)
   assert.equal(state.harness,'codex')
   const reply=state.activeLeafId
   const text='Return to ACP.',token=[size,key,j,lag,mode].join('-')
   let rival,rivalText,rivalNative
   if(competing){
    rival=await create()
    const first='Warm competing chat '+token
    agent.script(first,[{say:'Ready to compete.'}])
    await orx.api(rival+'/message',{text:first})
    rivalNative=(await idle(rival)).nativeConfiguration.sessionId
    assert(rivalNative)
    rivalText='Competing message '+token
    agent.script(rivalText,[{say:'Competing reply.'}])
   }
   agent.script(text,[{hold:token},{say:'Acknowledged.'}])
   const offset=statSync(orx.log).size,agentOffset=statSync(orx.agentLog).size
   const started=clock(),start=performance.now()
   const change=orx.api(path,{harness},'PATCH').then(()=>performance.now()-start)
   const write=(async()=>{
    if(lag==='alone')return {}
    if(lag==='send'||competing){
     await change
     await delay(15)
    }
    const dispatch=clock(),t=performance.now()
    if(competing)await orx.api(rival+'/message',{text:rivalText})
    else await orx.api(writer,{title:token},'PATCH')
    return {dispatch,writeAt:t-start,write:performance.now()-t}
   })()
   const switchMs=await change
   const sentAt=clock()
   let controller
   const send=orx.api(path+'/message',{text})
   const reached=agent.reached(token).then(()=>{controller=clock();return performance.now()-start})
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
   {
    assert(actual.includes('curve.png')&&actual.includes('Review image.'))
    assert(actual.includes('Codex checkpoint.')&&actual.includes(reply.slice(0,12)))
    assert.equal(actual.match(/Agent switched:/g)?.length,2)
   }
   for(const [label,id] of Object.entries({reply,marker:marker.id,user:user.id,assistant:activeLeafId}))actual=actual.replaceAll(id.slice(0,12),'['+label+']')
   digest??=hash(actual)
   assert.equal(hash(actual),digest)
   const workspace=actual.split('Uncommitted files: ')[1]?.split('\n')[0]
   assert(workspace&&['modified.txt','new name.txt','untracked.txt'].every(file=>workspace.includes(file)),workspace)
   assert(!workspace.includes('before.txt'))
   assert(/Commit: [a-f0-9]{40} Handoff sample/.test(actual))
   const id=path.slice(root.length)
   const stamps=await trace(offset,'GIT_TIME ')
   assert.equal(stamps.length,1)
   const [[modeKey,begin,end,cpu,calls]]=stamps
   assert.equal(modeKey,key)
   const stages=timeline(since(orx.log,offset),since(orx.agentLog,agentOffset),{id,text,native,sent:sentAt,confirmed:controller})
   assert(stages.submit<=begin&&begin<=end&&end<=stages.released&&cpu>=0)
   const expected=['branch','diff','others','log']
   if(key==='base'||key==='dual')expected.push('verify')
   assert.deepEqual(calls.map(c=>c[0]).sort(),expected.sort())
   const durations={}
   for(const [name,a,b] of calls){
    assert(begin<=a&&a<=b&&b<=end)
    durations[name]=(b-a)/1e6
   }
   const overlapMs=Math.max(0,...calls.flatMap(([,a,b],i)=>calls.slice(i+1).map(([,x,y])=>Math.min(b,y)-Math.max(a,x))))/1e6
   if(key==='base'||key==='fast')assert.equal(overlapMs,0)
   const deliveryMs=(stages.received-started)/1e6
   if(competing){
    await idle(rival)
    const requests=since(orx.agentLog,agentOffset).filter(s=>s.includes('session/prompt')&&s.includes(rivalText))
     .map(s=>JSON.parse(s.slice(s.indexOf('{')))).filter(r=>r.method==='session/prompt')
    assert.deepEqual(requests.map(request=>request.params.sessionId),[rivalNative])
    assert(JSON.stringify((await orx.api(rival+'/messages')).messages.at(-1).parts).includes('Competing reply.'))
   }
   measure({j,lag,key,switchMs,delivery:deliveryMs,controllerMs:delivery,git:(end-begin)/1e6,childCpu:cpu/1000,
    postLaunch:stages.postLaunch,throughLaunch:stages.throughLaunch,overlapMs,durations,calls,...overlap,
    writeInGit:begin<=overlap.dispatch&&overlap.dispatch<=end,begin,end,stages,rss,digest},++step)
 }
 assert.equal(step,rounds*12)
}
try{
 console.log('BINARY',hash(readFileSync(process.env.ORX_E2E_BINARY)))
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1',ORX_BENCH_ORIGIN:String(origin),ORX_BENCH_GIT:'base'}})
 await orx.onboard()
 project=await orx.createProject('git-stage')
 await compare(await create())
 assert.deepEqual(agent.finish(),[])
 console.log(small?'SMOKE_VERIFIED':'GIT_VERIFIED',rounds)
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
