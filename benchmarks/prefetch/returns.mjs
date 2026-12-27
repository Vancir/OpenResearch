import {clock,origin,timeline} from './timeline.mjs'
import {resolve} from 'node:path'
import {writeFileSync,existsSync,readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=small?{current:resolve(process.env.ORX_CONTROL),next:resolve(process.env.ORX_E2E_BINARY)}:
 Object.fromEntries(['current','next'].map(key=>[key,resolve(key,'orx')]))
const keys=['current','next','blocking','early']
const orders=keys.map((_,i)=>[0,1,3,2].map(n=>keys[(n+i)%4]))
const offsets=small?['send']:['alone',5,'send']
const variants=orders[0].length
async function restart(key){
 orx.env.ORX_FIXED_PAGE='0'
 orx.env.ORX_BENCH_GIT=key
 await orx.restart('SIGTERM',{binary:paths[key==='current'?'current':'next']})
}
process.env.ORX_E2E_BINARY=paths.next
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log((small?'SMOKE ':'::orx:: ')+JSON.stringify(data))
const rounds=small?1:12
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
const metrics={}
function measure(step,row,names){
 console.log(small?'SMOKE_RETURN':'RETURN',JSON.stringify(row))
 const m={}
 for(const name of names){
  if(row[name]===undefined)continue
  assert(Number.isFinite(row[name])&&row[name]>=0)
  const id=[row.key,row.size,row.lag,name].join('_')
  const data=metrics[id]??=[]
  data.push(row[name])
  m[id]=name==='repeated'?100*data.reduce((a,b)=>a+b,0)/data.length:median(data)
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
 report({phase:'tree'+size,step:0,of:total-2,unit:'messages'})
 const {path,harness,native,confirmed,anchor}=await prepare(size,total,distance,after,0)
 report({phase:'return'+size,step:0,of:rounds*variants*offsets.length,unit:'visits'})
 let step=0,digest,extra=0,previous
 const visits=[]
 for(let j=0;j<rounds;j++){
  for(const lag of offsets.slice(j%offsets.length).concat(offsets.slice(0,j%offsets.length))){
   for(const key of orders[(j+offsets.indexOf(lag))%orders.length])visits.push({j,lag,key,mode:'cold'})
  }
 }
 if(size===64){
  for(let j=0;j<rounds;j++){
   for(const key of j%2?['early','current']:['current','early']){
    for(const mode of j%4<2?['warm','message']:['message','warm']){
     visits.push({j,lag:'send',key,mode})
    }
   }
  }
 }
 let lastKey
 for(const {j,lag,key,mode} of visits){
   const warm=mode!=='cold',competing=mode==='message'
   if(warm&&!extra)report({phase:'continuous',step:0,of:rounds*4,unit:'visits'})
   if(warm&&lastKey!==key)await restart(key)
   lastKey=key
   console.log('BEGIN',JSON.stringify({size,key,j,distance,after,lag,mode}))
   if(step){
    await orx.api(path,{harness:'codex'},'PATCH')
    agent.script('Review image.',[{say:'Codex checkpoint.'}])
    await orx.api(path+'/fork',{messageId:anchor})
    await idle(path)
   }
   if(!warm)await restart(key)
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
    if(lag==='send'){
     await change
     await delay(15)
    }else if(lag)await delay(lag)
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
   {
    const [a]=await trace(offset,'SELECT '+path.slice(root.length)+' ')
    assert.equal(a.resume,native)
    assert.equal(a.at,null)
    assert(a.sql>0&&a.rows>=1&&a.fetched>=a.rows)
    assert.equal(a.rows,after+3)
    const records=since(orx.log,offset).filter(x=>x.startsWith('SCAN ')).map(x=>JSON.parse(x.slice(x.indexOf('{'))))
    const passes=records.filter(r=>r.delivery&&r.chat===path.slice(root.length))
    assert(passes.length===1||key!=='current'&&passes.length===2)
    assert(passes.every(r=>r.since===confirmed&&r.switched&&r.rows<=r.fetched))
    const sum=name=>passes.reduce((value,r)=>value+r[name],0)
    counters={passes:passes.length,scans:passes,repeated:Number(passes.length===2),selection:a.ns/1e6,visited:a.rows,fetched:a.fetched,sql:a.sql,scan:sum('ns')/1e6,scanRows:sum('rows'),scanFetched:sum('fetched'),bodies:sum('bodies'),scanSql:sum('sql')}
   }
   const id=path.slice(root.length),wid=writer.slice(root.length)
   const [enter]=await trace(offset,'ENTER '+id+' ')
   assert(started<=enter&&enter<=sentAt)
   const stagesACP=timeline(since(orx.log,offset),since(orx.agentLog,agentOffset),{id,text,native,sent:sentAt,confirmed:controller,previous})
   previous=stagesACP
   if(competing){
    const peer=await idle(rival)
    assert.equal(peer.nativeModels[0].id,'e2e')
    const peerRequests=since(orx.agentLog,agentOffset).filter(s=>s.includes('session/prompt')&&s.includes(rivalText))
     .map(s=>JSON.parse(s.slice(s.indexOf('{')))).filter(r=>r.method==='session/prompt')
    assert.deepEqual(peerRequests.map(request=>request.params.sessionId),[rivalNative])
    const history=await orx.api(rival+'/messages')
    assert(JSON.stringify(history.messages.at(-1).parts).includes('Competing reply.'))
    const rid=rival.slice(root.length)
    const [admitted]=await trace(offset,'SUBMIT '+rid+' ')
    const [[,,launched]]=await trace(offset,'SLOT '+rid+' ')
    assert(overlap.dispatch<=admitted&&admitted<=launched)
    overlap.rival={admitted,launched,entryMs:(admitted-overlap.dispatch)/1e6,
     handlerOverlapMs:Math.max(0,Math.min(launched,stagesACP.released)-Math.max(admitted,stagesACP.submit))/1e6}
   }
   const locks=await trace(offset,'LOCK '+id+' ')
   assert.equal(locks.length,1)
   const [waiting,acquired,began,ended,saving,done,changed]=locks[0]
   const ticks=[enter,waiting,acquired,began,ended,saving,done]
   assert.deepEqual(ticks,ticks.toSorted((a,b)=>a-b))
   const timing={started,stagesACP,entryMs:(enter-started)/1e6,ticks,changed,pre:(waiting-enter)/1e6,wait:(acquired-waiting)/1e6,hold:(done-acquired)/1e6,backfill:(ended-began)/1e6,commit:(done-saving)/1e6}
   if(lag==='send')assert(overlap.writeAt>=switchMs)
   const outer=since(orx.log,offset).filter(s=>s.startsWith('OUTER ')).map(s=>JSON.parse(s.slice(6)))
   const switches=outer.filter(([t,a,c,b])=>t>=waiting&&a<=acquired&&c>=saving&&b<=done)
   assert.equal(switches.length,1)
   assert.equal(switches[0][5],'commit')
   timing.outer=outer
   const [[stages,context,slot]]=await trace(offset,'PREP '+id+' ')
   const admissions=outer.filter(row=>row[4].includes(key==='current'?'crates/chats/src/lib.rs:':'crates/chats/src/handoff.rs:')&&row[0]>=done)
   assert.equal(admissions.length,competing?2:1)
   const submissions=admissions.filter(row=>row[1]<=stages[0]&&stages[3]<=row[2])
   assert.equal(submissions.length,1)
   if(competing){
    const [[peerStages]]=await trace(offset,'PREP '+rival.slice(root.length)+' ')
    const peers=admissions.filter(row=>row[1]<=peerStages[0]&&peerStages[3]<=row[2])
    assert.equal(peers.length,1)
    assert.notEqual(peers[0],submissions[0])
    overlap.rival.tx=peers[0]
    overlap.rival.waitMs=(peers[0][1]-peers[0][0])/1e6
   }
   timing.admission=(submissions[0][3]-submissions[0][1])/1e6
   const slots=await trace(offset,'SLOT '+id+' ')
   assert.equal(slots.length,1)
   const [requested,held,released]=slots[0]
   assert.deepEqual(slot,[requested,held])
   const prefetched=since(orx.log,offset).filter(x=>x.startsWith('EARLY '+id+' ')).map(x=>JSON.parse(x.slice(x.indexOf('['))))
   assert.equal(prefetched.length,Number(key==='early'))
   if(key==='early'){
    assert(!since(orx.log,offset).some(x=>x.startsWith('WORKTREE '+id+' ')))
    const [[from,to]]=prefetched
    assert(done<=from&&from<to&&to<=context[0])
    timing.early=prefetched[0]
    timing.earlyMs=(to-from)/1e6
   }else if(key!=='current')assert.deepEqual(await trace(offset,'WORKTREE '+id+' '),[key==='blocking'])
   Object.assign(timing,{slotWait:(held-requested)/1e6,slotHold:(released-held)/1e6,released})
   const [flag,prepare,append,save]=stages
   const [startContext,projectStart,checkoutEnd,gitEnd]=context
   const sequence=key==='current'?[...slot,submissions[0][0],submissions[0][1],flag,prepare,...context,append,save,submissions[0][2]]:
    [...context,...slot,submissions[0][0],submissions[0][1],flag,prepare,append,save,submissions[0][2]]
   sequence.push(submissions[0][3],released)
   assert.deepEqual(sequence,sequence.toSorted((a,b)=>a-b))
   Object.assign(timing,{stages,context,slot,flagsMs:(prepare-flag)/1e6,prepareMs:(append-prepare)/1e6,
    historyMs:(projectStart-startContext)/1e6,checkoutMs:(checkoutEnd-projectStart)/1e6,
    gitMs:(timing.earlyMs??0)+(gitEnd-checkoutEnd)/1e6,postGitMs:(append-gitEnd)/1e6,appendMs:(save-append)/1e6})
   const titles=since(orx.log,offset).filter(s=>s.startsWith('TITLE '+wid+' '))
   assert.equal(titles.length,Number(lag!=='alone'&&!competing))
   if(lag!=='alone'&&!competing){
    const [arrived]=await trace(offset,'ENTER '+wid+' ')
    const [[update,updated]]=await trace(offset,'TITLE '+wid+' ')
    assert(arrived<=update&&update<=updated)
    assert.equal((await orx.api(writer)).session.title,token)
    const [reply]=await trace(offset,'REPLY '+wid+' ')
    assert(reply>=updated)
    assert(arrived>=overlap.dispatch)
    timing.titleIngress=(arrived-overlap.dispatch)/1e6
    timing.reply=reply
    timing.afterTitle=(reply-updated)/1e6
    timing.writeDuringGit=key==='early'&&update>=timing.early[0]&&updated<=timing.early[1]
    timing.writeDuringRead=key!=='current'&&update>=startContext&&updated<=gitEnd
    if(timing.writeDuringRead)assert.equal(counters.passes,2)
    const competing=outer.filter(row=>row!==switches[0]&&row[1]<updated&&row[3]>update)
    const otherOverlapMs=competing.reduce((sum,[,a,,b])=>sum+Math.min(updated,b)-Math.max(update,a),0)/1e6
    Object.assign(timing,{titleTicks:[arrived,update,updated],arrival:(arrived-enter)/1e6,otherOverlapMs,
     titleMs:(updated-update)/1e6,titleBefore:(update-arrived)/1e6,
     overlapMs:Math.max(0,Math.min(updated,done)-Math.max(update,acquired))/1e6})
   }
   const row={size,j,key,distance,after,lag,mode,switchMs,delivery,send:delivery-switchMs,...overlap,...counters,...timing,rss,digest}
   if(warm){
    if(!competing){
     const second='Follow-up '+token
     const off=statSync(orx.log).size,agentOff=statSync(orx.agentLog).size
     agent.script(second,[{hold:second},{say:'Continued.'}])
     const sent=clock()
     const submission=orx.api(path+'/message',{text:second})
     const ack=agent.reached(second).then(()=>clock())
     const [,confirmedAt]=await Promise.race([Promise.all([submission,ack]),delay(45000,null,{ref:false}).then(()=>{throw Error('follow-up timeout')})])
     agent.release(second)
     assert.equal((await idle(path)).nativeModels[0].id,'e2e')
     row.follow=timeline(since(orx.log,off),since(orx.agentLog,agentOff),{id,text:second,native,sent,confirmed:confirmedAt,previous})
     previous=row.follow
    }
    console.log(small?'SMOKE_CONTINUOUS':'CONTINUOUS',JSON.stringify(row))
    report({step:++extra})
   }else measure(++step,row,lag==='send'?['delivery','write','slotHold','repeated']:['delivery',lag==='alone'?'slotHold':'write'])
 }
 assert.equal(step,rounds*variants*offsets.length)
 assert.equal(extra,size===64?4*rounds:0)
}
async function verifyReplacement(){
 const chat=await create()
 await orx.api(chat+'/shell',{command:'echo original'})
 const anchor=(await orx.api(chat+'/messages')).activeLeafId
 const gate=orx.root
 const first='handoff-cancelled',second='handoff-replacement'
 orx.env.ORX_SLOT_GATE=gate
 await restart('early')
 const wait=async label=>{
  for(let n=0;!existsSync(resolve(gate,label));n++){
   assert(n<1000,'missing reservation '+label)
   await delay(15)
  }
  return readFileSync(resolve(gate,label),'utf8')
 }
 const release=label=>writeFileSync(resolve(gate,'release-'+label),'')
 const send=text=>orx.api(chat+'/message',{text}).then(value=>({value}),error=>({error}))
 agent.script(second,[{say:'New turn only.'}])
 const stale=send(first)
 try{
  const oldId=await wait(first)
  await orx.api(chat+'/interrupt',{},'POST')
  await idle(chat)
  const before=(await orx.api(chat+'/messages')).messages
  assert.equal(before[0].id,anchor)
  assert(!JSON.stringify(before).includes(first))
  assert.deepEqual(before.map(m=>m.role),['user','assistant'])
  assert(before[1].parts.some(p=>p.tool==='interrupted'))
  const live=orx.api(chat+'/fork',{messageId:anchor,text:second}).then(value=>({value}),error=>({error}))
  const newId=await Promise.race([wait(second),live.then(({error})=>{throw error??Error('fork exited before gate')})])
  assert.notEqual(oldId,newId)
  release(first)
  const stopped=await stale
  assert.match(stopped.error?.message??'',/turn was interrupted before it started/)
  assert.equal((await orx.api(chat)).session.busy,true)
  release(second)
  const resumed=await live
  if(resumed.error)throw resumed.error
  await idle(chat)
  const {messages}=await orx.api(chat+'/messages')
  assert.deepEqual(messages.slice(0,before.length),before)
  const branch=messages.slice(before.length)
  assert.deepEqual(branch.map(m=>m.role),['user','assistant'])
  assert.equal(branch[0].parentId??null,null)
  assert.equal(branch[1].parentId,branch[0].id)
  const text=JSON.stringify(messages)
  assert(!text.includes(first)&&text.includes(second)&&text.includes('New turn only.'))
  console.log('CANCEL_VERIFIED',oldId,newId)
 }finally{
  release(first)
  release(second)
 }
}
try{
 const hashes=Object.values(paths).map(path=>hash(readFileSync(path)))
 assert.equal(new Set(hashes).size,2)
 console.log('BINARIES',...hashes)
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1',ORX_BENCH_ORIGIN:String(origin)}})
 await orx.onboard()
 project=await orx.createProject('switching')
 const writer=await create()
 for(const distance of [0,64])await compare(writer,distance,small?82:4096,distance)
 await verifyReplacement()
 assert.deepEqual(agent.finish(),[])
 console.log(small?'SMOKE_VERIFIED':'VERIFIED',rounds)
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
