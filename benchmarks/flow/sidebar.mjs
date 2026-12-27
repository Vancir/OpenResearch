import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const local=process.argv.includes('--local')
assert(!local||smoke)
const paths=local?{next:resolve('target/debug/orx')}:
 Object.fromEntries(['base','middle','next'].map(key=>[key,resolve(key,'orx')]))
process.env.TEST_PARALLEL_INDEX='37'
process.env.ORX_E2E_BINARY=paths.next
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const hash=data=>createHash('sha256').update(data).digest('hex')
const median=a=>{const s=a.toSorted((x,y)=>x-y);return (s[Math.floor(s.length/2)]+s[Math.ceil(s.length/2)-1])/2}
const rounds=smoke?1:12
const orders=local?[['next']]:[
 ['base','middle','next'],['next','middle','base'],['middle','next','base'],
 ['base','next','middle'],['middle','base','next'],['next','base','middle']
]
const report=data=>console.log((smoke?'CHECK ':'::orx:: ')+JSON.stringify(data))
const route='/api/chat/sessions'
const list=route+'?scope=sidebar&archived=false'
const metrics={}
let orx,project,landing
const rows=[]
async function seed(i){
 const {session}=await orx.api(route,{projectId:project.id})
 const path=route+'/'+session.id
 const text='Describe sample '+i+'.',answer='Sample number '+i+' was accepted.',title='Startup witness '+i+'.'
 agent.script(text,[{say:answer}])
 await orx.api(path+'/message',{text})
 for(let n=0;;n++){
  assert(n<800,'agent timeout')
  const {session:state}=await orx.api(path)
  if(!state.busy&&state.nativeModels?.[0]?.id==='e2e'&&JSON.stringify((await orx.api(path+'/history')).messages.at(-1)).includes(answer))break
  await delay(25)
 }
 await orx.api(path,{title},'PATCH')
 rows.push({title,answer,id:session.id})
}
async function visit({title,answer,id},token){
 const page=await browser.newPage({viewport:{width:1440,height:960}})
 const errors=[]
 page.on('pageerror',err=>errors.push(err.message))
 try{
  const url=orx.url+'/projects/'+landing.id
  const target=page.getByRole('complementary').getByRole('button',{name:new RegExp('^'+title)})
  await page.addInitScript(({title,answer})=>{
   localStorage.setItem('sidebar-grouping','inbox')
   const obs=window.sample={events:[],fetches:[],tasks:[],frames:[],content:[]}
   const time=()=>performance.now()
   obs.routes=[[time(),location.pathname]]
   for(const method of ['pushState','replaceState']){
    const original=history[method]
    history[method]=function(...args){
     const result=original.apply(this,args)
     obs.routes.push([time(),location.pathname])
     return result
    }
   }
   const fetch=window.fetch
   window.fetch=function(...args){
    const u=new URL(args[0]?.url??args[0],location.href)
    if(u.pathname!=='/api/chat/sessions'&&!u.pathname.endsWith('/history'))return fetch.apply(this,args)
    const item={at:time(),url:u.pathname+u.search}
    obs.fetches.push(item)
    return fetch.apply(this,args).then(r=>{item.headers=time();item.status=r.status;return r})
   }
   const Socket=window.WebSocket
   window.WebSocket=class extends Socket{
    constructor(...args){
     super(...args)
     this.addEventListener('message',e=>{
      if(typeof e.data!=='string')return
      const {type,id,event}=JSON.parse(e.data)
      obs.events.push([time(),type,id,event])
     })
    }
    send(value){
     if(typeof value==='string'){
      const {type,id}=JSON.parse(value)
      if(type==='subscribe')obs.events.push([time(),type,id])
     }
     return super.send(value)
    }
   }
   new PerformanceObserver(entries=>{
    for(const e of entries.getEntries())obs.tasks.push([e.startTime,e.duration])
   }).observe({type:'longtask',buffered:true})
   for(const type of ['pointerdown','click'])document.addEventListener(type,e=>{
    if(e.isTrusted&&e.target.closest('button,[role=button]')?.textContent.includes(title))obs[type]=time()
   },true)
   const visible=el=>{
    const r=el?.getBoundingClientRect()
    return r&&r.height>0&&r.width>0&&r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&r.right>0
   }
   const frame=()=>{
    if(obs.frames.length<2){
     const el=Array.from(document.querySelectorAll('button,[role=button]')).find(b=>b.textContent.includes(title)&&visible(b))
     if(el)obs.frames.push(time())
     else obs.frames.length=0
    }
    if(obs.click){
     const reply=Array.from(document.querySelectorAll('p')).find(p=>p.textContent===answer&&visible(p))
     if(reply)obs.content.push(time())
     else obs.content.length=0
    }
    if(obs.content.length<2)requestAnimationFrame(frame)
   }
   requestAnimationFrame(frame)
  },{title,answer})
  await page.goto(url,{waitUntil:'commit'})
  await page.waitForFunction(()=>window.sample?.frames.length===2,null,{timeout:15000})
  assert.equal(await page.getByText(answer,{exact:true}).count(),0)
  await target.click({timeout:12000})
  const destination='/projects/'+project.id+'/tasks/'+id
  try{
   await page.getByText(answer,{exact:true}).waitFor({timeout:6000})
  }catch(error){
   console.log('WRONG_DESTINATION',JSON.stringify({token,destination,actual:new URL(page.url()).pathname}))
   throw error
  }
  await page.waitForFunction(()=>window.sample.content.length===2,null,{timeout:5000})
  await page.waitForFunction(()=>window.sample.fetches.every(f=>f.status!==undefined))
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  assert.equal(new URL(page.url()).pathname,destination)
  assert(await page.getByText(answer,{exact:true}).isVisible())
  const data=await page.evaluate(()=>({...window.sample,assets:performance.getEntriesByType('resource').flatMap(e=>{
   const name=new URL(e.name).pathname
   return name.startsWith('/assets/')&&/\.(js|css)$/.test(name)?[[name,e.startTime,e.responseEnd,e.transferSize,e.decodedBodySize]]:[]
  }),resources:performance.getEntriesByType('resource').flatMap(e=>{
   const u=new URL(e.name)
   return u.pathname==='/api/chat/sessions'||u.pathname.endsWith('/history')?[[u.pathname+u.search,e.startTime,e.responseEnd,e.transferSize]]:[]
  })}))
  const {frames,content,click,pointerdown,tasks,events,fetches,resources}=data
  const core=data.assets.filter(([name])=>/^\/assets\/(AppRoot|index)-.*\.js$/.test(name))
  assert(core.length>=2&&core.some(([name])=>name.includes('AppRoot-')))
  assert(core.every(a=>a[4]>0&&a[3]>0))
  const assetEnd=Math.max(...core.map(a=>a[2]))
  const sidebar=fetches.filter(f=>new URL(f.url,orx.url).searchParams.get('scope')==='sidebar')
  assert(sidebar.length>=1&&sidebar[0].status===200)
  assert(fetches.some(f=>f.url.startsWith(route+'/'+id+'/history')&&f.status===200))
  assert(frames[1]<=pointerdown&&pointerdown<=click&&click<=content[0])
  assert.equal(events.filter(e=>e[1]==='subscribe').length,1)
  assert.deepEqual(errors,[])
  const redirects=data.routes.filter(([t,path])=>t>click&&path!==destination&&path.startsWith('/projects/'+landing.id+'/')).length
  return {...data,assetEnd,redirects,visible:frames[0],stable:frames[1],total:content[1],afterClick:content[1]-click,
   requests:sidebar.length,reads:fetches.length,bytes:resources.reduce((a,r)=>a+r[3],0),busy:tasks.reduce((a,t)=>a+t[1],0)}
 }catch(e){
  console.log('DIAG',JSON.stringify(await page.evaluate(()=>[location.href,window.sample,document.body.innerText.slice(0,400)])))
  throw e
 }finally{await page.close()}
}
try{
 assert.equal(new Set(Object.values(paths).map(p=>hash(readFileSync(p)))).size,Object.keys(paths).length)
 const indexes=new Map(Object.keys(paths).map(key=>[key,readFileSync(resolve(local?'ui/dist':key,'index.html'),'utf8')]))
 if(!local){
  assert.equal(new Set(indexes.values()).size,3)
  assert.notEqual(indexes.get('base'),indexes.get('next'))
 }
 const entries=new Map()
 for(const [key,html] of indexes){
  const sources=[...html.matchAll(/"(\/assets\/(?:AppRoot|index)-[^"]+\.js)"/g)].map(m=>m[1])
  assert.equal(sources.length,2)
  entries.set(key,sources)
  console.log('UI',JSON.stringify({key,sources,index:hash(html)}))
 }
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 project=await orx.createProject('measured')
 landing=await orx.createProject('landing')
 for(const s of (await orx.api(list)).sessions)await orx.api(route+'/'+s.id,{archived:true},'PATCH')
 for(const count of smoke?[1,4]:[1,10,50]){
  const before=rows.length
  report({phase:'seed'+count,step:0,of:count-before,unit:'chats'})
  while(rows.length<count){await seed(rows.length);report({step:rows.length-before})}
  report({phase:'open'+count,step:0,of:rounds*orders[0].length,unit:'visits'})
  let step=0,expected
  for(let j=0;j<rounds;j++)for(const key of orders[j%orders.length]){
   await orx.restart('SIGTERM',{binary:paths[key]})
   const token=[count,j,key].join('-')
   console.log('BEGIN',token)
   const result=await visit(rows.at(-1),token)
   assert.equal(hash(await (await fetch(orx.url)).text()),hash(indexes.get(key)))
   for(const source of entries.get(key))assert(result.assets.some(a=>a[0]===source))
   const data=await orx.api(list)
   assert.equal(data.total,count)
   assert.equal(data.sessions.length,count)
   for(const row of data.sessions){
    assert(!row.busy&&row.nativeModels[0].id==='e2e'&&row.lastTurn.state==='completed')
    assert.equal(row.title,rows.find(s=>s.id===row.id).title)
   }
   const digest=hash(JSON.stringify(data.sessions.map(r=>[r.id,r.title,r.lastTurn.state,r.nativeModels,r.busy])))
   expected??=digest
   assert.equal(digest,expected)
   const row={count,j,key,digest,...result}
   console.log(smoke?'CHECK_OPEN':'OPEN',JSON.stringify(row))
   const m={}
   for(const name of count===50?['total','afterClick']:['total']){
    const metric=[key,count,name].join('_')
    assert(Number.isFinite(row[name]))
    const values=metrics[metric]??=[]
    values.push(row[name])
    m[metric]=median(values)
   }
   report({step:++step,m})
  }
 }
 assert.deepEqual(agent.finish(),[])
 console.log(smoke?'CHECK_SIDEBAR_VERIFIED':'SIDEBAR_VERIFIED',rounds)
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
