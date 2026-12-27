import {order,arms,durations,histories} from './interleave.mjs'
import {clock,origin,timeline} from './timeline.mjs'
import {answer,checkCards,race,seedDialogue,interrupted} from './cards.mjs'
import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const paths=Object.fromEntries(['current','next'].map(key=>[key,resolve(key,'orx')]))
process.env.ORX_E2E_BINARY=paths.next
process.env.TEST_PARALLEL_INDEX='28'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log((small?'SMOKE ':'::orx:: ')+JSON.stringify(data))
const rounds=small?1:6
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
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
const metrics={}
const totalTurns=rounds*24
const reply='A reply with the word prompt.'
function record(step,row){
 console.log(small?'SMOKE_TURN':'TURN',JSON.stringify(row))
 const m={}
 for(const field of ['prompt','throughLaunch','finish','checkMs','announceCheckMs']){
  if(field!=='prompt'&&row.mode!=='warm')continue
  if(field==='finish'&&(row.mode!=='warm'||!['wide','split'].includes(row.name)))continue
  const id=[row.name,row.mode,field].join('_')
  const metric=row.key+'_'+id
  assert(Number.isFinite(row[field])&&row[field]>=0)
  const series=metrics[metric]??=[]
  series.push(row[field])
  m[metric]=median(series)
 }
 report({step,m})
}
async function seed(name,count,width,index){
 const path=await create()
 const dialogue=['cards','dialogue'].includes(name)
 const long=['thin','wide','split'].includes(name)
 const batches=long?(small?2:16):1
 const expected=dialogue?await seedDialogue({orx,path,agent,count,width,index,report,idle,permissions:name==='cards'}):[]
 const offset=statSync(orx.log).size
 let commands=0
 for(let batch=1;batch<=batches;batch++){
  const until=dialogue?0:name==='split'?count*batch/batches:batch===batches?count:0
  assert(Number.isInteger(until))
  while(commands<until){
   const i=++commands
   await orx.api(path+'/shell',{command:"printf '%0"+width+"d' "+i})
   if(i%32===0||i===count)report({step:index*count+i})
  }
  const text=batch===batches?'Initial trial.':'Checkpoint '+batch+'.'
  agent.script(text,[{say:reply}])
  await orx.api(path+'/message',{text})
  await idle(path)
 }
 const sizes=await trace(offset,'STORED_INPUT '+path.slice(root.length)+' ',batches)
 assert.equal(sizes.length,batches)
 if(long){
  assert.equal(sizes.filter(x=>x>Math.max(64,width*count/batches)).length,name==='split'?batches:1)
  assert(Math.max(...sizes)>width*count/(name==='split'?batches:1))
 }
 const {activeLeafId,harness,nativeConfiguration}=await idle(path)
 assert(harness.startsWith('acp:')&&nativeConfiguration.sessionId)
 const {messages}=await orx.api(path+'/messages')
 const initial=count+2*batches
 assert.equal(messages.length,initial)
 assert.equal(messages.at(-1).id,activeLeafId)
 assert.equal(messages.at(-1).role,'assistant')
 assert(JSON.stringify(messages.at(-1).parts).includes(reply))
 const bytes=Buffer.byteLength(JSON.stringify(messages))
 assert(bytes>(dialogue?count/2:count)*width)
 checkCards(messages,expected)
 const totalInput=sizes.reduce((a,b)=>a+b,0),maxInput=Math.max(...sizes)
 console.log('SEED',JSON.stringify({name,index,count,width,bytes,cards:expected.length,sizes,initial,totalInput,maxInput}))
 return {path,native:nativeConfiguration.sessionId,index,refs:[],expected,initial,totalInput,maxInput,bytes}
}
async function visit(fixture,name,key,j,previous){
 const {path,native,index}=fixture
 const mode=previous?'warm':'cold'
 const id=path.slice(root.length)
 const token=[name,key,j,mode].join('-')
 const text='Collect '+(['split','wide','thin'].includes(name)?'history':name)+' '+j+' '+mode+'.'
 const off=statSync(orx.log).size,agentOff=statSync(orx.agentLog).size
 const ask=name==='cards'&&mode==='warm'
 agent.script(text,[{hold:token},...(ask?[{permission:text}]:[]),{say:reply}])
 const sent=clock()
 const submission=orx.api(path+'/message',{text})
 const ack=agent.reached(token).then(()=>clock())
 let confirmed
 try{
  const result=await Promise.race([Promise.all([submission,ack]),delay(45000,null,{ref:false}).then(()=>{throw Error('timeout '+token)})])
  confirmed=result[1]
 }finally{agent.release(token)}
 const resolved=ask?await answer(orx,path,text,j%2===0):undefined
 if(resolved)fixture.expected.push(resolved)
 const state=await idle(path)
 const finish=(clock()-sent)/1e6
 assert(state.nativeConfiguration.models)
 assert.equal(state.nativeModels[0].id,'e2e')
 const scans=await trace(off,'CLEAN '+id+' ',2)
 const server=since(orx.log,off),log=since(orx.agentLog,agentOff)
 const timing=timeline(server,log,{id,text,native,sent,confirmed,previous})
 assert.equal(timing.reused,!!previous)
 const prefix=timing.pid+' ← '+(origin+BigInt(timing.loaded))+' '
 const requests=log.filter(s=>s.startsWith(prefix)&&s.includes('session/'))
  .map(s=>JSON.parse(s.slice(s.indexOf('{'))))
 assert(!requests.some(p=>p.method==='session/new'))
 assert.deepEqual(requests.filter(p=>p.method==='session/load').map(p=>p.params.sessionId),previous?[]:[native])
 const prompts=requests.filter(p=>p.method==='session/prompt')
 assert.equal(prompts.length,1)
 assert.equal(prompts[0].params.sessionId,native)
 const input=prompts[0].params.prompt
 const ref=input[0].text.split('\n')[0]
 assert.match(ref,/^msg_[0-9a-f]{8}$/)
 assert.deepEqual(input,[{type:'text',text:ref+'\n'+text}])
 fixture.refs.push(ref)
 const digest=hash(text)
 async function single(label){
  const rows=await trace(off,label+' '+id+' ')
  assert.equal(rows.length,1,label)
  return rows[0]
 }
 const [before,after]=await single('BOOK')
 const files=await single('FILES'),admit=await single('ADMIT')
 assert(timing.submit<=admit[0]&&admit.at(-1)<=timing.released)
 assert(before<=files[0]&&files.at(-1)<=after)
 const dbStart=await single('DB_START'),dbLaunch=await single('DB_LAUNCH'),dbClient=await single('DB_CLIENT')
 const delta=(a,b)=>b.map((v,i)=>v-a[i])
 const dbBefore=delta(dbStart,dbLaunch),dbAfter=delta(dbLaunch,dbClient)
 assert([...dbBefore,...dbAfter].every(n=>Number.isSafeInteger(n)&&n>=0))
 const [queries,sqlNs,fullTurns,inputBytes]=delta(dbStart,dbClient)
 const replies=server.filter(s=>s.startsWith('REPLIES '+id+' ')).map(s=>JSON.parse(s.slice(('REPLIES '+id+' ').length)))
 const elapsed=rows=>rows.reduce((ms,[a,b])=>ms+(b-a)/1e6,0)
 const position=replies.filter(([, , ,switching])=>!switching)
 const display=replies.filter(([, , ,switching])=>switching)
 const inStage=(rows,i)=>rows.filter(([a,b])=>a>=admit[i]&&b<=admit[i+1])
 for(const [a,b,count,switching,narrow] of replies){
  assert(a<=b&&count>=0)
  assert.equal(typeof switching,'boolean')
  if(narrow)assert.equal(key,'next')
 }
 const checkMs=elapsed(inStage(position,2))
 const announceCheckMs=elapsed(inStage(display,6))
 const switchMs=elapsed(display)
 const preparedBytes=await single('STORED_INPUT')
 assert.equal(preparedBytes,Buffer.byteLength(input[0].text))
 const breakdown={
  dbBefore,dbAfter,queries,sqlMs:sqlNs/1e6,fullTurns,inputBytes,replies,checkMs,announceCheckMs,switchMs,preparedBytes,
  ...durations(files,['checkout','render','lockWait','playbook','install','exclude']),
  ...durations([timing.submit,...admit,timing.released],['prepare','session','input','context','reserve','appendCommit','touch','announce','launch']),
  lockHold:(files.at(-1)-files[3])/1e6,files,admit
 }
 const [start,end,getStart,getEnd]=await single('CLIENT')
 const [preSkills,postSkills]=await single('SKILLS')
 assert(before<=after&&after<=start&&end<=getStart&&getStart<=preSkills&&postSkills<=getEnd&&getEnd<=timing.received)
 assert.equal(scans.length,2)
 const [[began,loaded,done,count],[dropStart,,dropDone,dropCount]]=scans
 assert(start<=began&&began<=loaded&&loaded<=done&&done<=end&&timing.received<=dropStart)
 for(const scan of scans){
  assert.equal(scan[4],0)
  assert.equal(scan[5],Number(key==='next'))
  assert(scan[3]>0)
 }
 const rss=small?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
 return {name,key,j,index,mode,...timing,...breakdown,book:(after-before)/1e6,stale:(end-start)/1e6,
  loadRows:(loaded-began)/1e6,count,get:(getEnd-getStart)/1e6,skills:(postSkills-preSkills)/1e6,
  drop:(dropDone-dropStart)/1e6,dropCount,answerMs:resolved?.ms,finish,rss,digest,ref,bytes:Buffer.byteLength(JSON.stringify(input))}
}
async function compare(cases){
 for(const c of cases){
  const {name,count,width}=c
  report({phase:'fill_'+name,step:0,of:count*2,unit:'messages'})
  c.sessions=[await seed(name,count,width,0),await seed(name,count,width,1)]
 }
 const wide=cases.find(c=>c.name==='wide').sessions
 const split=cases.find(c=>c.name==='split').sessions
 for(const [i,a] of wide.entries()){
  const b=split[i]
  assert.equal(a.initial,b.initial)
  assert(Math.abs(a.bytes-b.bytes)/a.bytes<0.01)
  assert(Math.abs(a.totalInput-b.totalInput)/a.totalInput<0.01)
  assert(a.maxInput/b.maxInput>(small?1.8:15))
 }
 report({phase:'measure',step:0,of:totalTurns,unit:'turns'})
 let step=0
 for(let j=0;j<rounds;j++)for(const {name,sessions} of histories(j,cases)){
  const digests={}
  for(const key of arms(j+Math.floor(j/6))){
   const index=(Math.floor(j/2)+Number(key==='next'))%2
   console.log('BEGIN',name,j,key,index)
   await orx.restart('SIGTERM',{binary:paths[key]})
   let previous
   for(const mode of ['cold','warm']){
    const row=await visit(sessions[index],name,key,j,previous)
    assert.equal(row.mode,mode)
    digests[mode]??=row.digest
    assert.equal(row.digest,digests[mode])
    record(++step,row)
    previous=row
   }
  }
 }
 assert.equal(step,totalTurns)
 for(const {sessions} of cases)for(const {path,refs,expected,initial} of sessions){
  const {messages}=await orx.api(path+'/messages')
  assert.equal(messages.length,initial+4*rounds)
  assert.deepEqual(messages.slice(initial).filter(m=>m.role==='user').map(m=>m.id.slice(0,12)),refs)
  checkCards(messages,expected)
  const responses=messages.slice(initial-2).filter(m=>m.role==='assistant')
  assert.equal(responses.length,1+2*rounds)
  for(const m of responses)assert(JSON.stringify(m.parts).includes(reply))
 }
}
try{
 const hashes=Object.values(paths).map(path=>hash(readFileSync(path)))
 assert.equal(new Set(hashes).size,2)
 console.log('BINARIES',...hashes)
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1',ORX_BENCH_ORIGIN:String(origin)}})
 await orx.onboard()
 project=await orx.createProject('prompts')
 await compare([
  {name:'short',count:small?1:16,width:8},
  {name:'cards',count:small?8:256,width:15000},
  {name:'dialogue',count:small?8:256,width:15000},
  {name:'thin',count:small?4:4096,width:8},
  {name:'wide',count:small?4:4096,width:15000},
  {name:'split',count:small?4:4096,width:15000}
 ])
 report({phase:'pair',step:0,of:rounds*2,unit:'pairs'})
 const dual=await Promise.all(['left','right'].map(name=>seed(name,0,0,0)))
 let pair=0
 for(let j=0;j<rounds;j++)for(const key of arms(j)){
  await orx.restart('SIGTERM',{binary:paths[key]})
  const warm=[]
  for(const i of order(j,[0,1]))warm[i]=await visit(dual[i],i?'right':'left',key,j)
  const rows=await Promise.all(order(j,[0,1]).map(i=>visit(dual[i],i?'right':'left',key,j,warm[i])))
  const wall=(Math.max(...rows.map(r=>r.received))-Math.min(...rows.map(r=>r.sent)))/1e6
  assert(rows.every(r=>r.reused)&&rows[0].pid!==rows[1].pid)
  const overlap=(Math.min(...rows.map(r=>r.files.at(-1)))-Math.max(...rows.map(r=>r.files[0])))/1e6
  console.log('PAIR',JSON.stringify({key,j,wall,overlap,rows}))
  report({step:++pair})
 }
 for(const {path,refs} of dual){
  const {messages}=await orx.api(path+'/messages')
  assert.deepEqual(messages.slice(2).filter(m=>m.role==='user').map(m=>m.id.slice(0,12)),refs)
  for(const m of messages.filter(m=>m.role==='assistant'))assert(JSON.stringify(m.parts).includes(reply))
 }
 report({phase:'race',step:0,of:2,unit:'checks'})
 for(const [i,key] of ['current','next'].entries()){
  await orx.restart('SIGTERM',{binary:paths[key]})
  await interrupted({orx,path:await create(),agent,idle,since,key})
  await race({orx,path:await create(),agent,idle,since,key})
  report({step:i+1})
 }
 assert.deepEqual(agent.finish(),[])
 console.log(small?'SMOKE_VERIFIED':'PROMPT_VERIFIED',rounds)
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
