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
const probe=false
const n=probe?10:smoke?72:1024
const uiRounds=smoke?1:12
const sum=n
phase('seed',sum,'messages')
const {readFileSync}=await import('node:fs')
console.log('HASH',hash(readFileSync(process.argv[1])),hash(readFileSync(process.env.ORX_E2E_BINARY)))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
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
 const expected=branching?all.messages:tail
 const window=all.messages.slice(all.messages.findIndex(m=>m.id===tail[0].id))
 const windowDigest=hash(JSON.stringify(window))
 const fullDigest=hash(JSON.stringify(all.messages))
 const digest=hash(JSON.stringify(expected))
 console.log('FIXTURE',JSON.stringify({name,n,bytes,large,tail:hash(JSON.stringify(ui)),digest,expected:expected.length}))
 const shortDigest=hash(JSON.stringify([...all.messages.slice(0,3),...all.messages.slice(-3,-1)]))
 return {name,url,base,leaf,alternate,shortDigest,altDigest:hash(JSON.stringify(all.messages.slice(-67))),bytes,digest,target,rows:expected.length,windowDigest,windowRows:window.length,fullDigest}
}

async function arm({base}){
 const real=window.fetch.bind(window)
 const endpoint=base+'/messages'
 window.snapshots=[]
 window.reads=[]
 window.fetch=async(input,options)=>{
  const url=new URL(input instanceof Request?input.url:input,location.href)
  if(url.pathname!==endpoint&&url.pathname!==base+'/history')return real(input,options)
  const row={path:url.pathname.split('/').pop(),start:performance.now(),compact:url.searchParams.get("compact")==="true"}
  window.reads.push(row)
  const res=await real(input,options)
  row.headers=performance.now()
  const parse=res.json.bind(res)
  res.json=async()=>{
   const answer=await parse()
   row.decoded=performance.now()
   row.count=answer.messages.length
   row.tip=answer.activeLeafId
   window.snapshots.push(answer)
   return answer
  }
  return res
 }
 window.startSwitch=target=>{
  performance.clearResourceTimings()
  window.reads=[]
  window.detect(target,true)
 }
}
async function record({base,start,found,end}){
 const paths=['branch','messages','history'].map(name=>base+'/'+name)
 const entries=()=>performance.getEntriesByType('resource').filter(e=>paths.includes(new URL(e.name).pathname))
 const deadline=performance.now()+5000
 while(performance.now()<deadline){
  const rows=entries()
  if(rows.some(r=>new URL(r.name).pathname===paths[0]) && window.reads.every(r=>Number.isFinite(r.decoded)) &&
     rows.length===1+window.reads.length)break
  await new Promise(r=>setTimeout(r,20))
 }
 const resources=entries().map(e=>({path:new URL(e.name).pathname.split('/').pop(),at:e.startTime-start,finish:e.responseEnd-start,bytes:e.decodedBodySize}))
 const reads=window.reads.map(r=>({...r,start:r.start-start,headers:r.headers-start,decoded:r.decoded-start}))
 if(resources.filter(r=>r.path==='branch').length!==1||resources.some(r=>r.at<0||r.bytes<=0)||
    reads.some(r=>r.start<0||!Number.isFinite(r.decoded))||resources.length!==1+reads.length)
  throw Error('Switch resource mismatch '+JSON.stringify({resources,reads,start,found,end}))
 return {elapsed:end-start,found:found-start,resources,reads}
}
async function measure(s,variant,mode){
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 try{
  await orx.api(s.base+'/branch',{leafId:s.leaf})
  await page.addInitScript(capture,s.target)
  await page.addInitScript(arm,{base:s.base})
  await page.goto(s.url)
  await mark(page)
  await page.waitForFunction(()=>window.composerReady>0)
  const feed=page.getByRole('feed')
  const prev=feed.getByRole('button',{name:'Previous version',exact:true})
  const alt=feed.getByText('Alternative ready.',{exact:true})
  const orig=feed.getByText(s.target,{exact:true})
  await page.waitForLoadState('networkidle',{timeout:15000})
  assert.equal(await page.getByRole('button',{name:'Load earlier messages'}).count(),variant)
  const initial=await page.evaluate(base=>performance.getEntriesByType('resource').filter(e=>[base+'/history',base+'/messages'].includes(new URL(e.name).pathname)).map(e=>e.decodedBodySize),s.base)
  assert(initial.length&&initial.every(b=>b>0))
  const initialCount=await page.evaluate(()=>window.snapshots.length)
  assert.equal(initialCount,initial.length)
  await frames(page)
  const finished=[]
  const paths=[s.base+'/branch',s.base+'/history',s.base+'/messages']
  page.on('requestfinished',req=>{
   if(paths.includes(new URL(req.url()).pathname))finished.push(req)
  })
  const collect=async trial=>{
   const sample=await page.evaluate(record,{...trial,base:s.base})
   const deadline=Date.now()+5000
   while(finished.length<sample.resources.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20))
   const network=[]
   for(const req of finished.splice(0)){
    const res=await req.response()
    assert(res?.ok())
    const path=new URL(req.url()).pathname.split('/').pop()
    assert.equal(req.method(),path==='branch'?'POST':'GET')
    network.push({path,status:res.status(),ms:req.timing().responseEnd})
   }
   assert.deepEqual(network.map(r=>r.path).sort(),sample.resources.map(r=>r.path).sort())
   return {...sample,network}
  }
  async function toShort(){
   const status=await page.evaluate(async ({base,leafId})=>{
    window.startSwitch('Alternative ready.')
    const r=await fetch(base+'/branch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({leafId})})
    await r.arrayBuffer()
    return r.status
   },{base:s.base,leafId:s.alternate})
   assert.equal(status,200)
   const trial=await mark(page)
   await alt.waitFor()
   await prev.waitFor()
   assert(await prev.isEnabled())
   await feed.getByText('History ready.',{exact:true}).waitFor()
   assert.equal(await orig.count(),0)
   await frames(page)
   return collect(trial)
  }
  const first=await toShort()
  assert(first.resources.some(e=>e.path==='branch'))
  assert(first.reads.every(r=>r.tip===s.alternate && Number.isFinite(r.decoded)))
  const result={initial,first}
  await prev.evaluate((el,target)=>el.addEventListener('pointerdown',()=>window.startSwitch(target),{once:true}),s.target)
  await prev.click()
  const view=await mark(page)
  await orig.waitFor()
  assert.equal(await alt.count(),0)
  await frames(page)
  result.button=await collect(view)
  assert(result.button.resources.some(e=>e.path==='branch'))
  result.repeat=await toShort()
  const compact=mode==='compact'||mode==='both'
  if(!compact){
   assert.deepEqual(first.reads.map(r=>r.path),variant?['messages']:[])
   assert.equal(result.button.reads.length,0)
   assert.equal(result.repeat.reads.length,0)
  }else{
   for(const stage of ['first','button','repeat']){
    const reads=result[stage].reads
    assert.deepEqual(reads.map(r=>r.path),['history'])
    for(const r of reads){
     assert(r.compact)
     assert.equal(r.tip,stage==='button'?s.leaf:s.alternate)
     assert.equal(r.count,stage==='button'?s.windowRows:5)
    }
   }
  }
  const seen=await page.evaluate(async()=>Promise.all(window.snapshots.map(async data=>{
   const bytes=new TextEncoder().encode(JSON.stringify(data.messages))
   const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)).toHex()
   return {digest,tip:data.activeLeafId,branchOnly:data.branchOnly??false,earlier:data.hasEarlier??false}
  })))
  const long={digest:variant?s.windowDigest:s.fullDigest,tip:s.leaf,branchOnly:false,earlier:!!variant}
  const short={digest:compact?s.shortDigest:s.fullDigest,tip:s.alternate,branchOnly:compact,earlier:false}
  assert.deepEqual(seen,[...Array(initialCount).fill(long),...(compact?[short,long,short]:variant?[short]:[])])
  const all=await orx.api(s.base+'/messages')
  assert.equal(all.activeLeafId,s.alternate)
  assert.equal(hash(JSON.stringify(all.messages)),s.fullDigest)
  assert.deepEqual(errors,[])
  return result
 }catch(e){console.error('CHECK',variant,mode,await page.evaluate(()=>[window.mark,window.reads,performance.getEntriesByType("resource").map(e=>[new URL(e.name).pathname,e.startTime,e.responseEnd]),document.querySelector('[role=feed]')?.innerText.slice(-240)]));throw e}
 finally{await page.close()}
}
const binaries={p2:process.env.ORX_E2E_BINARY,live:process.env.WINDOW_BINARY,index:process.env.INDEX_BINARY,compact:process.env.COMPACT_BINARY,both:process.env.BOTH_BINARY}
const keys=Object.keys(binaries)
if(smoke)keys.splice(2,2)
const builds=keys.map(k=>hash(readFileSync(binaries[k])))
console.log('BINARIES',JSON.stringify(builds))
assert.deepEqual(builds.slice(0,2),['98bd56edf2400d27a21842e3ed057e49e7615bbc25d98ebb37dc474d562c5d21','fa39b1792d6ef5b5137c3e6a63afb4a6f575428fbd82a0b3ed815abbf21a38ef'])
assert.equal(new Set(builds).size,keys.length)
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('interactive')
 const s=await seed('early',project)
 assert.equal(done,sum)
 phase('compare',uiRounds*keys.length,'cases')
 let step=0
 const pairs=[]
 for(let j=0;j<uiRounds;j++){
  const samples={}
  const order=[0,1,4,2,3].map(i=>keys[(i+Math.floor(j/2))%5])
  for(const key of smoke?keys:j%2?order.reverse():order){
   console.log('BEGIN',j,key)
   await orx.restart('SIGTERM',{binary:binaries[key]})
   const html=hash(await (await fetch(orx.url)).text())
   const dist=smoke&&key==='both'?resolve(root,'ui/dist/index.html'):resolve(binaries[key],'../dist/index.html')
   assert.equal(html,hash(readFileSync(dist)))
   const all=await orx.api(s.base+'/messages')
   assert.equal(hash(JSON.stringify(all.messages)),s.fullDigest)
   const sample=await measure(s,Number(key!=='p2'),key)
   samples[key]=sample
   console.log('SWITCH',JSON.stringify({j,key,html,...sample}))
   report({step:++step})
  }
  pairs.push(samples)
  const m={}
  for(const key of keys){
   for(const path of ['first','button','repeat']){
    m[key+'_'+path]=stats(pairs.map(pair=>pair[key][path].elapsed)).p50
   }
  }
  report({step,m})
 }
}finally{await browser.close();await orx?.close();await outside.close();await agent.close()}
