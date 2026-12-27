import {createRequire} from 'node:module'
import {loadavg} from 'node:os'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root=process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
const {chromium}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='27'
process.env.ORX_E2E_BINARY=resolve(root,process.argv.includes('--smoke')?'target/debug/orx':'base/orx')
const {startAgentScripts}=await import(resolve(root,'e2e/src/agent.ts'))
const {startOutside}=await import(resolve(root,'e2e/src/outside.ts'))
const {startOrx}=await import(resolve(root,'e2e/src/orx.ts'))
const {send}=await import(resolve(root,'e2e/src/test.ts'))
const hash=b=>createHash('sha256').update(b).digest('hex')
const frames=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(performance.now())))))
function capture(target) {
 window.detect=(wanted,inView,allowHead=false,first=null)=>{
  const start=performance.now()
  window.mark=null
  const tick=()=>{
   const feed=document.querySelector('[role="feed"]')
   if(feed){
    const walker=document.createTreeWalker(feed,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
     const text=walker.currentNode
     if(text.textContent.trim()!==wanted && (!allowHead || !(text.textContent.trim()==='Path '+wanted.slice(4)+' ready.')))continue
     const r=text.parentElement.getBoundingClientRect()
     if(!r.height || !r.width)continue
     if(inView && (r.bottom<=0 || r.top>=innerHeight || !text.parentElement.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))))continue
     const found=performance.now(), match=text.textContent.trim()
     requestAnimationFrame(()=>{
      const el=text.parentElement
      const box=el?.getBoundingClientRect()
      if(box?.height && text.textContent.trim()===match && el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))){
       const end=performance.now()
       if(match!==wanted){
        const thread=document.querySelector('.chat-thread')
        thread.scrollTop=thread.scrollHeight
        window.detect(wanted,true,false,{start,found,match,end})
       }else{
        window.mark=first?{...first,tail:end-first.start,scrollTime:end-first.end}:{start,found,match,end,tail:end-start,scrollTime:0}
       }
      }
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
const lengths=smoke?[4,64,65]:[4,63,64,65,128,129]
const total=smoke?208:1024
const rounds=smoke?1:12
const binaries=smoke?{next:process.env.ORX_E2E_BINARY}:{base:process.env.ORX_E2E_BINARY,compact:resolve(root,'compact/orx'),next:resolve(root,'next/orx')}
phase('seed',total,'messages')
const {readFileSync,rmSync}=await import('node:fs')
const builds=Object.values(binaries).map(f=>hash(readFileSync(f)))
console.log('HASH',hash(readFileSync(process.argv[1])),JSON.stringify(builds))
assert.equal(new Set(builds).size,builds.length)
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
 window.startSwitch=(target,allowHead)=>{
  performance.clearResourceTimings()
  window.reads=[]
  window.detect(target,true,allowHead)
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
async function switches(s,key,lenToPost){
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 page.setDefaultTimeout(15000)
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 try{
  const start=lenToPost?s.root:s.branches[64]
  await s.switchTo(start.leaf)
  await page.addInitScript(capture,start.target)
  await page.addInitScript(arm,{base:s.base})
  await page.goto(s.url)
  await mark(page)
  await page.waitForLoadState('networkidle')
  const feed=page.getByRole('feed')
  const trials=[]
  for(const len of lenToPost?[lenToPost,0,lenToPost]:[65,64,65,64]){
   const to=len?s.branches[len]:s.root
   if(lenToPost){
    await page.evaluate(async({base,to})=>{
     window.startSwitch(to.target,false)
     const response=await fetch(base+'/branch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({leafId:to.leaf})})
     if(!response.ok)throw Error(await response.text())
     await response.arrayBuffer()
    },{base:s.base,to})
   }else{
   const prev=len===65?64:65
   const button=feed.getByRole('button',{name:len===65?'Next version':'Previous version',exact:true})
   await page.locator('.chat-thread').evaluate(el=>el.scrollTop=0)
   await feed.getByText('Path '+prev+' ready.',{exact:true}).waitFor()
   await button.evaluate((el,target)=>el.addEventListener('pointerdown',()=>window.startSwitch(target,true),{once:true}),to.target)
   await button.click()
   }
   const view=await mark(page)
   await frames(page)
   const m=await page.evaluate(record,{base:s.base,...view})
   const reads=m.reads.map(r=>[r.path,r.count])
   for(const r of m.reads) assert.equal(r.tip,to.leaf)
   assert(Math.abs(m.elapsed+view.scrollTime-view.tail)<1e-6)
   trials.push({len,match:view.match,ms:m.elapsed,tail:view.tail,scrollTime:view.scrollTime,reads,bytes:m.resources.filter(r=>r.path!=='branch').reduce((n,r)=>n+r.bytes,0)})
   if(lenToPost)await feed.getByText(view.match,{exact:true}).waitFor()
   const other=lenToPost?(len?s.root:s.branches[lenToPost]):s.branches[len===65?64:65]
   assert.equal(await feed.getByText(other.target,{exact:true}).count(),0)
   if(!lenToPost){
    await feed.getByText(to.target,{exact:true}).waitFor()
    assert(view.tail>=m.elapsed)
   }
  }
  const all=await s.full()
  assert.equal(all.activeLeafId,s.branches[lenToPost||64].leaf)
  assert.equal(hash(JSON.stringify(all.messages)),s.digest)
  assert.deepEqual(errors,[])
  return trials
 }catch(err){
  console.log('FAIL',key,await page.evaluate(()=>[window.mark,window.reads,document.querySelector('[role=feed]')?.innerText.slice(0,170),document.querySelector('[role=feed]')?.innerText.slice(-170)]))
  throw err
 }finally{await page.close()}
}
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('buttons')
 const s=await seed(project)
 const orders=[['base','compact','next'],['next','compact','base'],['compact','next','base'],['base','next','compact'],['next','base','compact'],['compact','base','next']]
 const acc={}
 let step=0
 phase('clicks',rounds*Object.keys(binaries).length*2,'visits')
 for(let j=0;j<rounds;j++){
  for(const key of smoke?['next']:orders[j%6]){
   console.log('LOAD',JSON.stringify({j,key,load:loadavg()}))
   await orx.restart('SIGTERM',{binary:binaries[key]})
   if(!smoke)assert.equal(hash(await (await fetch(orx.url)).text()),hash(readFileSync(resolve(root,key,'index.html'))))
   const cases=[null,4]
   for(const len of j%2?cases.reverse():cases){
    const trials=await switches(s,key,len)
    const scope=len??'button'
    const row={j,key,scope,trials,back:trials[1].ms,tail:trials.reduce((n,r)=>n+r.tail,0),first:trials[0].ms,repeat:trials[2].ms,sum:trials.reduce((n,r)=>n+r.ms,0),requests:trials.reduce((n,r)=>n+r.reads.length,0),bytes:trials.reduce((n,r)=>n+r.bytes,0)}
    console.log('SWITCH',JSON.stringify(row))
    const m={}
    for(const metric of scope==='button'?['repeat','sum','tail','bytes']:['back','sum']){
     const id=key+'_'+scope+'_'+metric
     const values=acc[id]??=[]
     values.push(row[metric])
     m[id]=stats(values).p50
    }
    report({step:++step,m})
   }
  }
 }
}finally{await browser.close();await orx?.close();await outside.close();await agent.close()
 if(orx && /^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root)) rmSync(orx.root,{recursive:true})}
