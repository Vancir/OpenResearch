import {schedule,fixture,checkReply} from './fixtures.mjs'
import {watchReply} from './viewport.mjs'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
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
const {startPageProxy}=await import(resolve('e2e/src/page-proxy.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(), outside=await startOutside(), browser=await chromium.launch()
const smoke=!!process.env.P4_SMOKE

const assets=resolve(process.env.P4_VARIANTS)
const samples=schedule(smoke)
const report=data=>console.log('::orx:: '+JSON.stringify(data))
let verified=0
report({phase:'setup',step:1,of:1,unit:'environments'})
report({phase:'measure',step:0,of:samples.length,unit:'replies'})
const watch=setTimeout(()=>{throw Error('timeout')},1800000)
async function until(test,label,attempts=1000) {
 for(let i=0;i<attempts;i++){
  if(await test())return
  await delay(30)
 }
 throw Error(label)
}
async function sample(orx,peer,projectId,index,{block,shape,label,n,size}){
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
 const token='Probe '+String(index).padStart(3,'0')+' '+n+' '+size
 const gate=j=>token+' chunk '+j
 const {chunks,target,expected}=fixture(shape,n,size)
 const full=chunks.join('')
 agent.script(token,chunks.flatMap((say,i)=>[{hold:gate(i)},{say}]))
 const page=await browser.newPage()

 const errors=[]
 const pagePath='/projects/'+projectId+'/tasks/'+session.id+'?machine='+id
 const root=join(assets,label)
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
 const proxy=await startPageProxy(orx.url,{assets:'http://127.0.0.1:'+files.address().port})
 const checkTransport=()=>{
  assert.equal(proxy.openSockets(),1,'event socket')
  assert.deepEqual(proxy.upgrades,['/api/events/ws'])
  assert.deepEqual(proxy.streams,[],'unexpected EventSource fallback')
 }
 page.on('pageerror',err=>errors.push(String(err)))
 try {
  await page.goto(proxy.url+pagePath)
  await page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/}).waitFor()
  const app=[...modules].find(file=>file.startsWith('assets/AppRoot-'))
  assert(app,'Missing application bundle')
  const hash=createHash('sha256').update(readFileSync(join(root,app))).digest('hex')
  const pin=readFileSync('benchmarks/frame/variants.sha256','utf8')
  assert(pin.split('\n').includes(hash+'  '+label+'/'+app),'unrecognized UI build')
  console.log('BUNDLE',label,app,hash)
  await delay(150)
  await page.waitForFunction(()=>document.visibilityState==='visible')
  const ready='Ready '+index
  const warm='Warm up '+index
  agent.script(warm,[{say:ready},{hold:warm},{say:' for measurement.'}])
  await orx.api(url+'/message',{text:warm})
  await agent.reached(warm)
  await page.getByText(ready,{exact:true}).waitFor()
  agent.release(warm)
  await page.getByText(ready+' for measurement.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
  checkTransport()
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const snapshot=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]))
  const before=traffic()
  const initial=await snapshot()
  const sendTime=await page.evaluate(()=>performance.now())
  await orx.api(url+'/message',{text:token})
  await agent.reached(gate(0))
  const startRequest=performance.now()
  const start=await page.evaluate(watchReply,target)
  const t=performance.now()
  const markerRTT=t-startRequest
  const startup=start-sendTime
  for(let i=0;i<n;i++){
   if(i)await agent.reached(gate(i))
   agent.release(gate(i))
   if(i<n-1)await delay(10)
  }
  const emit=performance.now()-t
  console.log('Released',label,n,'chunks in',emit,'ms')

  await page.waitForFunction(()=>window.measure.finished,null,{timeout:120000})
  const final=await snapshot()
  const costs={}
  for(const key of ['LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration']){
   const ms=(final[key]-initial[key])*1000
   assert(Number.isFinite(ms)&&ms>=0,key)
   costs[key]=ms
  }
  const marks=await page.evaluate(()=>window.measure)
  assert(!marks.regressed,'reply shrank')
  assert(await page.evaluate(checkReply,expected),'rendered text or format')
  await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden',timeout:30000})
  assert(await page.evaluate(checkReply,expected),'final text or format')
  await delay(150)
  checkTransport()
  const settled=await page.evaluate(()=>window.inspectEnd())
  assert(marks.geometry && settled.geometry,'No final glyph bounds')
  console.log('END',JSON.stringify({label,costs,geometry:marks.geometry,settled,consecutive:marks.consecutive,endDelay:marks.endDelay}))
  const after=traffic()
  const down=after.down-before.down,up=after.up-before.up
  assert(down>0&&up>0)
  const {messages}=await orx.api(url+'/history')
  assert(messages.at(-1).completedAt!=null,'stored completion')
  assert.equal(messages.at(-1).parts.map(p=>p.text??'').join('')===full,true,'stored reply')
  assert.deepEqual(errors,[])
  const sendToLast=startup+marks.last
  const gaps=marks.gaps.sort((a,b)=>a-b)
  const tail=marks.last-emit
  const timing={block,shape,label,index,n,size,first:marks.first,last:marks.last,startup,sendToLast,down,up,emit,tail,markerRTT,updates:gaps.length+1,correct:1}
  if(gaps.length)timing.p95gap=gaps[Math.ceil(gaps.length*.95)-1]

  const {stable,longTasks,blocked,longest}=marks
  Object.assign(timing,{stableVisible:Number(stable!=null),longTasks,blocked,longest})
  if(stable!=null)Object.assign(timing,{stableTail:stable-emit,sendToStable:startup+stable})
  Object.assign(timing,costs,{gap:marks.geometry.gap,below:marks.geometry.below,endDelay:marks.endDelay,settledVisible:Number(settled.visible)})
  report({row:'render',m:timing})
  report({step:++verified,m:{verified}})
 }finally{
  await page.close()
  await proxy.close()
  files.closeAllConnections()
  await new Promise(resolve=>files.close(resolve))
 }
}
try{

 const orx=await startOrx({agent,outside,binary:bin('candidate'),env:{ORX_TEST_SPEEDUP:'1'}})
 try {
  await orx.onboard()
  const host='frame',home=orx.addRemote(host,{binary:bin('candidate')})
  await orx.api('/api/remote/hosts',{command:host,keepMatched:false})
  const {id}=await orx.api('/api/remote/sessions',{host})
  await until(async()=>(await orx.api('/api/remote/sessions/'+id)).status==='connected','connect')
  const prefix='/_orx/workspaces/'+id
  await orx.onboard(prefix)
  const {project}=await orx.api(prefix+'/api/projects',{name:'frame',path:join(home,'projects','frame'),createFolder:true,requireNewFolder:true,initializeGit:true})
  for(const [index,visit] of samples.entries()){
   await sample(orx,{prefix,id,home},project.id,index,visit)
  }
 } finally {await orx.close()}
 assert.deepEqual(agent.finish(),[])
 assert.equal(verified,samples.length)
}finally{
 clearTimeout(watch)
 await browser.close()
 await outside.close()
 await agent.close()
}
