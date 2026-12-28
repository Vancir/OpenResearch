import {outputTimes,writeCounters} from './output.mjs'
import {waitForWarmAgent,peerReads} from './agentProbe.mjs'
import {schedule,fixture,checkReply,variants} from './fixtures.mjs'
import {watchReply} from './viewport.mjs'
import {availableParallelism,loadavg} from 'node:os'
import {execFileSync} from 'node:child_process'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
process.env.TEST_PARALLEL_INDEX='31'
const bin=label=>join(process.env.P4_CACHE,label,'orx')
process.env.ORX_E2E_BINARY=bin('immediate')
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startPageProxy}=await import(resolve('e2e/src/page-proxy.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const {remotePid}=await import(resolve('e2e/src/machines.ts'))
const hz=Number(execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'}))
assert(hz>0)
const cpu=pid=>{
 const stat=readFileSync('/proc/'+pid+'/stat','utf8')
 const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ')
 return (Number(fields[11])+Number(fields[12]))*1000/hz
}
const blocks=Number(process.env.P4_BLOCKS)
assert.equal(blocks,6)
const assets=resolve(process.env.P4_VARIANTS)
const samples=schedule(blocks)
const report=data=>console.log('::orx:: '+JSON.stringify(data))
let prepared=0
async function prepare(label,step,operation){
 const start=performance.now()
 console.log('SETUP',label,step,'load',loadavg()[0])
 try{
  const result=await operation()
  console.log('READY',label,step,Math.round(performance.now()-start),'ms')
  report({phase:'setup',step:++prepared,of:7,unit:'checks'})
  return result
 }catch(error){
  console.error('SETUP FAILED',label,step,'load',loadavg()[0])
  throw error
 }
}
const cores=availableParallelism()
const perCore=()=>loadavg()[0]/cores
async function checkLoad(){
 const start=performance.now()
 while(perCore()>3){
  if(performance.now()-start>=240000)throw Error('Host remained overloaded before measurement')
  console.log('LOAD',loadavg()[0],'on',cores,'logical CPUs')
  await delay(10000)
 }
}
await prepare('host','initial load',checkLoad)
const agent=await startAgentScripts(), outside=await startOutside(), browser=await chromium.launch()
let verified=0,visible=0
console.log('BROWSER',browser.version())
const watch=setTimeout(()=>{throw Error('timeout')},3600000)
async function bounded(name,promise){
 let timer
 try{
  return await Promise.race([promise,new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error('Timeout at '+name)),60000)
  })])
 }finally{
  clearTimeout(timer)
 }
}
async function sample({orx,projectId,home,id,prefix},index,{block,shape,label,n,size,pace}){
 const traffic=()=>{
  let up=0,down=0
  for(const line of readFileSync(join(home,'tunnel-bytes'),'utf8').trim().split('\n')){
   const [d,u]=line.split(' ').map(Number)
   up+=u
   down+=d
  }
  return {up,down}
 }
 console.log('START',index,shape,label)
 const {session}=await orx.api(prefix+'/api/chat/sessions',{projectId})
 const url=prefix+'/api/chat/sessions/'+session.id
 const token='Probe '+String(index).padStart(3,'0')+' '+n+' '+size
 const gate=j=>token+' chunk '+j
 const {chunks,target,expected,prelude}=fixture(shape,n,size)
 const full=chunks.join('')
 assert.equal(Buffer.byteLength(full),n*size)
 const sourceHash=createHash('sha256').update(full).digest('hex')
 console.log('INPUT',index,shape,label,sourceHash,createHash('sha256').update(JSON.stringify(prelude)).digest('hex'),chunks.filter(chunk=>chunk.endsWith(' ')).length)
 const steps=chunks.flatMap((say,i)=>pace && i?[{hold:gate(i)},{say}]:[{say}])
 agent.script(token,[{hold:gate(0)},...prelude,...steps])
 const page=await browser.newPage()
 page.setDefaultTimeout(45000)

 const errors=[]
 const pagePath='/projects/'+projectId+'/tasks/'+session.id+'?machine='+id
 const {ui:variant,service}=variants[label]
 const root=join(assets,variant)
 await page.addInitScript(({id,sessionId})=>{
  const send=WebSocket.prototype.send
  window.requestsForParts=[]
  WebSocket.prototype.send=function(data){
   if(typeof data==='string' && new URL(this.url).pathname==='/api/events/ws'){
    const msg=JSON.parse(data)
     if(window.sentGets && msg.type==='request' && msg.method==='GET'){
      window.sentGets.push([performance.now(),msg.path.split('?')[0]])
     }
    if(msg.type==='subscribe' && msg.machine===id){
     window.requestsForParts.push(Boolean(msg.prefixParts))
     this.addEventListener('message',({data})=>{
      const marks=window.measure
      if(!marks || marks.received!=null || typeof data!=='string' || !data.includes('"chat.message'))return
      const at=performance.now()-marks.start
      const frame=JSON.parse(data)
      const message=frame.data?.message
      const part=message?.parts.at(-1)
      if(frame.type==='event' && frame.data?.sessionId===sessionId && message?.role==='assistant' && part?.type==='text' && part.text){
       marks.received=at
       marks.initialChars=part.text.length
      }
     },{capture:true})
    }
   }
   return send.call(this,data)
  }
 },{id,sessionId:session.id})
 const modules=new Set()
 const mime={js:'text/javascript',css:'text/css',html:'text/html',woff2:'font/woff2',svg:'image/svg+xml',png:'image/png'}
 const files=createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname
  const file=path.startsWith('/projects/')?'index.html':path.slice(1)
  if(!/^(assets\/[a-zA-Z0-9_.-]+|index\.html|favicon\.svg|update-overlay\.js)$/.test(file)||file.includes('..'))return res.writeHead(404).end()
  try {
   const data=readFileSync(join(root,file))
   if(file.endsWith('.js'))modules.add(file)
   res.writeHead(200,{'Content-Type':mime[file.split('.').at(-1)]??'application/octet-stream'}).end(data)
  } catch(e) {
   errors.push(String(e))
   res.writeHead(500).end()
  }
 })
 await new Promise((resolve,reject)=>files.once('error',reject).listen(0,'127.0.0.1',resolve))
 const reads=peerReads(prefix,url)
 const proxy=await startPageProxy(orx.url,{assets:'http://127.0.0.1:'+files.address().port,onGet:reads.onGet})
 const checkTransport=()=>{
  assert.equal(proxy.openSockets(),1,'event socket')
  assert.deepEqual(proxy.upgrades,['/api/events/ws'])
  assert.deepEqual(proxy.streams,[],'unexpected EventSource fallback')
 }
 page.on('pageerror',err=>errors.push(String(err)))
 try {
  const navigating=performance.now()
  await page.goto(proxy.url+pagePath)
  await page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/}).waitFor()
  const composerWait=performance.now()-navigating
  const app=[...modules].find(file=>file.startsWith('assets/AppRoot-'))
  assert(app,'Missing application bundle')
  const hash=createHash('sha256').update(readFileSync(join(root,app))).digest('hex')
  const pin=readFileSync(join(assets,'variants.sha256'),'utf8')
  assert(pin.split('\n').includes(hash+'  '+variant+'/'+app),'unrecognized UI build')
  console.log('BUNDLE',label,app,hash)
  await delay(150)
  await page.waitForFunction(()=>document.visibilityState==='visible')
  const ready='Ready '+index
  const warm='Warm up '+index
  agent.script(warm,[{say:ready},{hold:warm},{say:' for measurement.'}])
  const firstSubmit=performance.now()
  const firstGate=agent.reached(warm).then(()=>performance.now()-firstSubmit)
  await orx.api(url+'/message',{text:warm})
  await bounded('warm-agent',waitForWarmAgent(orx,url,firstGate))
  const newSessionAgent=await firstGate
  assert(composerWait>0 && newSessionAgent>0)
  await page.getByText(ready,{exact:true}).waitFor()
  agent.release(warm)
  await page.getByText(ready+' for measurement.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
  checkTransport()
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const counters=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]))
  const pid=remotePid(home,'host')
  const before=await counters()
  const writes=writeCounters(pid)
  const remoteStart=cpu(pid)
  const localStart=cpu(orx.pid())
  const loadStart=perCore()
  const initial=traffic()
  const sendTime=await page.evaluate(()=>{
   window.sentGets=[]
   return performance.now()
  })
  reads.start()
  const sentAt=performance.now()
  const sentWall=Date.now()
  await orx.api(url+'/message',{text:token})
  await bounded('first chunk',agent.reached(gate(0)))
  const startRequest=process.hrtime.bigint()
  const start=await page.evaluate(watchReply,target)
  const afterMarker=process.hrtime.bigint()
  const t=performance.now()
  const markerRTT=Number(afterMarker-startRequest)/1e6
  const startup=start-sendTime
  for(let i=0;i<(pace?n:1);i++){
   if(i)await bounded(gate(i),agent.reached(gate(i)))
   agent.release(gate(i))
   if(pace && i<n-1)await delay(pace)
  }
  const emit=performance.now()-t

  console.log('RELEASED',index,n,emit)
  const drain=setInterval(()=>console.log('DRAIN',index,traffic().down-initial.down,'bytes after',Math.round(performance.now()-t-emit),'ms'),30000)
  try{
   await page.waitForFunction(()=>window.measure.finished,null,{timeout:180000})
  }finally{
   clearInterval(drain)
  }
  const after=await counters()
  const layoutMs=(after.LayoutDuration-before.LayoutDuration)*1000
  const scriptMs=(after.ScriptDuration-before.ScriptDuration)*1000
  assert(layoutMs>=0 && scriptMs>=0)
  const marks=await page.evaluate(()=>window.measure)
  assert(!marks.regressed,'reply shrank')
  assert(await page.evaluate(checkReply,expected),'rendered text or format')
  await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden',timeout:30000})
  assert(await page.evaluate(checkReply,expected),'final text or format')
  assert.deepEqual(await page.evaluate(()=>window.requestsForParts),[true])
  const finalized=await page.evaluate(()=> {
   const root=[...document.querySelectorAll('.chat-thread p')].findLast(node=>node.textContent.startsWith('00000 '))?.closest('.md')
   return !!root && !root.hasAttribute('data-streaming')
  })
  assert(finalized,'prediction still active')
  const finalScriptMs=((await counters()).ScriptDuration-before.ScriptDuration)*1000
  assert(finalScriptMs>=scriptMs)
  const io=writeCounters(pid)
  for(const k of Object.keys(io)){
   io[k]-=writes[k]
   assert(io[k]>=0,'remote process IO counter reset')
  }
  const remoteCpu=cpu(pid)-remoteStart
  const localCpu=cpu(orx.pid())-localStart
  assert(remoteCpu>=0 && localCpu>=0)
  await delay(150)
  checkTransport()
  const final=traffic()
  const stopAt=reads.endTime()
  const sentGets=await page.evaluate(()=>{
   const gets=window.sentGets
   delete window.sentGets
   return gets
  })
  const requests=reads.stop(stopAt,sentGets,sendTime)
  const down=final.down-initial.down,up=final.up-initial.up
  assert(down>0 && up>0)
  const {messages}=await orx.api(url+'/history')
  const historyConfirmed=performance.now()-sentAt
  assert(messages.at(-1).completedAt!=null,'stored completion')
  const serverCompleted=messages.at(-1).completedAt-sentWall
  assert(Number.isSafeInteger(serverCompleted) && serverCompleted>=0 && serverCompleted<=Date.now()-sentWall,'completion clock')
  const stored=messages.at(-1).parts
  if(prelude.length){
   assert.deepEqual(stored.map(p=>p.type),['reasoning','tool','text'])
   assert.equal(stored[0].text,prelude[0].think)
   assert.equal(stored[1].state.status,'completed')
   assert(JSON.stringify(stored[1]).includes(prelude[1].plan))
  }else assert.deepEqual(stored.map(p=>p.type),['text'])
  assert(stored.at(-1).text===full,'stored reply')
  assert.deepEqual(errors,[])
  const sendToLast=startup+marks.last
  const gaps=marks.gaps.sort((a,b)=>a-b)
  const timing={block,shape,label,service,ui:variant,index,n,size,pace,remoteCpu,localCpu,serverCompleted,sendToFirst:startup+marks.first,startup,sendToLast,down,up,loadStart,layoutMs,scriptMs,replacements:marks.replacements,markerRTT,updates:gaps.length+1,correct:1}
  if(gaps.length)timing.p95gap=gaps[Math.ceil(gaps.length*.95)-1]

  const {stable,longTasks,blocked,longest}=marks
  const {received,committed,seen,initialChars}=marks
  assert(received>=0 && committed>=received && seen>=committed && initialChars>0,'missing or out-of-order browser observation')
  Object.assign(timing,{finalScriptMs,sendToSocket:startup+received,sendToCommit:startup+committed,sendToSeen:startup+seen,
   socketToCommit:committed-received,commitToSeen:seen-committed,initialChars})
  const {peerGets,activityGets,historyGets}=requests
  Object.assign(timing,io,{peerGets,activityGets,historyGets,historyConfirmed})
  Object.assign(timing,outputTimes(orx.agentLog,index,n,startRequest,afterMarker,stable))
  Object.assign(timing,{stableVisible:Number(stable!=null),longTasks,blocked,longest})
  if(stable!=null)Object.assign(timing,{sendToStable:startup+stable})
  timing.toFirstUpper=marks.first-timing.firstQueued
  timing.toLastUpper=marks.last-timing.lastQueued
  if(stable!=null){
   timing.finalFrames=stable-marks.last
   visible++
  }
  assert(Object.keys(timing).length<=60)
  report({row:'render',m:timing})
  report({step:++verified,m:{verified,visible}})
  report({phase:'measure',step:verified,of:samples.length,unit:'replies'})
 }catch(error){
  console.error('FAILED',index,label,shape,String(error),errors)
  throw error
 }finally{
  await page.close()
  await proxy.close()
  files.closeAllConnections()
  await new Promise(resolve=>files.close(resolve))
 }
}
const servers=[]
const environments=new Map()
try{
 for(const [label,{service,ui}] of Object.entries(variants)){
  if(environments.has(service))continue
  const binary=bin(service)
  console.log('PAIR',label,service,ui)
  const orx=await prepare(label,'server',()=>startOrx({agent,outside,binary,env:{ORX_TEST_SPEEDUP:'1'}}))
  servers.push(orx)
  await prepare(label,'onboard',()=>orx.onboard())
  const host='integrated-'+label.toLowerCase(),home=orx.addRemote(host,{binary})
  const peer=await prepare(label,'connect',async()=>{
   const connection=await orx.connect(host)
   await connection.wait('connected')
   return connection
  })
  const prefix='/_orx/workspaces/'+peer.id
  await prepare(label,'remote onboard',()=>orx.onboard(prefix))
  const {project}=await prepare(label,'project',()=>orx.api(prefix+'/api/projects',{name:'P4',path:join(home,'projects','p4'),createFolder:true,requireNewFolder:true,initializeGit:true}))
  environments.set(service,{orx,projectId:project.id,home,id:peer.id,prefix})
 }
 await prepare('host','measurement load',checkLoad)
 report({phase:'measure',step:0,of:samples.length,unit:'replies'})
 for(const [index,visit] of samples.entries()){
  await sample(environments.get(variants[visit.label].service),index,visit)
 }
 assert.deepEqual(agent.finish(),[])
 assert.equal(verified,samples.length)
 assert.equal(visible,samples.length,"expected every final glyph to stay visible")
}finally{
 console.log('CLOSING',servers.length,'environments')
 try{
  await Promise.all(servers.map(server=>server.close()))
 }finally{
  clearTimeout(watch)
  await browser.close()
  await outside.close()
  await agent.close()
 }
}
