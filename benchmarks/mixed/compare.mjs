import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const small=process.argv.includes('--smoke')
const lengths=small?[4,8,12,18]:[64,962,2048,4034]
const middle=lengths[2],total=small?20:4096
const distances=small?[0,2,8]:[0,64,2048]
const order=['base','current','next']
const paths=Object.fromEntries(order.map((key,i)=>[key,resolve(small?'target/debug/'+['orx-base','orx-before-ancestor','orx'][i]:key+'/orx')]))
process.env.ORX_E2E_BINARY=paths.next
process.env.TEST_PARALLEL_INDEX='39'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const rounds=small?1:12
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
const permutations=['012','120','201','210','102','021'].map(p=>[...p].map(n=>order[n]))
const metrics={}
function measure(step,row,names){
 console.log('MIXED',JSON.stringify(row))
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
const sides=new Map()
async function idle(path){
 for(let n=0;n<1500;n++){
  const {session}=await orx.api(path)
  if(!session.busy)return session
  await delay(20)
 }
 throw Error('unfinished '+path)
}
async function freeze(path,n){
 const leaf=(await orx.api(path)).session.activeLeafId
 const ids=[]
 for(let i=0;i<rounds*3;i++){
  const {session}=await orx.api(path+'/side',{})
  assert.equal(path,root+session.sideParentSessionId)
  ids.push(session.id)
 }
 sides.set(n,{leaf,ids})
}
async function native(path,distance,confirmed){
 const {messages,activeLeafId}=await orx.api(path+'/messages')
 assert.equal(messages.length,middle+distance)
 assert.equal(messages.at(-1).id,activeLeafId)
 assert.equal(messages.at(-1-distance).id,confirmed)
 report({phase:'native'+distance,step:0,of:rounds*2,unit:'visits'})
 let digest,step=0
 for(let j=0;j<rounds;j++){
  for(const key of j%2?['next','base']:['base','next']){
   await orx.restart('SIGTERM',{binary:paths[key]})
   const check=response=>{
    assert.equal(response.session.activeLeafId,activeLeafId)
    assert.equal(response.session.nativeModels[0].id,'e2e')
    assert(response.session.nativeConfiguration.sessionId)
    const value=hash(JSON.stringify(response))
    digest??=value
    assert.equal(value,digest)
   }
   check(await orx.api(path))
   const offset=statSync(orx.log).size
   const samples=[]
   for(let i=0;i<5;i++){
    const start=performance.now()
    const response=await orx.api(path)
    samples.push(performance.now()-start)
    check(response)
   }
   let position,loaded
   if(!small){
    const records=await trace(offset,'CONFIRM '+activeLeafId+' ',5)
    assert(records.length>=5)
    for(const r of records){
     assert.equal(r.since,confirmed)
     assert.equal(r.switched,false)
     assert.equal(r.loaded,key==='base'?messages.length:distance+1)
    }
    position=median(records.map(r=>r.ns/1e6))
    loaded=records[0].loaded
   }
   measure(++step,{kind:'native',size:distance,key,j,position,loaded,detail:median(samples),samples,digest},['detail','position'])
  }
 }
}
async function compare(size,writer,messages){
 const {ids,leaf}=sides.get(size)
 assert.equal(messages[size-1].id,leaf)
 report({phase:'side'+size,step:0,of:rounds*3,unit:'visits'})
 let step=0,context,raw
 for(let j=0;j<rounds;j++){
  for(const key of permutations[j%6]){
   const id=ids[step],path=root+id
   await orx.restart('SIGTERM',{binary:paths[key]})
   assert.equal((await orx.api(path)).session.id,id)
   const text='Inspect selected messages '+size+' '+j+' '+key+'.'
   agent.script(text,[{hold:text},{say:'Inspected.'}])
   const offset=statSync(orx.log).size,agentOffset=statSync(orx.agentLog).size
   const start=performance.now()
   const send=orx.api(path+'/message',{text})
   const write=(async()=>{
    await delay(5)
    const t=performance.now()
    await orx.api(writer,{title:text},'PATCH')
    return {writeAt:t-start,write:performance.now()-t}
   })()
   const reached=agent.reached(text).then(()=>performance.now()-start)
   const [,delivery,overlap]=await Promise.race([Promise.all([send,reached,write]),delay(45000,null,{ref:false}).then(()=>{throw Error('delivery timeout '+text)})])
   const rss=small?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
   agent.release(text)
   const session=await idle(path)
   const sent=since(orx.agentLog,agentOffset).filter(s=>s.includes('session/prompt')&&s.includes(text))
     .map(s=>JSON.parse(s.slice(s.indexOf('{'))))
     .filter(r=>r.method==='session/prompt'&&r.params.sessionId===session.nativeConfiguration.sessionId)
   assert.equal(sent.length,1)
   const prompt=sent[0].params.prompt.map(p=>p.text??'').join('\n')
   const snapshots=prompt.match(/<orx-side-chat-context>[\s\S]*?<\/orx-side-chat-context>/g)??[]
   assert.equal(snapshots.length,1)
   const actual=snapshots[0]
   context??=hash(actual)
   assert.equal(hash(actual),context)
   assert(Buffer.byteLength(actual)<=8000)
   if(size===lengths[0]){
    assert(actual.includes('curve.png')&&actual.includes('Answer 0001.'))
    assert(!actual.includes('Ask '+String(size/2+1).padStart(4,'0')+'.'))
   }
   let prep,sql,decoded,rawBytes
   if(!small){
    const records=await trace(offset,'MIXPREP '+id+' ')
    assert.equal(records.length,1)
    const r=records[0]
    assert.equal(r.leaf,leaf)
    prep=r.ns/1e6
    sql=r.sql
    decoded=r.decoded
    assert.equal(decoded,key==='base'?total:size===4034?0:size)
    assert(sql>0&&prep>0&&prep<=delivery)
    rawBytes=Buffer.byteLength(r.raw)
    raw??=hash(r.raw)
    assert.equal(hash(r.raw),raw)
    if(size===4034)assert(r.raw.includes('keep paging backward')&&r.raw.includes(leaf.slice(0,12)))
    else{
     const refs=messages.slice(0,size).filter(m=>m.role==='user').map(m=>m.id.slice(0,12))
     let i=-1
     for(const ref of refs){i=r.raw.indexOf(ref,i+1);assert(i>=0,ref)}
     assert(!r.raw.includes(messages[size].id.slice(0,12)))
    }
    if(rawBytes<=8000)assert.equal(actual,r.raw)
    else{
     const pieces=actual.split('\n… [read this message by ref for the rest] …\n')
     assert.equal(pieces.length,2)
     assert(r.raw.startsWith(pieces[0])&&r.raw.endsWith(pieces[1]))
    }
   }
   measure(++step,{kind:'side',size,j,key,delivery,prep,sql,decoded,raw,rawBytes,context,rss,...overlap},['delivery','prep','sql','write'])
  }
 }
}
try{
 const hashes=order.map(k=>hash(readFileSync(paths[k])))
 assert.equal(new Set(hashes).size,3)
 console.log('BINARIES',...hashes)
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 const project=await orx.createProject('mixed')
 const create=async()=>root+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const path=await create(),writer=await create()
 const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
 const upload=await fetch(orx.url+'/api/chat/attachments?name=curve.png',{method:'POST',headers:{origin:orx.url},body:image})
 assert.equal(upload.status,200)
 const {fileName}=await upload.json()
 report({phase:'mixed',step:0,of:middle/2,unit:'turns'})
 for(let i=1;i<=middle/2;i++){
  const tag=String(i).padStart(4,'0')
  const text='Ask '+tag+'. Evaluate this result.'
  const steps=[{say:'Answer '+tag+'. '+(i<=lengths[0]/2||i%4?'Confirmed.':'Details. '.repeat(400))}]
  if(i===1||i%64===0)steps.unshift({run:'printf measured'})
  agent.script(text,steps)
  await orx.api(path+'/message',{text,...(i===1?{attachments:[{fileName,displayName:'curve.png'}]}:{})})
  await idle(path)
  if(lengths.includes(2*i))await freeze(path,2*i)
  if(i%8===0||i===middle/2)report({step:i})
 }
 const confirmed=sides.get(middle).leaf
 let n=middle
 for(const distance of distances){
  if(distance){
   report({phase:'shell'+distance,step:0,of:middle+distance-n,unit:'messages'})
   const initial=n
   while(n<middle+distance){
    await orx.api(path+'/shell',{command:"printf '%015000d' "+n})
    n++
    if(lengths.includes(n))await freeze(path,n)
    if((n-initial)%32===0||n===middle+distance)report({step:n-initial})
   }
  }
  await native(path,distance,confirmed)
 }
 const {messages}=await orx.api(path+'/messages')
 assert.equal(messages.length,total)
 for(let i=0;i<total;i++){
  assert.equal(messages[i].parentId??null,messages[i-1]?.id??null)
  assert.equal(messages[i].role,i<middle&&i%2?'assistant':'user')
 }
 const digest=hash(JSON.stringify(messages))
 console.log('TREE',JSON.stringify({digest,total,bytes:Buffer.byteLength(JSON.stringify(messages)),confirmed}))
 for(const size of lengths)await compare(size,writer,messages)
 assert.equal(hash(JSON.stringify((await orx.api(path+'/messages')).messages)),digest)
 const {session:parent}=await orx.api(path)
 assert(parent.harness.startsWith('acp:')&&parent.nativeConfiguration.sessionId)
 await orx.api(path,{harness:'codex'},'PATCH')
 await orx.api(path,{harness:parent.harness},'PATCH')
 let switched
 for(const key of order){
  await orx.restart('SIGTERM',{binary:paths[key]})
  const offset=statSync(orx.log).size
  const {session}=await orx.api(path)
  assert.equal(session.harness,parent.harness)
  assert.equal(session.nativeModels,null)
  assert.equal(session.nativeConfiguration,null)
  const result=hash(JSON.stringify(session))
  switched??=result
  assert.equal(result,switched)
  if(!small){
   const records=await trace(offset,'CONFIRM '+session.activeLeafId+' ')
   for(const r of records){
    assert(r.switched)
    assert.equal(r.since,confirmed)
   }
  }
  console.log('SWITCHED',key,result)
 }
 assert.deepEqual(agent.finish(),[])
 console.log('VERIFIED',digest)
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
