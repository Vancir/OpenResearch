import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,rmSync,statSync,openSync,closeSync,readSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
process.env.TEST_PARALLEL_INDEX='27'
process.env.ORX_E2E_BINARY=resolve(process.argv[2]??'target/debug/orx')
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
let orx
try{
 orx=await startOrx({agent,outside})
 await orx.onboard()
 const project=await orx.createProject('startup')
 const path='/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 await orx.api(path,{title:'Startup witness'},'PATCH')
 for(let i=0;i<3;i++){
  const page=await browser.newPage({viewport:{width:1440,height:960}})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(()=>{
   localStorage.setItem('sidebar-grouping','inbox')
   const obs=window.sample={frames:[],tasks:[],fetches:[],events:[]}
   const fetch=window.fetch
   window.fetch=function(...args){
    const url=new URL(args[0]?.url??args[0],location.href)
    if(url.pathname==='/api/chat/sessions')obs.fetches.push([performance.now(),url.search,url.pathname])
    return fetch.apply(this,args)
   }
   const Socket=window.WebSocket
   window.WebSocket=class extends Socket {
    constructor(...args){
     super(...args)
     this.addEventListener('message',e=>{
      if(typeof e.data!=='string')return
      const {type,id}=JSON.parse(e.data)
      if(type==='ready'||type==='hello')obs.events.push([performance.now(),type,id])
     })
    }
   }
   const Events=window.EventSource
   window.EventSource=class extends Events{
    constructor(...args){
     super(...args)
     this.addEventListener('open',()=>obs.events.push([performance.now(),'open']))
     this.addEventListener('message',e=>obs.events.push([performance.now(),e.data.slice(0,52)]))
    }
   }
   new PerformanceObserver(entries=>{
    for(const e of entries.getEntries())obs.tasks.push([e.startTime,e.duration])
   }).observe({type:'longtask',buffered:true})
   const frame=()=>{
    const el=Array.from(document.querySelectorAll('button,[role="button"]')).find(b=>(b.getAttribute('aria-label')??b.textContent).includes('Startup witness') && b.getBoundingClientRect().height)
    if(el?.getBoundingClientRect().height)obs.frames.push(performance.now())
    if(obs.frames.length<2)requestAnimationFrame(frame)
   }
   requestAnimationFrame(frame)
  })
  const start=performance.now()
  await page.goto(orx.url+'/projects/'+project.id,{waitUntil:'commit'})
  await page.getByRole('complementary').getByRole('button',{name:/^Startup witness/}).first().click({trial:true,timeout:18000})
  const ready=performance.now()-start
  await delay(150)
  const result=await page.evaluate(()=>({...window.sample,requests:performance.getEntriesByType('resource').flatMap(e=>{
    const u=new URL(e.name)
    if(!u.pathname.endsWith('.js')&&u.pathname!=='/api/chat/sessions'&&!u.pathname.endsWith('/history'))return []
    return [[u.pathname+u.search,e.startTime,e.responseEnd,e.decodedBodySize]]
  })}))
  console.log('STARTUP',JSON.stringify({i,ready,...result}))
  assert.equal(result.frames.length,2)
  assert.deepEqual(errors,[])
  await page.close()
 }
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
