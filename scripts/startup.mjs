import {createRequire} from 'node:module'
import {resolve,join,basename} from 'node:path'
import {readFileSync,existsSync} from 'node:fs'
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
const dirs=process.argv.slice(4)
if(basename(dirs[0])==='p2-dist')dirs[0]=resolve(dirs[0],'../anchor-default/ui/dist')
console.log('UI builds with identical pagination fix',dirs)
const builds=dirs.map(d=>hash(readFileSync(join(d,'index.html'))))
assert.equal(new Set(builds).size,dirs.length)
const opens=dirs.map(()=>[])
const median=v=>v.slice().sort((a,b)=>a-b)[Math.floor(v.length/2)]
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
 assert.equal(hash(await (await fetch(url(id))).text()),'a6518bb5d99071f5ae28e038e001da820d64bdd04f1b5d109d3ade24f3f7782d')
 console.log('SOURCE',JSON.stringify({n,builds,browser:browser.version()}))
 for(let j=-1;j<rounds;j++){
  const order=dirs.map((_,i)=>((Math.floor((j+1)/2)+i)%dirs.length))
  if((j+1)%2)order.reverse()
  const group=[]
  for(const variant of order){
  const dir=dirs[variant]
  console.log('BEGIN',j,variant)
  let proceed
  const gate=new Promise(resolve=>{proceed=resolve})
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
  try{
   await page.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url())
    if(u.origin===orx.url){
     if(u.searchParams.get('before')===tail.messages[0].id)await gate
     if(request.isNavigationRequest())return route.fulfill({path:join(dir,'index.html')})
     if(u.pathname.startsWith('/assets/')){
      const asset=join(dir,'assets',basename(u.pathname))
      assert(existsSync(asset),u.pathname)
      return route.fulfill({path:asset})
     }
    }
    return route.continue()
   })
   const session=await page.context().newCDPSession(page)
   await session.send('Performance.enable')
   const before=await metrics(session)
   await page.addInitScript(capture,'sample-'+(n-1))
   await page.goto(url(id),{waitUntil:'commit'})
   const {end:open,found}=await mark(page)
   await page.getByRole('feed').getByText('sample-'+(n-1),{exact:true}).waitFor()
   const observed=await frames(page)
   const after=await metrics(session)
   const thread=page.locator('.chat-thread')
   const anchor=page.getByRole('feed').getByText('sample-'+(n-64),{exact:true})
   await page.getByRole('button',{name:'Load earlier messages'}).waitFor()
   await frames(page)
   const req=page.waitForResponse(r=>new URL(r.url()).searchParams.get('before')===tail.messages[0].id)
   await page.evaluate(id=>window.anchorId=id,tail.messages[0].id)
   const start=await thread.evaluate((el,needle)=>{
    if(el.scrollTop<240 || el.innerText.includes(needle+'\n'))throw Error('invalid starting scroll position')
    const t=window.detect(needle,false)
    window.anchorTrace=[]
    const trace=()=>{
     const row=el.querySelector('[data-message-id="'+window.anchorId+'"]')
     const feed=el.querySelector('[role=feed]')
     const entry={t:performance.now()-t,top:el.getBoundingClientRect().top,offset:el.scrollTop,height:el.scrollHeight,feed:feed?.getBoundingClientRect().top,y:row?.getBoundingClientRect().top,h:row?.getBoundingClientRect().height,older:feed?.textContent.includes(needle)}
     window.anchorTrace.push(entry)
     if(window.anchorTrace.length<40)requestAnimationFrame(trace)
    }
    requestAnimationFrame(trace)
    el.scrollTop=0
    return t
   },'sample-'+(n-65))
   const anchorPre=await anchor.evaluate(e=>e.getBoundingClientRect().top)
   const baseline=await anchor.evaluate(async e=>{
    const values=[]
    for(let k=0;k<3;k++){
     await new Promise(requestAnimationFrame)
     values.push(e.getBoundingClientRect().top)
    }
    return {values,release:performance.now()}
   })
   const anchorBefore=baseline.values.at(-1)
   assert(Math.abs(anchorPre-anchorBefore)<=1)
   assert(baseline.values.every(y=>Math.abs(y-anchorBefore)<=1))
   proceed()
   const reply=await req
   assert(reply.ok())
   assert.deepEqual((await reply.json()).messages,earlier.messages)
   await page.getByRole('feed').getByText('sample-'+(n-65),{exact:true}).waitFor()
   const scroll=(await mark(page)).end-start
   const scrollTask=await metrics(session)-after
   await frames(page)
   const anchorAfter=await anchor.evaluate(e=>e.getBoundingClientRect().top)
   const trace=await page.evaluate(()=>window.anchorTrace)
   if(Math.abs(anchorBefore-anchorAfter)>1)console.log('TRACE',JSON.stringify({j,variant,anchorPre,anchorBefore,anchorAfter,baseline,trace}))
   assert(trace.some(t=>t.y!==undefined&&!t.older) && trace.some(t=>t.older))
   assert(Math.abs(anchorBefore-anchorAfter)<=1,'anchor moved '+anchorBefore+' -> '+anchorAfter)
   const reveal=await thread.evaluate((el,needle)=>{
    const t=window.detect(needle,true)
    const top=el.scrollTop
    el.scrollTop=Math.max(0,top-110)
    return {top,t}
   },'sample-'+(n-65))
   const visible=(await mark(page)).end-reveal.t
   const nav=await page.evaluate(()=>{
    const res=performance.getEntriesByType('resource')
    const scripts=res.filter(e=>e.name.endsWith('.js'))
    const nav=performance.getEntriesByType('navigation')[0]
    return {dom:nav.domContentLoadedEventEnd,firstPaint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,js:scripts.reduce((sum,e)=>sum+e.encodedBodySize,0),assets:scripts.length,largest:scripts.sort((a,b)=>b.encodedBodySize-a.encodedBodySize)[0]?.duration}
   })
   const timings=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>/\/(messages|history)(\?|$)/.test(e.name)).map(e=>({at:e.startTime,path:new URL(e.name).pathname.split('/').pop(),earlier:e.name.includes('before='),bytes:e.encodedBodySize,ttfb:e.responseStart-e.requestStart,total:e.duration})))
   assert(timings.some(t=>t.earlier)&&timings.some(t=>!t.earlier))
   if(j>=0)opens[variant].push(open)
   group[variant]={wait:baseline.release-start,scrollFromRelease:scroll-(baseline.release-start),anchorPre,open,found,observed,nav,openTask:after-before,scroll,scrollTask,timings,anchorBefore,anchorAfter,visible,offset:reveal.top}
  }finally{proceed();await page.close()}
  }
  console.log('GROUP',JSON.stringify({j,order,group}))
 }
 console.log('::orx:: '+JSON.stringify({step:1,of:1,m:Object.fromEntries(opens.map((v,i)=>['median_ms_'+i,median(v)]))}))
}catch(error){console.error(error);if(orx)await orx.stop('SIGKILL');throw error}finally{
 await browser.close();await orx?.close();await agent.close();await outside.close()
}
