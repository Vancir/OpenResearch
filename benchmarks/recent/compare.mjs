import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,statSync,cpSync,mkdtempSync,rmSync,mkdirSync,openSync,readSync,closeSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
const smoke=process.argv.includes('--smoke'),local=process.argv.includes('--local')
assert(!local||smoke)
const binary=key=>resolve(local?'target/debug/orx':key+'/orx')
process.env.ORX_E2E_BINARY=binary('next')
process.env.TEST_PARALLEL_INDEX='35'
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const browser=await chromium.launch()
const temp=mkdtempSync(resolve('e2e','.recent-'))
cpSync('e2e/src',temp,{recursive:true})
function patch(file,from,to){
 const name=resolve(temp,file),s=readFileSync(name,'utf8')
 assert.equal(s.split(from).length,2)
 writeFileSync(name,s.replace(from,()=>to))
}
patch('fake-agent.ts','← ${line}', '← ${Date.now()} ${line}')
if(!local)patch('orx.ts',"realpathSync(mkdtempSync('/tmp/orx-e2e-'))",'realpathSync(process.env.ORX_BENCH_ROOT!)')
const {startOrx}=await import(resolve(temp,'orx.ts'))
const rounds=smoke?1:12
const report=o=>console.log(smoke?'CHECK':'::orx::',JSON.stringify(o))
const points={}
let step=0
const root='/api/chat/sessions/'
function lines(file,off){
 const fd=openSync(file,'r')
 try{
  const b=Buffer.alloc(statSync(file).size-off)
  assert.equal(readSync(fd,b,0,b.length,off),b.length)
  return b.toString().split('\n')
 }finally{closeSync(fd)}
}
async function idle(orx,path){
 for(let i=0;i<1500;i++){
  const {session}=await orx.api(path)
  if(!session.busy)return session
  await delay(20)
 }
 throw Error('session did not finish')
}
function observe(answer){
 window.probe={}
 const r=window.probe,now=()=>performance.timeOrigin+performance.now()
 window.addEventListener('keydown',function start(e){
  if(!e.isTrusted||e.key!=='Enter')return
  window.removeEventListener('keydown',start,true)
  r.enter=now()
  function frame(){
   const p=[...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent===answer)
   if(p?.checkVisibility()){
    const b=p.getBoundingClientRect(),a=p.closest('.chat-thread').getBoundingClientRect()
    if(b.height>0&&b.width>0&&b.top>=Math.max(a.top,0)&&b.bottom<=Math.min(a.bottom,innerHeight)){
     if(r.first){r.done=now();return}
     r.first=now()
    }else r.first=null
   }else r.first=null
   requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
 },true)
}
async function visit(orx,agent,project,key,j,shape){
 const create=async()=>(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const id=await create(),path=root+id,writer=root+await create()
 const count=shape==='short'?0:smoke?6:256
 for(let i=1;i<=count;i++){
  await orx.api(path+'/shell',{command:"printf '%015000d' "+i})
 }
 const seed='Initial fixed input.'
 agent.script('Initial fixed input.',[{say:'Seed confirmed.'}])
 await orx.api(path+'/message',{text:seed})
 const state=await idle(orx,path)
 const native=state.nativeConfiguration.sessionId
 assert(native&&state.activeLeafId)
 const start=lines(orx.agentLog,0).filter(s=>s.includes(' ← ')&&s.includes(native)&&s.includes('session/prompt')&&s.includes(seed))
 assert.equal(start.length,1)
 const request=JSON.parse(start[0].slice(start[0].indexOf('{')))
 const bytes=Buffer.byteLength(request.params.prompt.map(p=>p.text??'').join(''))
 assert(count?bytes>count*15000:bytes<128)
 const pid=start[0].split(' ')[0]
 const page=await browser.newPage({viewport:{width:1440,height:960}})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 try{
  await page.goto(orx.url+'/projects/'+project.id+'/tasks/'+id)
  const panel=page.locator('.chat-thread')
  const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
  let prior=state.activeLeafId
  const leaves=[]
  await panel.getByText('Seed confirmed.',{exact:true}).waitFor()
  let history
  for(let rank=1;rank<=3;rank++){
   assert.equal((await orx.api(path)).session.activeLeafId,prior)
   const text='Read checkpoint '+rank+'.',answer='Visible checkpoint '+rank+'.'
   agent.script(text,[{say:answer}])
   await box.fill(text)
   await page.evaluate(observe,answer)
   const off=statSync(orx.log).size,logStart=statSync(orx.agentLog).size
   const dispatch=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname===path+'/message').then(async()=>{
    const a=Date.now()
    await orx.api(writer,{title:text},'PATCH')
    return [a,Date.now()]
   })
   const [[a,b]]=await Promise.all([dispatch,box.press('Enter')])
   await page.waitForFunction(()=>window.probe.done,null,{timeout:20000})
   const {enter,first,done}=await page.evaluate(()=>window.probe)
   const final=await idle(orx,path)
   assert.equal(final.nativeConfiguration.sessionId,native)
   assert.equal((await orx.api(writer)).session.title,text)
   const got=lines(orx.agentLog,logStart).filter(s=>s.includes(' ← ')&&s.includes('session/prompt')&&s.includes(native))
   assert.equal(got.length,1)
   const reused=got[0].split(' ')[0]===pid
   assert(reused)
   const received=Number(got[0].split(' ')[2])
   const packet=JSON.parse(got[0].slice(got[0].indexOf('{')))
   assert.equal(packet.params.prompt.length,1)
   assert.equal(packet.params.prompt[0].text.replace(/^msg_[0-9a-f-]+\n/,''),text)
   assert(enter<=received+2&&received<=first+2&&first<=done)
   const checks=lines(orx.log,off).filter(line=>line.startsWith('LOOKUP '+id+' '+prior+' ')).map(line=>{
    const [,,msg,start,ns]=line.split(' ')
    assert.equal(msg,prior)
    return {offset:Number(start)/1000-enter,ms:Number(ns)/1e6}
   }).filter(c=>c.offset>=-2&&c.offset<=received-enter+2)
   if(!local)assert(checks.length,'missing lookup for previous reply')
   assert.notEqual(final.activeLeafId,prior)
   const after=statSync(orx.log).size
   history=(await orx.api(path+'/messages')).messages
   assert.equal(history.length,count+2+rank*2)
   assert.equal(history[count+1].id,state.activeLeafId)
   assert.equal(history.at(-1).id,final.activeLeafId)
   let recheck
   if(!local){
    const seedId=state.activeLeafId
    const read=()=>lines(orx.log,after).slice(0,-1)
    const marker='RECHECK '+id+' '+seedId+' '
    for(let i=0;i<100&&!read().some(s=>s.startsWith(marker));i++)await delay(10)
    const log=read()
    const measured=log.filter(s=>s.startsWith(marker))
    assert.equal(measured.length,1)
    const timed=log.filter(s=>s.startsWith('LOOKUP '+id+' '+seedId+' '))
    assert.equal(timed.length,1)
    const [,,,position,ns,pending]=measured[0].split(' ')
    assert.equal(Number(position),rank+1)
    assert.equal(pending,'0')
    recheck=Number(timed[0].split(' ')[4])/1e6
    assert(recheck>0&&recheck<=Number(ns)/1e6)
   }
   prior=final.activeLeafId
   leaves.push(prior)
   const row={key,j,shape,bytes,rank,reused,recheck,lookup:checks[0]?.ms,checks,prompt:received-enter,first:first-enter,visible:done-enter,
    write:b-a,overlap:Math.max(0,Math.min(b,first)-Math.max(enter,a))}
   console.log(smoke?'SMOKE_FIXED':'FIXED',JSON.stringify(row))
   const m={}
   for(const k of ['lookup','prompt','visible','write','recheck']){
    if(local&&['lookup','recheck'].includes(k))continue
    const name=[key,shape,rank,k].join('_')
    const list=points[name]??=[]
    list.push(row[k])
    const values=list.toSorted((x,y)=>x-y)
    m[name]=(values[list.length>>1]+values[(list.length-1)>>1])/2
   }
   report({step:++step,m})
  }
  assert.equal(history.length,count+8)
  assert.equal(new Set(leaves).size,3)
  assert(history[count].parts.some(p=>p.text===seed))
  assert.equal(history[count+1].id,state.activeLeafId)
  for(const [i,leaf] of leaves.entries()){
   const user=history.find(m=>m.id===history.find(x=>x.id===leaf).parentId)
   assert(user.role==='user'&&user.parentId===(leaves[i-1]??state.activeLeafId))
  }
  assert.deepEqual(history.filter(m=>m.role==='assistant').map(m=>m.parts.map(p=>p.text??'').join('')),
   ['Seed confirmed.',...[1,2,3].map(i=>'Visible checkpoint '+i+'.')])
  assert.deepEqual(errors,[])
 }finally{await page.close()}
}
try{
 report({phase:'send',step:0,of:rounds*12,unit:'sends'})
 for(let j=0;j<rounds;j++)for(const key of j%2?['next','current']:['current','next']){
  const agent=await startAgentScripts(),outside=await startOutside()
  let orx
  try{
   if(!local)mkdirSync(process.env.ORX_BENCH_ROOT,{recursive:true})
   orx=await startOrx({agent,outside,binary:binary(key),env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
   await orx.onboard()
   const project=await orx.createProject('fixed')
   for(const shape of j%4<2?['short','wide']:['wide','short'])await visit(orx,agent,project,key,j,shape)
   assert.deepEqual(agent.finish(),[])
  }finally{
   try{
    await orx?.close()
    if(orx&&/^\/(?:private\/)?(?:tmp\/orx-e2e-|data\/local2\/songliu\/e)[a-zA-Z0-9]{6}$/.test(orx.root))rmSync(orx.root,{recursive:true})
   }finally{await outside.close();await agent.close()}
  }
 }
 console.log('FIXED_VERIFIED',step)
}finally{await browser.close();rmSync(temp,{recursive:true})}
