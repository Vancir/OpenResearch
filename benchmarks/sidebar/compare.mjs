import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const paths=smoke?{current:resolve('target/debug/orx-before-sidebar'),next:resolve('target/debug/orx')}:
 Object.fromEntries(['base','current','next'].map(key=>[key,resolve(key,'orx')]))
process.env.TEST_PARALLEL_INDEX='34'
process.env.ORX_E2E_BINARY=paths.next
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const hash=data=>createHash('sha256').update(data).digest('hex')
const median=a=>{const s=a.toSorted((x,y)=>x-y);return (s[Math.floor(s.length/2)]+s[Math.ceil(s.length/2)-1])/2}
const rounds=smoke?1:12
const orders=[['base','current','next'],['next','current','base'],['current','next','base'],['base','next','current'],['next','base','current'],['current','base','next']]
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const metrics={}
const route='/api/chat/sessions'
const list=route+'?scope=sidebar&archived=false'
const rows=new Map()
let orx,project,writer
async function add(i){
 const {session}=await orx.api(route,{projectId:project.id})
 const path=route+'/'+session.id
 const deep=i%10===3
 const pending=i%10===5
 const turns=deep?(smoke?2:10):i%3===1?2:1
 if(deep){
  const length=smoke?3:128
  for(let n=0;n<length;n++)await orx.api(path+'/shell',{command:"printf '%015000d' "+n})
 }
 for(let turn=0;turn<turns;turn++){
  const text='Survey row '+i+' round '+turn+'.'
  const answer='Checked '+i+' at '+turn+'.'
  agent.script(text,[{think:'Checking the distribution.'},{say:answer}])
  await orx.api(path+'/message',{text})
  for(let n=0;;n++){
   assert(n<1000,'turn timeout '+text)
   const {session:state}=await orx.api(path)
   if(!state.busy && state.nativeModels?.[0]?.id==='e2e'){
    const {messages}=await orx.api(path+'/history')
    if(JSON.stringify(messages.at(-1)?.parts).includes(answer))break
   }
   await delay(25)
  }
 }
 if(pending){
  await orx.api(path,{harness:'codex'},'PATCH')
  await orx.api(path,{harness:session.harness},'PATCH')
 }
 const title='Sidebar row '+i+'.'
 await orx.api(path,{title},'PATCH')
 rows.set(session.id,{title,deep,pending,turns})
}
async function interactive(title){
 const page=await browser.newPage({viewport:{width:1440,height:960}})
 const errors=[]
 const requests=[]
 page.on('pageerror',error=>errors.push(error.message))
 page.on('response',response=>{
  const u=new URL(response.url())
  if(u.pathname===route && u.searchParams.get('scope')==='sidebar')requests.push(response.status())
 })
 try{
  await page.addInitScript(()=>localStorage.setItem('sidebar-grouping','inbox'))
  const target=page.getByRole('complementary').getByRole('button',{name:new RegExp('^'+title)})
  const start=performance.now()
  await page.goto(orx.url+'/projects/'+project.id,{waitUntil:'commit'})
  await target.first().click({trial:true,timeout:18000})
  const ready=performance.now()-start
  assert.deepEqual(errors,[])
  assert(requests.length && requests.every(n=>n===200),JSON.stringify(requests))
  return {ready,requests:requests.length}
 }finally{await page.close()}
}
async function measure(count){
 report({phase:'read'+count,step:0,of:rounds*Object.keys(paths).length,unit:'visits'})
 let step=0,digest
 function verify(data){
  assert.equal(data.total,count)
  assert.equal(data.totals.active,count)
  assert.equal(data.sessions.length,count)
  assert.equal(data.next,null)
  for(const row of data.sessions){
   const expected=rows.get(row.id)
   assert.equal(row.title,expected.title)
   assert.equal(row.busy,false)
   assert.equal(row.lastTurn.state,'completed')
   if(expected.pending){
    assert.equal(row.nativeConfiguration,null)
    assert.equal(row.nativeModels,null)
   }else assert.equal(row.nativeModels[0].id,'e2e')
  }
  const id=hash(JSON.stringify(data))
  digest??=id
  assert.equal(id,digest,'sidebar payload mismatch')
 }
 for(let j=0;j<rounds;j++){
  for(const key of smoke?Object.keys(paths):orders[j%6]){
   await orx.restart('SIGTERM',{binary:paths[key]})
   if(!smoke)assert.equal(hash(await (await fetch(orx.url)).text()),hash(readFileSync(resolve(key,'index.html'))))
   const warm=await orx.api(list)
   verify(warm)
   const trace=()=>readFileSync(orx.log,'utf8').split('\n').filter(line=>line.startsWith('SIDEDB '))
   const initial=smoke?0:trace().length
   const samples=[]
   for(let i=0;i<5;i++){
    const start=performance.now()
    const response=await orx.api(list)
    samples.push(performance.now()-start)
    verify(response)
   }
   const rss=smoke?undefined:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
   let sql,db,server
   if(!smoke){
    for(let n=0;trace().length<initial+5&&n<40;n++)await delay(10)
    const times=trace().slice(-5).map(line=>line.split(' ').slice(1).map(Number))
    assert.equal(times.length,5)
    assert(trace().length>=initial+5)
    assert(times.every(([q,d,t])=>q>0&&d>0&&t>=d))
    sql=median(times.map(t=>t[0]))
    db=median(times.map(t=>t[1]))/1e6
    server=median(times.map(t=>t[2]))/1e6
   }
   const start=performance.now()
   const read=orx.api(list)
   const writeAt=performance.now()
   await orx.api(writer,{title:'Other '+count+' '+key+' '+j},'PATCH')
   const write=performance.now()-writeAt
   verify(await read)
   const overlap=performance.now()-start
   const ui=await interactive(warm.sessions[0].title)
   const trial={count,j,key,list:median(samples),samples,sql,db,server,rss,write,overlap,...ui,digest}
   console.log('SIDEBAR',JSON.stringify(trial))
   const m={}
   for(const metric of ['list','sql','db','server','rss','write','ready']){
    if(trial[metric]===undefined)continue
    const name=key+'_'+metric+'_'+count
    const values=metrics[name]??=[]
    values.push(trial[metric])
    m[name]=median(values)
   }
   report({step:++step,m})
  }
 }
}
try{
 orx=await startOrx({agent,outside,codex:true,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
 await orx.onboard()
 project=await orx.createProject('mixed-sidebar')
 const initial=await orx.api(list)
 console.log('INITIAL',initial.total)
 for(const s of initial.sessions)await orx.api(route+'/'+s.id,{archived:true},'PATCH')
 writer=route+'/'+(await orx.api(route,{projectId:project.id})).session.id
 await orx.api(writer,{archived:true},'PATCH')
 assert.equal((await orx.api(list)).total,0)
 for(const count of smoke?[1,6]:[1,10,50]){
  const before=rows.size
  report({phase:'seed'+count,step:0,of:count-before,unit:'chats'})
  while(rows.size<count){
   await add(rows.size)
   report({step:rows.size-before})
  }
  console.log('FIXTURE',JSON.stringify({count,turns:[...rows.values()].reduce((sum,r)=>sum+r.turns,0),pending:[...rows.values()].filter(r=>r.pending).length,deep:[...rows.values()].filter(r=>r.deep).length}))
  await measure(count)
 }
 assert.deepEqual(agent.finish(),[])
}finally{
 try{await browser.close();await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
