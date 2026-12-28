import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
process.env.TEST_PARALLEL_INDEX='31'
const bin=label=>join(process.env.P4_CACHE,label,'orx')
process.env.ORX_E2E_BINARY=bin('candidate')
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(), outside=await startOutside(), browser=await chromium.launch()
const smoke=!!process.env.P4_SMOKE
const labels=smoke?['candidate']:['candidate','base','base','candidate']
const visits=smoke?[[8,1024,true],[8,1024,false]]:[[24,2048,true],[320,1024,true],[320,1024,false],[24,2048,true]]
const report=data=>console.log('::orx:: '+JSON.stringify(data))
let verified=0
report({phase:'setup',step:1,of:1,unit:'environments'})
report({phase:'measure',step:0,of:labels.length*visits.length,unit:'replies'})
const watch=setTimeout(()=>{throw Error('timeout')},900000)
async function until(test,label,attempts=1000) {
 for(let i=0;i<attempts;i++){
  if(await test())return
  await delay(30)
 }
 throw Error(label)
}
async function sample(orx,peer,projectId,label,index,n,size,observed){
 const {prefix,id,home}=peer
 const traffic=()=>{
  let up=0,down=0
  for(const line of readFileSync(join(home,'tunnel-bytes'),'utf8').trim().split('\n')){
   const [d,u]=line.split(' ').map(Number)
   up+=u;down+=d
  }
  return {up,down}
 }
 const {session}=await orx.api(prefix+'/api/chat/sessions',{projectId})
 const url=prefix+'/api/chat/sessions/'+session.id
 const token='Probe '+label+' '+index+' '+n+' '+size
 const gate=j=>token+' chunk '+j
 const chunks=Array.from({length:n},(_,i)=>String(i).padStart(5,'0')+' '+'abcdefg '.repeat(size/8-1)+'yz')
 const full=chunks.join('')
 assert.equal(full.length,n*size)
 agent.script(token,chunks.flatMap((say,i)=>[{hold:gate(i)},{say}]))
 const page=await browser.newPage()
 const errors=[]
 let active=false,activity=0,connections=0,bytes=0,appends=0,count=0,body='',done=false,ready=false,subscription
 const request=path=>{if(active&&path?.split('?')[0].endsWith('/api/projects/activity'))activity++}
 page.on('request',r=>request(r.url()))
 page.on('pageerror',err=>errors.push(String(err)))
 if(observed)page.on('websocket',ws=>{
  if(!ws.url().endsWith('/api/events/ws'))return
  ws.on('framesent',({payload})=>{
   const f=JSON.parse(payload.toString())
   if(f.type==='request')request(f.path)
   if(f.type==='subscribe'&&f.machine===id)subscription=f.id
  })
  ws.on('framereceived',({payload})=>{
   if(typeof payload!=='string')return
   const f=JSON.parse(payload)
   if(f.id!==subscription)return
   if(f.type==='ready'){ready=true;connections++}
   if(f.type==='down'||f.event==='resync.required')errors.push('resync')
   if(!['chat.message','chat.message.append'].includes(f.event))return
   const {sessionId,message}=f.data
   if(sessionId!==session.id||message.role!=='assistant')return
   const append=f.event==='chat.message.append'
   const next=(append?body:'')+message.parts.map(p=>p.text??'').join('')
   if(!next.startsWith(body)||!full.startsWith(next))errors.push('invalid prefix')
   body=next;count++;bytes+=Buffer.byteLength(payload)
   if(append)appends++
   if(message.completedAt!=null)done=performance.now()
  })
 })
 try {
  await page.goto(orx.url+'/projects/'+projectId+'/tasks/'+session.id+'?machine='+id)
  if(observed)await until(()=>ready,'remote ready')
  await page.waitForSelector('.chat-thread, [contenteditable=true], textarea')
  await delay(150)
  const before=traffic()
  active=true
  const sendTime=await page.evaluate(()=>performance.now())
  await orx.api(url+'/message',{text:token})
  await agent.reached(gate(0))
  const startRequest=performance.now()
  const start=await page.evaluate(length=>{
   const marks=window.measure={start:performance.now(),first:0,last:0,gaps:[]}
   let prior=0,previousLength=0
   const tick=()=>{
    const p=[...document.querySelectorAll('.chat-thread p')].find(p=>p.textContent.startsWith('00000 '))
    const bytes=p?.textContent.length
    if(bytes&&bytes!==previousLength){
     const at=performance.now()-marks.start
     if(!marks.first)marks.first=at
     if(prior)marks.gaps.push(at-prior)
     prior=at
     previousLength=bytes
    }
    if(bytes===length)marks.last=prior
    else requestAnimationFrame(tick)
   }
   requestAnimationFrame(tick)
   return marks.start
  },full.length)
  const t=performance.now()
  const markerRTT=t-startRequest
  const startup=start-sendTime
  for(let i=0;i<n;i++){
   if(i)await agent.reached(gate(i))
   agent.release(gate(i))
   if(i<n-1)await delay(10)
  }
  const emit=performance.now()-t
  const progress=()=>({label,index,n,size,count,bytes,appends,connections,emit,body:body.length,done,errors:errors.slice(0,4)})
  console.log('EMITTED',JSON.stringify(progress()))
  try {
   if(observed)await until(()=>done,'completion',4000)
   await page.waitForFunction(()=>window.measure.last>0,null,{timeout:observed?30000:120000})
  }catch(error){
   console.log('TIMEOUT',JSON.stringify(progress()))
   const {messages}=await orx.api(url+'/history')
   const last=messages.at(-1)
   console.log('STORED',JSON.stringify({role:last.role,completed:last.completedAt!=null,bytes:last.parts.map(p=>p.text?.length),equal:last.parts.map(p=>p.text??'').join('')===full}))
   console.log('DOM',JSON.stringify(await page.evaluate(()=>window.measure)))
   throw error
  }
  if(observed)assert.equal(body===full,true,'complete wire text')
  const marks=await page.evaluate(full=>({...window.measure,correct:[...document.querySelectorAll('.chat-thread p')].some(p=>p.textContent===full)}),full)
  assert(marks.correct)
  await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden',timeout:30000})
  active=false
  await delay(150)
  const after=traffic()
  const down=after.down-before.down,up=after.up-before.up
  assert(down>0&&up>0)
  const {messages}=await orx.api(url+'/history')
  assert(messages.at(-1).completedAt!=null,'stored completion')
  assert.equal(messages.at(-1).parts.map(p=>p.text??'').join('')===full,true,'stored reply')
  assert.deepEqual(errors,[])
  if(observed)assert(label==='base'?appends===0:appends>0)
  const sendToLast=startup+marks.last
  const gaps=marks.gaps.sort((a,b)=>a-b)
  const tail=marks.last-emit
  const timing={label,index,n,size,first:marks.first,last:marks.last,startup,sendToLast,down,up,emit,tail,markerRTT,updates:gaps.length+1,correct:1}
  if(gaps.length)timing.p95gap=gaps[Math.ceil(gaps.length*.95)-1]
  report({row:observed?'remote':'unobserved',m:observed?{...timing,bytes,count,appends,activity,received:done-t}:timing})
  report({step:++verified,m:{verified}})
 }finally{await page.close()}
}
try{
 const failures=[]
 for(const [i,label] of labels.entries()){
  const orx=await startOrx({agent,outside,binary:bin(label),env:{ORX_TEST_SPEEDUP:'1'}})
  try{
   await orx.onboard()
   const host='p4-'+i,home=orx.addRemote(host,{binary:bin(label)})
   await orx.api('/api/remote/hosts',{command:host,keepMatched:false})
   const {id}=await orx.api('/api/remote/sessions',{host})
   await until(async()=>(await orx.api('/api/remote/sessions/'+id)).status==='connected','connect')
   const prefix='/_orx/workspaces/'+id
   await orx.onboard(prefix)
   const {project}=await orx.api(prefix+'/api/projects',{name:'P4',path:join(home,'projects','p4'),createFolder:true,requireNewFolder:true,initializeGit:true})
   for(const [visit,[n,size,watchFrames]] of visits.entries()){
    const observed=!smoke&&n===320&&i>=2?!watchFrames:watchFrames
    await sample(orx,{prefix,id,home},project.id,label,i*visits.length+visit,n,size,observed)
   }
  }catch(e){console.log('FAIL',label,String(e).slice(0,200));failures.push(e)}finally{await orx.close()}
 }
 assert.deepEqual(agent.finish(),[])
 if(failures.length)throw new AggregateError(failures,'incomplete measurements')
 assert.equal(verified,labels.length*visits.length)
}finally{
 clearTimeout(watch)
 await browser.close()
 await outside.close()
 await agent.close()
}
