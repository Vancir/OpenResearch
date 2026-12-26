import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root=process.env.MENU_SOURCE||process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
const {chromium}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='20'
process.env.ORX_E2E_BINARY ||= resolve(root,'target/debug/orx')
const {startAgentScripts}=await import(resolve(root,'e2e/src/agent.ts'))
const {startOutside}=await import(resolve(root,'e2e/src/outside.ts'))
const {startOrx}=await import(resolve(root,'e2e/src/orx.ts'))
const {send}=await import(resolve(root,'e2e/src/test.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const rounds=Number(process.argv[2]||5)
const n=Number(process.argv[3]||130)
const hash=b=>createHash('sha256').update(b).digest('hex')
const metrics=async session=>(await session.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value*1000
const frames=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(performance.now())))))
function capture(target) {
 window.detect=(wanted,inView)=>{
  const start=performance.now()
  window.mark=null
  const tick=()=>{
   const feed=document.querySelector('[role="feed"]')
   if(feed?.textContent.includes(wanted)){
    const walker=document.createTreeWalker(feed,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
     const text=walker.currentNode
     if(text.textContent.trim()!==wanted)continue
     const r=text.parentElement.getBoundingClientRect()
     if(!r.height || !r.width)continue
     if(inView && (r.bottom<=0 || r.top>=innerHeight || !text.parentElement.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))))continue
     const found=performance.now()
     requestAnimationFrame(()=>window.mark={start,found,end:performance.now()})
     return
    }
   }
   if(performance.now()-start<15000)requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return start
 }
 if(target)window.detect(target,true)
}
const mark=async page=>{
 await page.waitForFunction(()=>window.mark!==null && window.mark!==undefined,undefined,{timeout:17000})
 return page.evaluate(()=>window.mark)
}
const opens=[],scrolls=[],updates=[]
let orx
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('interactive')
 const create=async()=> (await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const id=await create()
 const url=s=>orx.url+'/projects/'+project.id+'/tasks/'+s
 const base='/api/chat/sessions/'+id
 const seed=await browser.newPage()
 await seed.goto(url(id))
 agent.script('Start history.',[{say:'History ready.'}])
 await send(seed,'Start history.')
 await seed.getByText('History ready.',{exact:true}).waitFor()
 await seed.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
 await seed.close()
 for(let i=2;i<n;i++)await orx.api(base+'/shell',{command:'echo sample-'+i})
 const all=await orx.api(base+'/messages')
 const tail=await orx.api(base+'/history')
 assert.equal(all.messages.length,n)
 assert.equal(tail.messages.length,64)
 assert.deepEqual(tail.messages,all.messages.slice(-64))
 const earlier=await orx.api(base+'/history?before='+encodeURIComponent(tail.messages[0].id))
 assert.deepEqual(earlier.messages,all.messages.slice(Math.max(0,n-128),n-64))
 const index=await (await fetch(url(id))).text()
 console.log('SOURCE',JSON.stringify({n,build:hash(index),browser:browser.version()}))
 for(let j=-1;j<rounds;j++){
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
  try{
   const session=await page.context().newCDPSession(page)
   await session.send('Performance.enable')
   await session.send('Profiler.enable')
   await session.send('Profiler.setSamplingInterval',{interval:300})
   await session.send('Profiler.start')
   const before=await metrics(session)
   await page.addInitScript(capture,'sample-'+(n-1))
   await page.goto(url(id),{waitUntil:'commit'})
   const {end:open,found}=await mark(page)
   await page.getByRole('feed').getByText('sample-'+(n-1),{exact:true}).waitFor()
   const observed=await frames(page)
   const after=await metrics(session)
   const {profile}=await session.send('Profiler.stop')
   const nodes=new Map(profile.nodes.map(n=>[n.id,n]))
   const times=new Map()
   profile.samples.forEach((id,k)=>times.set(id,(times.get(id)||0)+profile.timeDeltas[k]/1000))
   const top=[...times].sort((a,b)=>b[1]-a[1]).slice(0,35).map(([id,ms])=>{
    const {functionName,url,lineNumber,columnNumber}=nodes.get(id).callFrame
    return [Math.round(ms*10)/10,functionName,url.split('/').pop(),lineNumber,columnNumber]
   })
   console.log('PROFILE',JSON.stringify({j,open,found,observed,task:after-before,top}))
  }finally{await page.close()}
 }
}finally{
 await browser.close();await orx?.close();await agent.close();await outside.close()
}
