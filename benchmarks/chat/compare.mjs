import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root=process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
const {chromium}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='27'
process.env.ORX_E2E_BINARY=resolve(root,'base/orx')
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
const lengths=smoke?[4,65]:[4,63,64,65,128,129]
const total=smoke?148:1024
const rounds=smoke?1:12
const binaries={base:process.env.ORX_E2E_BINARY,next:resolve(root,'next/orx')}
phase('seed',total,'messages')
const {readFileSync}=await import('node:fs')
const builds=Object.values(binaries).map(f=>hash(readFileSync(f)))
console.log('HASH',hash(readFileSync(process.argv[1])),JSON.stringify(builds))
assert.notEqual(builds[0],builds[1])
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
let orx,done=0
const p=(xs,q)=>[...xs].sort((a,b)=>a-b)[Math.ceil(q*xs.length)-1]
const stats=xs=>({p50:(p(xs,.5)+[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)])/2,p95:p(xs,.95)})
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
async function seed(project){
 const id=(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const base='/api/chat/sessions/'+id
 const url=orx.url+'/projects/'+project.id+'/tasks/'+id
 const page=await browser.newPage()
 const full=()=>orx.api(base+'/messages')
 const tick=k=>{done+=k;if(done%16===0||done===total)report({step:done})}
 const shell=async command=>{await orx.api(base+'/shell',{command});tick(1)}
 const switchTo=leafId=>orx.api(base+'/branch',{leafId})
 const big=i=>"printf '%015000d' "+i
 const branches={}
 try{
  await page.goto(url)
  agent.script('Start the comparison.',[{say:'History ready.'}])
  await send(page,'Start the comparison.')
  const stop=page.getByRole('button',{name:'Stop',exact:true})
  await page.getByText('History ready.',{exact:true}).waitFor()
  await stop.waitFor({state:'hidden'})
  tick(2)
  await shell('echo Main-root')
  const main=(await full()).activeLeafId
  const extra=smoke?0:32
  const before=total-lengths.reduce((s,len)=>s+len-2,0)-65-extra
  while(done<before)await shell(big(done))
  for(const length of lengths){
   await switchTo(main)
   const text='Choose path '+length+'.'
   const reply='Path '+length+' ready.'
   agent.script(text,[{say:reply}])
   await orx.api(base+'/fork',{messageId:main,text})
   await page.getByRole('feed').getByText(reply,{exact:true}).waitFor({timeout:30000})
   await stop.waitFor({state:'hidden'})
   tick(2)
   const target=length===4?reply:'tip-'+length
   for(let i=4;i<length;i++){
    if(length===128&&i===100){
     const resume=(await full()).activeLeafId
     await switchTo(main)
     for(let k=0;k<extra;k++)await shell(big(done))
     await switchTo(resume)
    }
    await shell(i===length-1?'echo '+target:length===129&&i>=66?big(done):'echo part-'+length+'-'+i)
   }
   branches[length]={target,leaf:(await full()).activeLeafId}
  }
  await switchTo(main)
  for(let i=0;i<65;i++)await shell('echo main-'+i)
  const snapshot=await full()
  const rows=snapshot.messages
  const root={target:'main-64',leaf:snapshot.activeLeafId}
  assert.equal(rows.length,total)
  assert.equal(done,total)
  const byId=new Map(rows.map(r=>[r.id,r]))
  function path(leaf){
   const ids=[]
   for(let id=leaf;id;id=byId.get(id).parentId){
    assert(ids.length<total)
    ids.push(id)
   }
   return ids.reverse()
  }
  for(const length of lengths)assert.equal(path(branches[length].leaf).length,length)
  assert.equal(path(root.leaf).length,total-lengths.reduce((s,len)=>s+len-2,0))
  const digest=hash(JSON.stringify(rows))
  console.log('TREE',JSON.stringify({total,digest,bytes:Buffer.byteLength(JSON.stringify(snapshot)),lengths,root:path(root.leaf).length}))
  return {branches,root,rows,base,url,digest,path,switchTo,full}
 }finally{await page.close()}
}
function check(data,s,tip,key){
 assert.equal(data.activeLeafId,tip.leaf)
 const ids=data.messages.map(r=>r.id)
 const have=new Set(ids)
 assert.equal(have.size,ids.length)
 assert.deepEqual(data.messages,s.rows.filter(m=>have.has(m.id)))
 const path=s.path(tip.leaf)
 const active=path.filter(id=>have.has(id))
 assert.deepEqual(active,path.slice(-active.length))
 assert(active.length>=Math.min(64,path.length))
 assert.equal(!!data.hasEarlier,active.length<path.length)
 const projected=path.length<=64?path.length+lengths.length:path.length===65?(key==='base'?total:65+lengths.length):path.length===128&&key==='base'?288:path.length===129&&key==='base'?129:64
 assert.equal(ids.length,projected)
 assert.equal(active.length,path.length===65?path.length:Math.min(path.length,64))
 if(active.length===path.length){
  const siblings=s.rows.filter(m=>m.parentId===path[1]&&m.role==='user')
  assert.equal(siblings.length,lengths.length+1)
  assert(siblings.every(m=>have.has(m.id)))
 }
 return {rows:ids.length,active:active.length,offPath:ids.length-active.length,bytes:Buffer.byteLength(JSON.stringify(data)),digest:hash(JSON.stringify(data.messages))}
}
async function truth(s,tip,key){
 await s.switchTo(tip.leaf)
 const page=await orx.api(s.base+'/history?compact=true')
 const info=check(page,s,tip,key)
 const times=[]
 for(let i=0;i<8;i++){
  const start=performance.now()
  const res=await fetch(orx.url+s.base+'/history?compact=true')
  const bytes=await res.arrayBuffer()
  const ms=performance.now()-start
  assert.equal(res.status,200)
  assert.equal(bytes.byteLength,info.bytes)
  if(i)times.push(ms)
 }
 info.http=times
 if(page.hasEarlier){
  const cursor=page.messages[0].id
  const again=await orx.api(s.base+'/history?from='+cursor+'&compact=true')
  assert.deepEqual(again.messages,page.messages)
  assert.equal(again.activeLeafId,tip.leaf)
  assert.equal(again.hasEarlier,page.hasEarlier)
  let prior=page
  const rows=[...page.messages]
  let pages=1
  while(prior.hasEarlier){
   const before=prior.messages[0].id
   prior=await orx.api(s.base+'/history?before='+before+'&compact=true')
   assert.equal(prior.activeLeafId,tip.leaf)
   assert.equal(prior.pageBefore,before)
   assert(prior.messages.length>0)
   rows.unshift(...prior.messages)
   pages++
   assert(rows.length<=total)
  }
  if(key==='base')assert.deepEqual(rows,s.rows)
  else {
   const path=s.path(tip.leaf)
   const parents=new Set(path.map(id=>s.rows.find(m=>m.id===id).parentId))
   const wanted=s.rows.filter(r=>path.includes(r.id)||r.role==='user'&&parents.has(r.parentId)).map(r=>r.id)
   assert.deepEqual(rows.map(r=>r.id).sort(),wanted.sort())
   assert.deepEqual(rows.filter(r=>path.includes(r.id)).map(r=>r.id),path)
  }
  info.pages=pages
 }
 return info
}
async function screen(s,key,tip,expected){
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 try{
  await s.switchTo(s.root.leaf)
  await page.addInitScript(capture,s.root.target)
  await page.addInitScript(arm,{base:s.base})
  await page.goto(s.url)
  const open=(await mark(page)).end
  await page.waitForFunction(()=>window.composerReady>0)
  await page.waitForLoadState('networkidle')
  const initial=await page.evaluate(base=>performance.getEntriesByType('resource').filter(e=>[base+'/messages',base+'/history'].includes(new URL(e.name).pathname)).map(e=>e.decodedBodySize),s.base)
  assert(initial.length&&initial.every(b=>b>0))
  const feed=page.getByRole('feed')
  const want=Array(initial.length).fill(s.root.leaf)
  const change=async(to,from)=>{
   const status=await page.evaluate(async({base,to})=>{
    window.startSwitch(to.target)
    const r=await fetch(base+'/branch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({leafId:to.leaf})})
    await r.arrayBuffer()
    return r.status
   },{base:s.base,to})
   assert.equal(status,200)
   const trial=await mark(page)
   await feed.getByText(to.target,{exact:true}).waitFor()
   assert.equal(await feed.getByText(from.target,{exact:true}).count(),0)
   await frames(page)
   const m=await page.evaluate(record,{base:s.base,...trial})
   for(const read of m.reads){
    assert.equal(read.tip,to.leaf)
    want.push(to.leaf)
   }
   return {elapsed:m.elapsed,resources:m.resources,reads:m.reads.map(r=>[r.path,r.count]),bytes:m.resources.reduce((sum,r)=>sum+(r.path==='branch'?0:r.bytes),0)}
  }
  const first=await change(tip,s.root)
  const back=await change(s.root,tip)
  const repeat=await change(tip,s.root)
  const partial=expected.get(tip.leaf).rows<total
  assert.deepEqual(first.reads,[['history',expected.get(tip.leaf).rows]])
  assert.deepEqual(back.reads,partial?[['history',expected.get(s.root.leaf).rows]]:[])
  assert.deepEqual(repeat.reads,partial?[['history',expected.get(tip.leaf).rows]]:[])
  let button
  if(tip===s.branches[4]){
   const prev=feed.getByRole('button',{name:'Previous version',exact:true})
   await prev.evaluate((el,target)=>el.addEventListener('pointerdown',()=>window.startSwitch(target),{once:true}),s.root.target)
   await prev.click()
   const view=await mark(page)
   await feed.getByText(s.root.target,{exact:true}).waitFor()
   assert.equal(await feed.getByText(tip.target,{exact:true}).count(),0)
   await frames(page)
   button=await page.evaluate(record,{base:s.base,...view})
   assert(button.reads.length>0)
   for(const read of button.reads){
    assert.equal(read.tip,s.root.leaf)
    want.push(s.root.leaf)
   }
  }
  const checks=await page.evaluate(async()=>Promise.all(window.snapshots.map(async data=>{
   const b=new TextEncoder().encode(JSON.stringify(data.messages))
   return [data.activeLeafId,new Uint8Array(await crypto.subtle.digest('SHA-256',b)).toHex()]
  })))
  assert.deepEqual(checks.map(r=>r[0]),want)
  for(const [leaf,digest] of checks)assert.equal(digest,expected.get(leaf).digest)
  const all=await s.full()
  assert.equal(all.activeLeafId,button?s.root.leaf:tip.leaf)
  assert.equal(hash(JSON.stringify(all.messages)),s.digest)
  assert.deepEqual(errors,[])
  return {initial,open,first,back,repeat,button,sum:first.elapsed+back.elapsed+repeat.elapsed,bytes:initial.reduce((a,b)=>a+b,0)+first.bytes+back.bytes+repeat.bytes}
 }catch(err){
  console.error('CHECK',key,tip,await page.evaluate(()=>[window.mark,window.reads,document.querySelector('[role=feed]')?.innerText.slice(-160)]))
  throw err
 }finally{await page.close()}
}
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('interactive')
 const s=await seed(project)
 const expected={}
 console.log('BROWSER',browser.version())
 phase('verify',(lengths.length+1)*2,'tips')
 let step=0
 for(const [key,binary] of Object.entries(binaries)){
  await orx.restart('SIGTERM',{binary})
  expected[key]=new Map()
  for(const len of ['root',...lengths]){
   const tip=len==='root'?s.root:s.branches[len]
   const info=await truth(s,tip,key)
   expected[key].set(tip.leaf,info)
   console.log('TIP',JSON.stringify({key,len,...info}))
   report({step:++step})
  }
 }
 phase('compare',rounds*lengths.length*2,'cases')
 step=0
 const acc={}
 for(let j=0;j<rounds;j++){
  const offset=j%lengths.length
  const order=lengths.slice(offset).concat(lengths.slice(0,offset))
  for(const key of j%2?['next','base']:['base','next']){
   const binary=binaries[key]
   await orx.restart('SIGTERM',{binary})
   assert.equal(hash(await (await fetch(orx.url)).text()),hash(readFileSync(resolve(root,key,'index.html'))))
   for(const len of order){
    console.log('BEGIN',j,key,len)
    const sample=await screen(s,key,s.branches[len],expected[key])
    console.log('EDGE',JSON.stringify({j,key,len,...sample}))
    const metric=key+'_'+len
    const values=acc[metric]??=[]
    values.push(sample.sum)
    const m={[metric]:stats(values).p50}
    if(sample.button){
     const times=acc[key+'_click']??=[]
     times.push(sample.button.elapsed)
     m[key+'_click']=stats(times).p50
    }
    report({step:++step,m})
   }
  }
 }
}finally{await browser.close();await orx?.close();await outside.close();await agent.close()}
