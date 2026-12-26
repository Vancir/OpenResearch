import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root=process.env.MENU_SOURCE||process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
const {chromium}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='26'
process.env.ORX_E2E_BINARY ||= resolve(root,'target/debug/orx')
const {startAgentScripts}=await import(resolve(root,'e2e/src/agent.ts'))
const {startOutside}=await import(resolve(root,'e2e/src/outside.ts'))
const {startOrx}=await import(resolve(root,'e2e/src/orx.ts'))
const {send}=await import(resolve(root,'e2e/src/test.ts'))
const hash=b=>createHash('sha256').update(b).digest('hex')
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
     requestAnimationFrame(()=>{
      const el=text.parentElement
      const box=el?.getBoundingClientRect()
      if(box?.height && text.textContent.trim()===wanted && el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)))window.mark={start,found,end:performance.now()}
      else tick()
     })
     return
    }
   }
   if(performance.now()-start<15000)requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return start
 }
 if(target)window.detect(target,true)
 const probe=()=>{
  const el=document.querySelector('.cm-content[contenteditable="true"][role="textbox"]')
  if(el?.isContentEditable && /^(Ask a follow-up|继续提问)/.test(el.getAttribute('aria-label'))){
   const r=el.getBoundingClientRect()
   if(r.height && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))){
    window.composerReady=performance.now()
    return
   }
  }
  if(performance.now()<15000)requestAnimationFrame(probe)
 }
 requestAnimationFrame(probe)
}
const mark=async page=>{
 await page.waitForFunction(()=>window.mark!==null && window.mark!==undefined,undefined,{timeout:17000})
 return page.evaluate(()=>window.mark)
}
const report=o=>console.log('::orx:: '+JSON.stringify(o))
const phase=(phase,of,unit)=>report({phase,step:0,of,unit})
const smoke=process.argv.includes('--smoke')
const probe=process.argv.includes('--probe')
const n=probe?10:smoke?72:1024
const rounds=smoke?1:12
const uiRounds=smoke?1:6
const sum=n*3
phase('seed',sum,'messages')
const {readFileSync}=await import('node:fs')
console.log('HASH',hash(readFileSync(process.argv[1])),hash(readFileSync(process.env.ORX_E2E_BINARY)))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const sessions=[]
let orx,done=0
const p=(xs,q)=>[...xs].sort((a,b)=>a-b)[Math.ceil(q*xs.length)-1]
const stats=xs=>({p50:(p(xs,.5)+[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)])/2,p95:p(xs,.95)})
async function seed(name,project){
 const branching=name!=='linear'
 const end=n-(branching?3:1)
 const width=15000
 const large=probe?0:smoke?4:n-130
 const tailCount=probe?4:64
 const id=(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const url=orx.url+'/projects/'+project.id+'/tasks/'+id
 const base='/api/chat/sessions/'+id
 const page=await browser.newPage()
 try{
  await page.goto(url)
  agent.script('Start '+name+'.',[{say:'History ready.'}])
  await send(page,'Start '+name+'.')
  await page.getByText('History ready.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
 }finally{await page.close()}
 done+=2
 report({step:done})
 for(let i=2;i<end;i++){
  const command=i<large+2?"printf '%015000d' "+i:i>=end+1-tailCount?'echo sample-'+(i-end-1+tailCount):'echo old-'+i
  await orx.api(base+'/shell',{command})
  if(++done%32===0 || i===end-1)report({step:done})
 }
 const old=await orx.api(base+'/messages')
 assert.equal(old.messages.length,end)
 const original=old.messages.at(-1).id
 assert.equal(old.activeLeafId,original)
 for(let k=2;k<large+2;k++){
  const out=old.messages[k].parts[0].state.output
  assert.equal(out.length,width)
  assert(out.endsWith(String(k)))
 }
 const target='sample-'+(tailCount-1)
 let alternate
 if(branching){
  const at=name==='early'?2:end-2
  const messageId=old.messages[at].id
  const text='Check '+name+' fork.'
  const setup=performance.now()
  const watch=await browser.newPage()
  try{
   await watch.goto(url)
   await watch.getByRole('feed').getByText('sample-'+(tailCount-2),{exact:true}).waitFor()
   agent.script(text,[{say:'Alternative ready.'}])
   await orx.api(base+'/fork',{messageId,text})
   await watch.getByRole('feed').getByText('Alternative ready.',{exact:true}).waitFor({timeout:60000})
   await watch.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
  }finally{await watch.close()}
  const fork=await orx.api(base+'/history')
  assert.equal(fork.messages.length,n-1)
  assert.equal(fork.messages.at(-2).parentId,old.messages[at-1].id)
  alternate=fork.messages.at(-1).id
  assert.equal(fork.activeLeafId,alternate)
  assert.equal(fork.hasEarlier??false,false)
  await orx.api(base+'/branch',{leafId:original})
  console.log('FORK',name,performance.now()-setup)
  done+=2
  report({step:done})
 }
 await orx.api(base+'/shell',{command:'echo '+target})
 report({step:++done})
 const response=await fetch(orx.url+base+'/messages',{headers:{origin:orx.url}})
 assert.equal(response.status,200)
 const raw=await response.arrayBuffer()
 const all=JSON.parse(Buffer.from(raw).toString())
 const leaf=all.messages.at(-1).id
 assert.equal(all.messages.at(-1).parentId,original)
 assert.equal(all.activeLeafId,leaf)
 assert.equal(all.messages.length,n)
 assert.deepEqual(all.messages.slice(0,end),old.messages)
 const tail=[...old.messages.slice(1-tailCount),all.messages.at(-1)]
 const ui=tail.map(m=>m.parts[0].state.output)
 assert.deepEqual(ui,Array.from({length:tailCount},(_,k)=>'sample-'+k+'\n'))
 const bytes=raw.byteLength
 const expected=branching||n<=64?all.messages:tail
 const digest=hash(JSON.stringify(expected))
 console.log('FIXTURE',JSON.stringify({name,n,bytes,large,tail:hash(JSON.stringify(ui)),digest,expected:expected.length}))
 return {name,url,base,leaf,alternate,bytes,digest,target,rows:expected.length}
}
async function read(s){
 const t=performance.now()
 const response=await fetch(orx.url+s.base+'/history',{headers:{origin:orx.url}})
 const headers=performance.now()
 const raw=await response.arrayBuffer()
 const end=performance.now()
 assert.equal(response.status,200)
 const data=JSON.parse(Buffer.from(raw).toString())
 const parsed=performance.now()
 assert.equal(data.activeLeafId,s.leaf)
 assert.equal(data.hasEarlier??false,s.rows<n)
 assert.equal(data.messages.length,s.rows)
 assert.equal(hash(JSON.stringify(data.messages)),s.digest)
 s.historySize??=raw.byteLength
 assert.equal(s.historySize,raw.byteLength)
 return {ms:end-t,ttfb:headers-t,bytes:raw.byteLength,rows:data.messages.length,parse:parsed-end}
}
async function screen(s){
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 const nav={},errors=[]
 const path=req=>new URL(req.url()).pathname
 const wanted=req=>[s.base+'/messages',s.base+'/history'].includes(path(req))
 const requests=new Map()
 page.on('pageerror',e=>errors.push(String(e)))
 page.on('request',req=>{if(wanted(req))requests.set(req,{path:path(req).split('/').pop(),state:'pending'})})
 page.on('requestfailed',req=>{if(requests.has(req))requests.get(req).state='failed'})
 page.on('requestfinished',req=>{if(requests.has(req))requests.get(req).state='done'})
 try{
  await page.addInitScript(capture,s.target)
  for(const mode of ['cold','warm']){
   requests.clear()
   const res=mode==='cold'?await page.goto(s.url,{waitUntil:'commit'}):await page.reload({waitUntil:'commit'})
   assert.equal(res.status(),200)
   const {end:open}=await mark(page)
   await page.waitForFunction(()=>window.composerReady>0)
   const editable=await page.evaluate(()=>window.composerReady)
   nav[mode]={open,editable}
   const editor=page.getByRole('textbox',{name:/^Ask a follow-up/})
   await editor.click()
   await editor.evaluate(el=>el.addEventListener('beforeinput',()=>{
    const start=performance.now()
    const check=()=>{
     if(el.innerText.includes('test-input-17')){
      requestAnimationFrame(()=>window.echo=performance.now()-start)
     }else if(performance.now()-start<5000)requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
   },{once:true}))
   await page.keyboard.insertText('test-input-17')
   await editor.getByText('test-input-17',{exact:true}).waitFor()
   await page.waitForFunction(()=>window.echo>0)
   nav[mode].echo=await page.evaluate(()=>window.echo)
   await editor.fill('')
   await editor.locator('.cm-placeholder').waitFor()
   assert.equal(await editor.textContent(),await editor.getAttribute('aria-label'))
   const deadline=Date.now()+15000
   do {
    await new Promise(r=>setTimeout(r,350))
   }while([...requests.values()].some(r=>r.state==='pending') && Date.now()<deadline)
   assert(![...requests.values()].some(r=>r.state==='pending'))
   assert.equal(await page.getByRole('button',{name:'Load earlier messages'}).count(),s.rows<n?1:0)
   assert.equal(await page.getByRole('feed').getByText('Alternative ready.',{exact:true}).count(),0)
   await page.getByRole('feed').getByText(s.target,{exact:true}).waitFor()
   const timing=await page.evaluate(base=>{
    const entries=performance.getEntriesByType('resource')
    const scripts=entries.filter(e=>new URL(e.name).pathname.endsWith('.js'))
    const reads=entries.filter(r=>[base+'/messages',base+'/history'].includes(new URL(r.name).pathname)).map(r=>({path:new URL(r.name).pathname.split('/').pop(),at:r.startTime,bytes:r.decodedBodySize,encoded:r.encodedBodySize,first:r.responseStart-r.requestStart,ms:r.duration}))
    return {transfer:scripts.reduce((sum,e)=>sum+e.transferSize,0),files:scripts.map(e=>e.name).sort(),reads}
   },s.base)
   assert(timing.files.length>0)
   if(mode==='cold')assert(timing.transfer>0)
   else {assert.equal(timing.transfer,0);assert.deepEqual(timing.files,nav.cold.files)}
   assert(timing.reads.some(r=>r.path==='history'&&r.bytes>0))
   const totalBody=timing.reads.reduce((sum,e)=>sum+e.bytes,0)
   const completed=timing.reads.filter(r=>r.bytes>0)
   assert(completed.some(r=>r.bytes===s.historySize))
   assert(!completed.some(r=>r.bytes>(r.path==='history'?s.historySize:s.bytes)))
   if(![...requests.values()].some(r=>r.state==='failed'))for(const r of completed)assert.equal(r.bytes,r.path==='history'?s.historySize:s.bytes)
   Object.assign(nav[mode],timing,{totalBody,requests:[...requests.values()]})
  }
  assert.deepEqual(errors,[])
  return nav
 }finally{await page.close()}
}
const orders=[[0,1,2],[1,2,0],[2,0,1],[0,2,1],[1,0,2],[2,1,0]]
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('interactive')
 for(const name of ['linear','early','late'])sessions.push(await seed(name,project))
 assert.equal(done,sum)
 if(!probe){
  const bytes=sessions.map(s=>s.bytes)
  assert(Math.max(...bytes)/Math.min(...bytes)<1.01)
  const http=[],ui=[]
  phase('http',rounds*3,'requests')
  for(let j=-1;j<rounds;j++)for(const k of orders[(j+6)%6]){
   const s=sessions[k]
   const sample={j,name:s.name,...await read(s)}
   if(j<0)continue
   http.push(sample)
   console.log('HTTP',JSON.stringify(sample))
   report({step:http.length})
  }
  phase('browser',uiRounds*3,'pairs')
  for(let j=0;j<uiRounds;j++)for(const k of orders[j%6]){
   const s=sessions[k]
   console.log('BEGIN',j,s.name)
   const sample={j,name:s.name,...await screen(s)}
   ui.push(sample)
   console.log('SCREEN',JSON.stringify(sample))
   const m={}
   for(const t of sessions){
    m[t.name+'_http']=stats(http.filter(x=>x.name===t.name).map(x=>x.ms)).p50
    const group=ui.filter(x=>x.name===t.name)
    if(group.length)for(const mode of ['cold','warm'])m[t.name+'_'+mode]=stats(group.map(x=>x[mode].open)).p50
   }
   report({step:ui.length,m})
  }
 }
}finally{await browser.close();await orx?.close();await outside.close();await agent.close()}
