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
const report=o=>console.log('::orx:: '+JSON.stringify(o))
const phase=(phase,of,unit)=>report({phase,step:0,of,unit})
const smoke=process.argv.includes('--smoke')
const cases=smoke?[['smoke',140,15000]]:[['tiny',130,0],['normal',1024,0],['large',1024,15000],['long',4096,0]]
const rounds=smoke?1:32
const uiRounds=smoke?1:4
const sum=cases.reduce((v,c)=>v+c[1],0)
phase('seed',sum,'messages')
const {readFileSync}=await import('node:fs')
console.log('HASH',hash(readFileSync(process.argv[1])),hash(readFileSync(process.env.ORX_E2E_BINARY)))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const sessions=[]
let orx,done=0
const p=(xs,q)=>[...xs].sort((a,b)=>a-b)[Math.ceil(q*xs.length)-1]
const stats=xs=>({p50:(p(xs,.5)+[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)])/2,p95:p(xs,.95)})
async function seed(name,n,width,project){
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
 for(let i=2;i<n;i++){
  const command=i>=n-128?'echo sample-'+(i-n+128):width?"printf '%0"+width+"d' "+i:'echo old-'+i
  await orx.api(base+'/shell',{command})
  if(++done%32===0 || i===n-1)report({step:done})
 }
 const all=await orx.api(base+'/messages')
 assert.equal(all.messages.length,n)
 const bytes=Buffer.byteLength(JSON.stringify(all))
 if(width){
  assert(bytes>=width*(n-130))
  for(const [i,row] of all.messages.slice(2,n-128).entries()){
   const output=row.parts[0].state.output
   assert.equal(output.length,width)
   assert(output.endsWith(String(i+2)))
  }
 }
 const tail=all.messages.slice(-64),older=all.messages.slice(-128,-64)
 assert.equal(all.activeLeafId,tail.at(-1).id)
 assert.equal(tail[0].role,'user')
 assert.equal(older[0].role,'user')
 const cursor=tail[0].id
 const reads={tail:['',tail],before:['?before='+encodeURIComponent(cursor),older],from:['?from='+encodeURIComponent(cursor),tail]}
 const invalid=await orx.api(base+'/history?before=missing')
 assert.deepEqual(invalid.messages,all.messages)
 assert.equal(invalid.activeLeafId,all.activeLeafId)
 console.log('FIXTURE',JSON.stringify({name,n,width,bytes,tail:hash(JSON.stringify(tail)),older:hash(JSON.stringify(older))}))
 return {name,n,url,base,reads,cursor,leaf:all.activeLeafId}
}
async function read(s,kind){
 const [query,expected]=s.reads[kind]
 const start=performance.now()
 const response=await fetch(orx.url+s.base+'/history'+query,{headers:{origin:orx.url}})
 const headers=performance.now()
 const raw=await response.arrayBuffer()
 const end=performance.now()
 assert.equal(response.status,200)
 const data=JSON.parse(Buffer.from(raw).toString())
 assert.deepEqual(data.messages,expected)
 assert.equal(data.activeLeafId,s.leaf)
 assert.equal(data.hasEarlier,true)
 assert.equal(data.pageBefore??null,kind==='before'?s.cursor:null)
 return {ms:end-start,ttfb:headers-start,bytes:raw.byteLength}
}
async function screen(s){
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 try{
  const errors=[]
  page.on('pageerror',e=>errors.push(String(e)))
  await page.addInitScript(capture,'sample-127')
  await page.goto(s.url,{waitUntil:'commit'})
  const open=(await mark(page)).end
  const thread=page.locator('.chat-thread'),feed=page.getByRole('feed')
  const anchor=feed.getByText('sample-64',{exact:true})
  await thread.evaluate(el=>el.scrollTop=260)
  await anchor.waitFor({state:'attached'})
  await frames(page)
  const req=page.waitForResponse(r=>new URL(r.url()).searchParams.get('before')===s.cursor)
  const [start,y]=await anchor.evaluate(e=>{
   const start=window.detect('sample-63',false)
   e.closest('.chat-thread').scrollTop=0
   return [start,e.getBoundingClientRect().top]
  })
  const reply=await req
  assert.deepEqual((await reply.json()).messages,s.reads.before[1])
  const domMs=(await mark(page)).end-start
  await frames(page)
  const y2=await anchor.evaluate(e=>e.getBoundingClientRect().top)
  assert(Math.abs(y-y2)<=1,'offset '+y+' -> '+y2)
  const up=await thread.evaluate(el=>{const t=window.detect('sample-63',true);el.scrollTop-=110;return t})
  const visibleMs=(await mark(page)).end-up
  const reads=await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>/\/(history|messages)(\?|$)/.test(r.name)).map(r=>({kind:r.name.includes('before=')?'earlier':r.name.includes('/messages')?'full':'latest',bytes:r.encodedBodySize,first:r.responseStart-r.requestStart,total:r.duration})))
  assert(reads.some(r=>r.kind==='earlier'))
  assert(!reads.some(r=>r.kind==='full'))
  assert.deepEqual(errors,[])
  return {open,domMs,visibleMs,y,y2,reads}
 }finally{await page.close()}
}
const rotate=(a,j)=>a.map((_,i)=>a[(i+j)%a.length])
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('interactive')
 for(const spec of cases)sessions.push(await seed(...spec,project))
 const kinds=['tail','before','from']
 const records=[]
 phase('http',sessions.length*rounds*kinds.length,'requests')
 for(let j=-2;j<rounds;j++)for(const s of rotate(sessions,j+2))for(const kind of rotate(kinds,j+2)){
  const result=await read(s,kind)
  if(j<0)continue
  records.push({j,name:s.name,kind,...result})
  if(records.length%12===0)report({step:records.length})
 }
 report({step:records.length})
 for(const s of sessions)for(const kind of kinds){
  const values=records.filter(x=>x.name===s.name&&x.kind===kind)
  assert.equal(values.length,rounds)
  assert.equal(new Set(values.map(x=>x.bytes)).size,1)
  console.log('HTTP',JSON.stringify({name:s.name,kind,ms:stats(values.map(x=>x.ms)),ttfb:stats(values.map(x=>x.ttfb)),values}))
 }
 phase('browser',uiRounds*sessions.length,'opens')
 let count=0
 for(let j=0;j<uiRounds;j++)for(const s of rotate(sessions,j)){
  console.log('SCREEN',JSON.stringify({name:s.name,j,...await screen(s)}))
  report({step:++count})
 }
 const m={}
 for(const s of sessions)m[s.name+'_tail_ms']=stats(records.filter(x=>x.name===s.name&&x.kind==='tail').map(x=>x.ms)).p50
 report({step:count,m})
}finally{await browser.close();await orx?.close();await outside.close();await agent.close()}
