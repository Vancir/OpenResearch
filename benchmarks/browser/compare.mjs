import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const rounds=smoke?1:12
const paths=smoke?{current:resolve('target/debug/orx-before-assets'),next:resolve('target/debug/orx')}:
 Object.fromEntries(['current','next'].map(k=>[k,resolve(k,'orx')]))
process.env.TEST_PARALLEL_INDEX='27'
process.env.ORX_E2E_BINARY=paths.next
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const median=a=>{const s=a.toSorted((x,y)=>x-y);return (s[Math.floor(s.length/2)]+s[Math.ceil(s.length/2)-1])/2}
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const metrics={}
let step=0
function measure(row){
 console.log('ASSET',JSON.stringify(row))
 const m={}
 for(const name of ['visible','stable','ready','wire','longest']){
  const id=[row.key,row.mode,row.cache,name].join('_')
  const data=metrics[id]??=[]
  data.push(row[name])
  m[id]=median(data)
 }
 report({step:++step,m})
}
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
let orx,digest
async function visit(url,j,key,mode){
 const page=await browser.newPage({viewport:{width:1440,height:960},locale:'en-US'})
 try{
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  if(mode==='limited')await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:20,downloadThroughput:2500000,uploadThroughput:1250000})
  await page.addInitScript(()=>{
   if(location.href==='about:blank')return
   localStorage.setItem('sidebar-grouping','inbox')
   const obs=window.sample={frames:[],tasks:[]}
   new PerformanceObserver(entries=>{
    for(const e of entries.getEntries())obs.tasks.push([e.startTime,e.duration])
   }).observe({type:'longtask',buffered:true})
   const frame=()=>{
    const el=Array.from(document.querySelectorAll('button,[role="button"]')).find(b=>(b.getAttribute('aria-label')??b.textContent).includes('Startup witness') && b.getBoundingClientRect().height)
    if(el && el.getBoundingClientRect().top<innerHeight)obs.frames.push(performance.now())
    else obs.frames=[]
    if(obs.frames.length<2)requestAnimationFrame(frame)
   }
   requestAnimationFrame(frame)
  })
  const target=page.getByRole('complementary').getByRole('button',{name:/^Startup witness/}).first()
  for(const cache of ['cold','warm']){
   const start=performance.now()
   await page.goto(url,{waitUntil:'commit'})
   await target.click({trial:true,timeout:20000})
   const ready=performance.now()-start
   await page.waitForFunction(()=>window.sample.frames.length===2)
   const {frames,tasks,assets}=await page.evaluate(()=>({...window.sample,assets:performance.getEntriesByType('resource').flatMap(e=>{
     const u=new URL(e.name)
     return u.pathname.startsWith('/assets/')&&/\.(js|css)$/.test(u.pathname)?[[u.pathname,e.transferSize,e.encodedBodySize,e.decodedBodySize,e.responseEnd]]:[]
   })}))
   const root=assets.find(([p])=>p.startsWith('/assets/AppRoot-'))
   assert(root&&root[3]>0)
   if(cache==='cold'){
    assert(root[1]>0)
    assert.equal(root[2]<root[3],key==='next')
   }else assert.equal(root[1],0)
   const body=hash(JSON.stringify(assets.map(([p,,,d])=>[p,d]).sort()))
   digest??=body
   assert.equal(body,digest)
   assert.deepEqual(errors,[])
   const [visible,stable]=frames
   const wire=assets.reduce((sum,r)=>sum+r[1],0)
   measure({j,key,mode,cache,visible,stable,ready,wire,longest:Math.max(0,...tasks.filter(t=>t[0]<stable).map(t=>t[1])),assets,digest})
   if(cache==='cold')await page.goto('about:blank')
  }
 }finally{await page.close()}
}
try{
 for(const [key,path] of Object.entries(paths))console.log('BUILD',key,statSync(path).size,hash(readFileSync(path)))
 orx=await startOrx({agent,outside})
 await orx.onboard()
 const project=await orx.createProject('startup')
 const path='/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 await orx.api(path,{title:'Startup witness'},'PATCH')
 report({phase:'browser',step:0,of:rounds*8,unit:'loads'})
 for(let j=0;j<rounds;j++){
  for(const key of j%2?['next','current']:['current','next']){
   await orx.restart('SIGTERM',{binary:paths[key]})
   const url=orx.url+'/projects/'+project.id
   for(const mode of j%4<2?['local','limited']:['limited','local'])await visit(url,j,key,mode)
  }
 }
 console.log('VERIFIED',step)
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
