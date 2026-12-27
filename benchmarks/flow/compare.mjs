import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {cpSync,mkdtempSync,readFileSync,writeFileSync,existsSync,statSync,openSync,closeSync,readSync,rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

import {reply,watchEvents,io,checkStream,observeStream} from './stream.mjs'

const small=process.argv.includes('--smoke')
const local=process.argv.includes('--local')
assert(!local||small)
const outputOnly=process.argv.includes('--output-only')
const binary=key=>resolve(local?'target/debug':key,'orx')
process.env.ORX_E2E_BINARY=binary('next')
process.env.TEST_PARALLEL_INDEX='39'
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const harnessPath=mkdtempSync(resolve('e2e','.flow-'))
cpSync('e2e/src',harnessPath,{recursive:true})
const file=resolve(harnessPath,'fake-agent.ts')
const agentSource=readFileSync(file,'utf8')
const marker='${process.pid} ← ${line}'
assert.equal(agentSource.split(marker).length,2)
const say="if ('say' in step) update("
assert.equal(agentSource.split(say).length,2)
writeFileSync(file,agentSource.replace(say,"if ('paceMs' in step) await new Promise(done=>setTimeout(done,step.paceMs))\n      "+say).replace(marker,'${process.pid} ← ${process.hrtime.bigint()} ${line}'))
const {startOrx}=await import(resolve(harnessPath,'orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const keys=['base','middle','next']
const orders=[[0,1,2],[2,1,0],[1,2,0],[0,2,1],[1,0,2],[2,0,1]]
const runs=local?1:3,rounds=local?2:small?1:12
const median=a=>{const s=a.toSorted((x,y)=>x-y);return (s[Math.floor(s.length/2)]+s[Math.ceil(s.length/2)-1])/2}
const p95=a=>a.toSorted((x,y)=>x-y)[Math.ceil(a.length*.95)-1]
const hash=t=>createHash('sha256').update(t).digest('hex')
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
const clock=()=>Number(process.hrtime.bigint())
const route='/api/chat/sessions/'
const report=data=>console.log((small?'SMOKE ':'::orx:: ')+JSON.stringify(data))
const metrics={}
let orx,project,writer,archive,digest
async function idle(path){
 for(let i=0;i<1800;i++){
  const {session}=await orx.api(path)
  if(!session.busy)return session
  await delay(25)
 }
 throw Error('unfinished '+path)
}
const create=async()=>route+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
async function exchange(path,text,answer){
 agent.script(text,[{say:answer}])
 await orx.api(path+'/message',{text})
 return idle(path)
}
const count=small?31:512
const pages=small&&!local?3:32
const archiveSize=local?pages*10:count
let filled=0
async function fill(path,n){
 for(let i=0;i<n;i++){
  await orx.api(path+'/shell',{command:"printf '%08192d' "+i})
  if(++filled%32===0)report({step:filled})
 }
 const {messages}=await orx.api(path+'/messages')
 assert.equal(messages.length,n)
 for(let i=1;i<n;i++)assert.equal(messages[i].parentId,messages[i-1].id)
 return messages.map(m=>m.id)
}
async function historySize(path){
 const {messages}=await orx.api(path+'/messages')
 return {rows:messages.length,bytes:Buffer.byteLength(JSON.stringify(messages))}
}
async function seed(n){
 const path=await create(),id=path.slice(route.length)
 await fill(path,n)
 const last='Ready for another request.'
 const {nativeConfiguration,harness}=await exchange(path,'Prepare the session.',last)
 assert(harness.startsWith('acp:')&&nativeConfiguration.sessionId)
 return {path,id,harness,native:nativeConfiguration.sessionId,last,size:await historySize(path)}
}
function promptSince(offset,fixture,text,mode){
 const fd=openSync(orx.agentLog,'r')
 const buf=Buffer.alloc(statSync(orx.agentLog).size-offset)
 try{assert.equal(readSync(fd,buf,0,buf.length,offset),buf.length)}finally{closeSync(fd)}
 const requests=buf.toString().split('\n').filter(s=>s.includes(' ← ')&&s.includes('session/prompt')&&s.includes(text))
  .map(s=>({pid:Number(s.split(' ')[0]),received:Number(s.split(' ')[2]),packet:JSON.parse(s.slice(s.indexOf('{')))}))
  .filter(x=>x.packet.method==='session/prompt'&&x.packet.params.sessionId===fixture.native)
 assert.equal(requests.length,1)
 const [{pid,received,packet}]=requests
 const calls=buf.toString().split('\n').filter(s=>s.startsWith(pid+' ← ')&&s.includes('session/')).map(s=>JSON.parse(s.slice(s.indexOf('{'))))
 assert.deepEqual(calls.filter(c=>c.method==='session/load').map(c=>c.params.sessionId),['loaded','quiet','single','stream'].includes(mode)?[]:[fixture.native])
 assert(!calls.some(c=>c.method==='session/new'))
 const input=packet.params.prompt.map(p=>p.text??'').join('\n')
 assert(input.includes(text))
 return {pid,input,received}
}
async function prepareReader(token){
 const reader=await create(),input=resolve(orx.root,token+'.json'),output=input+'.pages'
 writeFileSync(input,JSON.stringify({...archive,pages,limit:10}))
 const command=[process.execPath,resolve(import.meta.dirname,'reader.mjs'),input,output].map(quote).join(' ')
 const title='Read archived history '+token+'.'
 agent.script(title,[{run:command},{say:'Reading complete.'}])
 await orx.api(reader+'/message',{text:title})
 for(let i=0;!existsSync(output+'.ready');i++){
  assert(i<450&& (await orx.api(reader)).session.busy,'reader failed '+token)
  await delay(35)
 }
 return {output,reader}
}
async function checkReader({reader,output}){
 await idle(reader)
 const {begin,stop,results}=JSON.parse(readFileSync(output))
 assert.equal(results.length,pages)
 assert(results.every(r=>r.rows===10))
 const checksum=hash(JSON.stringify(results.map(r=>r.hash)))
 digest??=checksum
 assert.equal(checksum,digest)
 return {begin,stop,read:(stop-begin)/1e6,read95:p95(results.map(r=>r.elapsed)),digest}
}
async function send(page,fixture,mode,j,token,events){
 const sample=events&&reply(mode,j)
 const text='Compute '+mode+' '+j+'.',answer=sample?.body??('Result for '+mode+' '+j+'.')
 agent.script(text,sample?.steps??[{say:answer}])
 const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
 await box.fill(text)
 const background=events||mode==='loaded'?await prepareReader(token):null
 const offset=statSync(orx.agentLog).size
 if(sample)await page.evaluate(observeStream,{body:answer,label:sample.label})
 else await page.evaluate(answer=>{
  window.result=null
  window.streamTrace=null
  window.addEventListener('keydown',function start(event){
   if(event.key!=='Enter'||!event.isTrusted)return
   window.removeEventListener('keydown',start,true)
   const begin=performance.now()
   let first,firstAt
   const frame=()=>{
    const seen=Array.from(document.querySelectorAll('.chat-thread p')).some(p=>{
     if(p.textContent!==answer||!p.checkVisibility())return false
     const b=p.getBoundingClientRect(),area=p.closest('.chat-thread').getBoundingClientRect()
     return b.width>0&&b.height>0&&b.top>=Math.max(0,area.top)&&b.bottom<=Math.min(innerHeight,area.bottom)
    })
    const elapsed=performance.now()-begin
    if(seen&&first!==undefined){window.result={first,firstAt,visible:elapsed};return}
    first=seen?elapsed:undefined
    firstAt=seen?Date.now():undefined
    requestAnimationFrame(frame)
   }
   requestAnimationFrame(frame)
  },true)
 },answer)
 const dispatched=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname===fixture.path+'/message',{timeout:15000}).then(()=>{
  const start=clock(),epoch=Date.now()
  if(!background)return {start}
  writeFileSync(background.output+'.go','')
  const request=clock()
  const rival=orx.api(writer,{title:token},'PATCH').then(()=>({request,ack:clock()}))
  return {start,epoch,rival}
 })
 const before=events&&io(orx.pid())
 const frameStart=events?.length
 const [{start,epoch,rival}]=await Promise.all([dispatched,box.press('Enter')])
 try{
  await page.waitForFunction(()=>window.result!==null,null,{timeout:20000})
 }catch(error){
  const frames=events?.slice(frameStart)??[]
  const dom=await page.evaluate(body=>{
   const el=document.querySelector('.chat-thread')
   const rect=p=>{const b=p?.getBoundingClientRect();return b&&[b.top,b.bottom]}
   return {trace:window.streamTrace,visibility:document.visibilityState,area:rect(el),scroll:el&&[el.scrollTop,el.scrollHeight,el.clientHeight],
    last:[...document.querySelectorAll('.chat-thread p')].slice(-4).map(p=>[p.textContent===body,p.textContent.length,rect(p),p.checkVisibility()])}
  },answer).catch(e=>({error:e.message}))
  console.log('VIEWPORT',JSON.stringify({token,mode,dom,events:frames.length}))
  const {messages}=await orx.api(fixture.path+'/history')
  const last=messages.at(-1)
  const saved=last?.parts.map(p=>p.text??'').join('')??''
  const wire=frames.filter(f=>f.message.id===last?.id)
  const reconstructed=wire.reduce((text,f)=>(f.append?text:'')+f.message.parts.map(p=>p.text??'').join(''),'')
  console.log('DELIVERY',JSON.stringify({token,mode,role:last?.role,stored:saved===answer,storedLength:saved.length,
   ws:reconstructed===answer,wsLength:reconstructed.length,appends:wire.filter(f=>f.append).length,frames:wire.length}))
  throw error
 }
 const finish=clock()
 const timing=await page.evaluate(()=>window.result)
 assert(timing.visible>=timing.first&&timing.first>0)
 assert.equal((await idle(fixture.path)).harness,fixture.harness)
 if(sample){
  const after=io(orx.pid())
  const {messages}=await orx.api(fixture.path+'/history')
  Object.assign(timing,checkStream(events,messages.at(-1),answer,timing,after,before),{chunks:sample.steps.length,hash:hash(answer)})
 }
 const {pid,input,received}=promptSince(offset,fixture,text,mode)
 assert(Number.isFinite(received)&&received<=finish)
 timing.toAgent=(received-start)/1e6
 if(mode==='return'){
  assert(input.includes('<orx-handoff>')&&input.includes(fixture.last)&&input.includes('Bridge reply '+j+'.'))
  assert.equal(input.match(/Agent switched:/g)?.length,2)
 }else assert.match(input,new RegExp('^msg_[0-9a-f]{8}\\n'+text.replaceAll('.','\\.')+'$'))
 fixture.last=answer
 if(!background)return {...timing,pid}
 const {request,ack}=await rival
 const reads=await checkReader(background)
 assert.equal((await orx.api(writer)).session.title,token)
 const firstFrame=Math.min(finish,start+(timing.firstAt-epoch)*1e6)
 const overlap=(Math.min(firstFrame,reads.stop)-Math.max(start,reads.begin))/1e6
 const titleOverlap=(Math.min(firstFrame,ack)-Math.max(start,request))/1e6
 assert(overlap>1&&titleOverlap>0,JSON.stringify({token,overlap,titleOverlap}))
 return {...timing,pid,...reads,start,firstFrame,finish,request,ack,write:(ack-request)/1e6,
  overlap,titleOverlap,beforeReceipt:Math.max(0,Math.min(received,reads.stop)-Math.max(start,reads.begin))/1e6}
}
const peak=()=>local?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
async function trial(key,j,index,fixture,kind,streaming){
 const {path,id,harness,size:startHistory}=fixture,token=[streaming?'output':'input',kind,j,key].join('-')
 console.log('BEGIN',token,index)
 await orx.restart('SIGTERM',{binary:binary(key)})
 const page=await browser.newPage({viewport:{width:1440,height:960}})
 const errors=[]
 const events=streaming&&watchEvents(page,id)
 page.on('pageerror',e=>errors.push(e.message))
 try{
  const panel=page.locator('.chat-thread')
  const document=await page.goto(orx.url+'/projects/'+project.id+'/tasks/'+id,{waitUntil:'commit'})
  assert.equal(document.status(),200)
  const expected=readFileSync(resolve(local?'ui/dist':key,'index.html'))
  assert.equal(hash(await document.body()),hash(expected))
  if(fixture.last.length>100)await panel.getByText(fixture.last.slice(0,50)).waitFor({timeout:20000})
  else await panel.getByText(fixture.last,{exact:true}).waitFor({timeout:20000})
  const cold=await send(page,fixture,'cold',j,token)
  const loadedFirst=(j+Math.floor(j/6))%2===0
  const hot={}
  if(streaming){
   for(const mode of loadedFirst?['stream','single']:['single','stream']){
    hot[mode]=await send(page,fixture,mode,j,token+'-'+mode,events)
    assert.equal(cold.pid,hot[mode].pid)
    if(key!=='next')assert.equal(hot[mode].appends,0)
    else if(mode==='stream')assert(hot[mode].appends>0,'no incremental frames')
   }
   assert.equal(hot.single.output,hot.stream.output)
   assert.deepEqual(errors,[])
   const rss=peak()
   fixture.size=await historySize(path)
   return {key,j,index,kind,startHistory,endHistory:fixture.size,streamFirst:loadedFirst,cold,...hot,rss}
  }
  for(const mode of loadedFirst?['loaded','quiet']:['quiet','loaded']){
   hot[mode]=await send(page,fixture,mode,j,token)
   assert.equal(cold.pid,hot[mode].pid)
  }
  const {quiet,loaded}=hot
  await orx.api(path,{harness:'codex'},'PATCH')
  const bridge='Bridge reply '+j+'.'
  await exchange(path,'Cross over '+j+'.',bridge)
  await panel.getByText(bridge,{exact:true}).waitFor()
  const start=clock()
  await orx.api(path,{harness},'PATCH')
  const switchMs=(clock()-start)/1e6
  const returned=await send(page,fixture,'return',j,token)
  const restored=await idle(path)
  assert.equal(restored.nativeModels[0].id,'e2e')
  assert.equal(restored.nativeConfiguration.models.currentModelId,'e2e')
  const {messages}=await orx.api(path+'/history')
  assert(JSON.stringify(messages.at(-1).parts).includes(fixture.last))
  assert.deepEqual(errors,[])
  const rss=peak()
  fixture.size=await historySize(path)
  return {key,j,index,kind,startHistory,endHistory:fixture.size,loadedFirst,cold,quiet,loaded,returned,switchMs,rss}
 }catch(error){
  console.log('FLOW_ERROR',JSON.stringify({token,errors,url:page.url(),text:await page.locator('body').innerText({timeout:2000}).then(t=>t.slice(0,300),()=>null)}))
  throw error
 }finally{await page.close()}
}
function reportRow(row,step){
 console.log(small?'CHECK_FLOW':'FLOW',JSON.stringify(row))
 const m={}
 for(const [metric,value] of Object.entries({cold:row.cold.visible,quiet:row.quiet.visible,loaded:row.loaded.visible,returned:row.returned.visible,
    title:row.loaded.write,read:row.loaded.read,read95:row.loaded.read95,switch:row.switchMs})){
  const name=[row.key,row.kind,metric].join('_')
  assert(Number.isFinite(value)&&value>=0)
  const series=metrics[name]??=[]
  series.push(value)
  m[name]=median(series)
 }
 report({step,m})
}
try{
 const cases=['short','long']
 const perPhase=runs*cases.reduce((v,k)=>v+(k==='short'?2:count),0)
 const total=archiveSize+(outputOnly?0:perPhase)
 report({phase:'seed',step:0,of:total,unit:'messages'})
 orx=await startOrx({agent,outside,binary:binary('next'),codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 project=await orx.createProject('flow')
 writer=await create()
 const history=await create()
 archive={chatId:history.slice(route.length),ids:await fill(history,archiveSize)}
 const sessions={}
 for(const kind of cases){
  sessions[kind]=[]
  if(!outputOnly){
   for(let i=0;i<runs;i++)sessions[kind].push(await seed(kind==='short'?2:count))
  }
 }
 assert.equal(filled,total)
 report({step:total})
 const visits=rounds*cases.length*runs
 let step=0
 if(!outputOnly){
  report({phase:'flow',step:0,of:visits,unit:'visits'})
  for(let j=0;j<rounds;j++)for(const kind of j%2?cases.toReversed():cases){
   const depths=[]
   for(const k of local?[2]:orders[j%6]){
    const index=(j+k)%runs
    const row=await trial(keys[k],j,index,sessions[kind][index],kind)
    depths.push(row.startHistory.rows)
    assert.equal(row.startHistory.rows,depths[0])
    reportRow(row,++step)
   }
  }
  assert.equal(step,visits)
  console.log('FLOW_VERIFIED',visits,digest)
 }
 filled=0
 report({phase:'outputseed',step:0,of:perPhase,unit:'messages'})
 for(const kind of cases){
  for(let i=0;i<runs;i++)sessions[kind][i]=await seed(kind==='short'?2:count)
 }
 assert.equal(filled,perPhase)
 report({step:perPhase})
 report({phase:'stream',step:0,of:visits,unit:'visits'})
 step=0
 for(let j=0;j<rounds;j++)for(const kind of j%2?cases.toReversed():cases){
  const samples=[]
  for(const k of local?[2]:orders[j%6]){
   const index=(j+k)%runs
   const row=await trial(keys[k],j,index,sessions[kind][index],kind,true)
   console.log(small?'CHECK_STREAM':'STREAM',JSON.stringify(row))
   samples.push(row)
   const m={}
   if(kind==='long'){
    const name=row.key+'_stream_visible',series=metrics[name]??=[]
    series.push(row.stream.visible)
    m[name]=median(series)
    if(row.key==='next'){
     const bytes=metrics.next_stream_bytes??=[]
     bytes.push(row.stream.wsBytes)
     m.next_stream_bytes=median(bytes)
    }
   }
   report({step:++step,m})
  }
  for(const row of samples){
   assert.equal(row.startHistory.rows,samples[0].startHistory.rows)
   for(const mode of ['stream','single'])assert.equal(row[mode].hash,samples[0][mode].hash)
  }
 }
 assert.equal(step,visits)
 assert.deepEqual(agent.finish(),[])
 console.log('STREAM_VERIFIED',visits,digest)
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close();rmSync(harnessPath,{recursive:true})}
}
