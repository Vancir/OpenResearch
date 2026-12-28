import {waitForWarmAgent} from './agentProbe.mjs'
import {fixture} from './fixtures.mjs'
import {measureMounted} from './mounted.mjs'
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
const sizes=smoke?[4]:[20,65]
const modes=['replace','append','contain','contain-append','body','bidi','bidi-append']
const rounds=smoke?1:2
const total=sizes.length*modes.length*rounds
const report=data=>console.log('::orx:: '+JSON.stringify(data))
let verified=0
report({phase:'setup',step:1,of:1,unit:'environments'})
report({phase:'prepare',step:0,of:11,unit:'checkpoints'})
let prepared=0
async function bounded(name,promise,limit=60000){
 const start=performance.now()
 let timer
 console.log('START',name)
 try{
  const result=await Promise.race([promise,new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error('Timed out at '+name)),limit)
  })])
  console.log('OK',name,Math.round(performance.now()-start),'ms')
  return result
 }finally{
  clearTimeout(timer)
 }
}
async function prepare(name,promise){
 const result=await bounded(name,promise)
 report({step:++prepared})
 return result
}
const watch=setTimeout(()=>{throw Error('timeout')},1800000)
async function until(test,label,attempts=1000) {
 for(let i=0;i<attempts;i++){
  if(await test())return
  await delay(30)
 }
 throw Error(label)
}
async function sample(orx,prefix,projectId,id){
 const label='prose'
 const {session}=await orx.api(prefix+'/api/chat/sessions',{projectId})
 const url=prefix+'/api/chat/sessions/'+session.id
 const page=await browser.newPage()

 page.setDefaultTimeout(45000)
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
  await prepare('navigate',page.goto(proxy.url+pagePath))
  await prepare('composer',page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/}).waitFor())
  const app=[...modules].find(file=>file.startsWith('assets/AppRoot-'))
  assert(app,'Missing application bundle')
  const hash=createHash('sha256').update(readFileSync(join(root,app))).digest('hex')
  const pin=readFileSync('benchmarks/frame/variants.sha256','utf8')
  assert(pin.split('\n').includes(hash+'  '+label+'/'+app),'unrecognized UI build')
  console.log('BUNDLE',label,app,hash)
  await delay(150)
  await prepare('visible',page.waitForFunction(()=>document.visibilityState==='visible'))
  const ready='Ready'
  const warm='Warm up'
  agent.script(warm,[{say:ready},{hold:warm},{say:' for measurement.'}])
  await prepare('warm-request',orx.api(url+'/message',{text:warm}))
  await prepare('warm-agent',waitForWarmAgent(orx,url,agent.reached(warm)))
  await prepare('warm-partial',page.getByText(ready,{exact:true}).waitFor())
  agent.release(warm)
  await page.getByText(ready+' for measurement.',{exact:true}).waitFor()
  await prepare('warm-completed',page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'}))
  checkTransport()
  assert.equal(prepared,11)
  report({phase:'measure',step:0,of:total,unit:'updates'})
  for(const n of sizes){
   const text=fixture('boundary',n,16384).chunks.join('')
   let reference
   for(let round=0;round<rounds;round++){
    for(const mode of round?[...modes].reverse():modes){
     const {geometry,ancestry,...costs}=await bounded([n,round,mode].join('-'),page.evaluate(measureMounted,{mode,text,ready:ready+' for measurement.'}),90000)
     if(!verified)console.log('ANCESTRY',JSON.stringify(ancestry))
     if(!reference)reference=JSON.stringify(geometry)
     const same=Number(reference===JSON.stringify(geometry))
     if(mode==='replace')assert(same)
     if(!same||mode==='replace')console.log('BOUNDS',n,mode,JSON.stringify(geometry))
     report({row:'mounted',m:{mode,round,kib:n*16,same,...costs}})
     report({step:++verified,m:{verified}})
    }
   }
  }
  assert.deepEqual(errors,[])
  checkTransport()
  await page.getByText(ready+' for measurement.',{exact:true}).waitFor()
 }catch(error){
  console.error('FAILED',String(error),{prepared,verified,errors,upgrades:proxy.upgrades,streams:proxy.streams,sockets:proxy.openSockets()})
  throw error
 }finally{
  await page.close()
  await proxy.close()
  files.closeAllConnections()
  await new Promise(resolve=>files.close(resolve))
 }
}
try{

 const orx=await prepare('server',startOrx({agent,outside,binary:bin('candidate'),env:{ORX_TEST_SPEEDUP:'1'}}))
 try {
  await prepare('onboard',orx.onboard())
  const host='frame',home=orx.addRemote(host,{binary:bin('candidate')})
  await orx.api('/api/remote/hosts',{command:host,keepMatched:false})
  const {id}=await orx.api('/api/remote/sessions',{host})
  await prepare('connect',until(async()=>(await orx.api('/api/remote/sessions/'+id)).status==='connected','connect'))
  const prefix='/_orx/workspaces/'+id
  await prepare('peer',orx.onboard(prefix))
  const {project}=await orx.api(prefix+'/api/projects',{name:'frame',path:join(home,'projects','frame'),createFolder:true,requireNewFolder:true,initializeGit:true})
  await sample(orx,prefix,project.id,id)
 } finally {await orx.close()}
 assert.deepEqual(agent.finish(),[])
 assert.equal(verified,total)
}finally{
 clearTimeout(watch)
 await browser.close()
 await outside.close()
 await agent.close()
}
