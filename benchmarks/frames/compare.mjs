import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,writeFileSync,cpSync,mkdtempSync,existsSync,rmSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const small=process.argv.includes('--smoke')
process.env.ORX_E2E_BINARY=resolve('next/orx')
process.env.ORX_BENCH_WATCH='current'
process.env.TEST_PARALLEL_INDEX='36'
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const browser=await chromium.launch()
const harness=mkdtempSync(resolve('e2e','.frames-'))
cpSync('e2e/src',harness,{recursive:true})
const agentFile=resolve(harness,'fake-agent.ts')
let code=readFileSync(agentFile,'utf8')
function replace(key,value){
 assert.equal(code.split(key).length,2,key)
 code=code.replace(key,()=>value)
}
for(const arrow of ['←','→']){
 const marker='${process.pid} '+arrow
 replace(marker,marker+' ${Date.now()}')
}
function steps(token,stream,long=false){
 if(long){
  const start='Witness '+token+'. '
  const reply=start+'sample '.repeat(7022).slice(0,49151-start.length)+'.'
  return stream?reply.match(/.{2048}/g).map((say,i)=>({say,pace:i?40:0})):[{say:reply}]
 }
 const answer='Witness '+token+' begins. The reply is now complete.'
 return stream?[{say:answer.slice(0,22)},{say:answer.slice(22,35),pace:80},{say:answer.slice(35),pace:80}]:[{say:answer}]
}
const write='process.stdout.write(`${line}\\n`)'
replace(write,write+'\n  if(log && message.params?.update?.content?.text?.startsWith("Witness "))appendFileSync(log,process.pid+" wrote "+Date.now()+" "+message.params.update.content.text.slice(0,12)+"\\n")')
const say="if ('say' in step) update("
replace(say,"if ('pace' in step)await new Promise(done=>setTimeout(done,step.pace))\n      "+say)
writeFileSync(agentFile,code)
const {startOrx}=await import(resolve(harness,'orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside()
const route='/api/chat/sessions/'
const clock=()=>Number(process.hrtime.bigint())
const rounds=small?1:12
const report=value=>console.log((small?'SMOKE ':'::orx:: ')+JSON.stringify(value))
const median=a=>{const b=a.toSorted((x,y)=>x-y);return (b[Math.floor(b.length/2)]+b[Math.floor((b.length-1)/2)])/2}
let orx,project,archive,step=0
const metrics={},digests=new Map()
const create=async()=>route+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
async function idle(path){
 for(let n=0;n<1000;n++){
  if(!(await orx.api(path)).session.busy)return
  await delay(20)
 }
 throw Error('busy '+path)
}
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
async function reader(token){
 const path=await create(),file=resolve(orx.root,token+'.json'),out=file+'.pages'
 writeFileSync(file,JSON.stringify(archive))
 const command=[process.execPath,resolve(import.meta.dirname,'reader.mjs'),file,out].map(quote).join(' ')
 const text='Read until stopped '+token
 agent.script(text,[{run:command},{say:'Reader finished.'}])
 await orx.api(path+'/message',{text})
 for(let i=0;!existsSync(out+'.ready');i++){
  assert(i<450&&(await orx.api(path)).session.busy)
  await delay(25)
 }
 return {path,out}
}
function watch(){
 const Socket=window.WebSocket
 window.WebSocket=class extends Socket{
  constructor(...args){
   super(...args)
   this.addEventListener('message',event=>{
    const r=window.frameTest
    if(!r||typeof event.data!=='string'||!event.data.includes('chat.message'))return
    const now=performance.timeOrigin+performance.now()
    const {data,event:name,id:subscription}=JSON.parse(event.data)
    if(!name?.startsWith('chat.message')||data.sessionId!==r.id||data.message.role!=='assistant')return
    const chunk=data.message.parts.map(p=>p.text??'').join('')
    if(!r.ws&&!chunk.startsWith(r.label))return
    r.ws??=now
    if(name==='chat.message.append'&&(r.message!==data.message.id||r.subscription!==subscription))r.mismatch=true
    r.message=data.message.id
    r.subscription=subscription
    r.bytes+=new TextEncoder().encode(event.data).length
    const prior=r.text.length
    r.text=(name==='chat.message.append'?r.text:'')+chunk
    r.frames++
    if(r.text.length<prior||!r.answer.startsWith(r.text))r.mismatch=true
    if(r.text===r.answer)r.wireFull??=now
    if(data.message.completedAt!=null)r.closed=now
   })
  }
 }
}
function observe({answer,label,id,long}){
 const r=window.frameTest={answer,label,id,frames:0,bytes:0,text:''}
 const time=()=>performance.timeOrigin+performance.now()
 const target=()=>[...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith(label))
 window.addEventListener('keydown',function start(e){
  if(e.key!=='Enter'||!e.isTrusted)return
  window.removeEventListener('keydown',start,true)
  r.enter=time()
  const observer=new MutationObserver(()=>{
   const node=target()
   if(node)r.dom??=time()
   if(node?.textContent===answer){r.domFull=time();observer.disconnect()}
  })
  observer.observe(document.querySelector('.chat-thread'),{childList:true,subtree:true,characterData:true})
  const frame=()=>{
   const p=target()
   if(r.done&&time()-r.done>=1000){r.finished=true;return}
   if(p&&p.checkVisibility()){
    const b=p.getBoundingClientRect(),a=p.closest('.chat-thread').getBoundingClientRect()
    const top=Math.max(0,a.top),bottom=Math.min(innerHeight,a.bottom)
    r.bounds=[top,bottom,b.top,b.bottom]
    if(b.height>0&&b.width>0&&(long?b.bottom>top&&b.top<bottom:b.top>=top&&b.bottom<=bottom)){
     r.first??=time()
     if(p.textContent===answer){
      if(r.full)r.done??=time()
      else r.full=time()
      if(!long&&r.done){r.finished=true;return}
      if(long){
       const node=p.lastChild
       if(node?.nodeType!==Node.TEXT_NODE||!node.length)throw Error('unexpected final node')
       const range=document.createRange()
       range.setStart(node,node.length-1)
       range.setEnd(node,node.length)
       const glyph=range.getBoundingClientRect()
       const tail=glyph.height>0&&glyph.top>=top&&glyph.bottom<=bottom&&glyph.left>=0&&glyph.right<=innerWidth
       if(tail&&r.tail){r.tailStable=time();r.finished=true;return}
       r.tail=tail
      }
      requestAnimationFrame(frame)
      return
     }
    }
   }
   r.tail=false
   if(!r.done)r.full=null
   requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
 },true)
}
const lines=(file,offset)=>readFileSync(file).subarray(offset).toString().split('\n')
async function measure(page,path,j,key,lag,loaded,pid,native,long){
 const kind=long?'stream':'single'
 const token=String(step+1).padStart(4,'0'),label='Witness '+token
 const text='Controlled '+kind+' '+token
 const plan=steps(token,kind==='stream',long),answer=plan.map(p=>p.say).join('')
 if(long){
  assert.equal(Buffer.byteLength(answer),49152)
  assert.equal(plan.length,kind==='stream'?24:1)
 }
 if(lag)plan[0].pace=lag
 agent.script(text,plan)
 const bg=loaded?await reader(token):null
 const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
 await box.fill(text)
 const offset=statSync(orx.agentLog).size,serverOffset=statSync(orx.log).size
 await page.evaluate(observe,{label,answer,long,id:path.slice(route.length)})
 const dispatch=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname===path+'/message')
 let start,end,beforePress,afterDisplay
 try{
  if(bg){
   writeFileSync(bg.out+'.go','')
   for(let i=0;!existsSync(bg.out+'.active');i++){
    assert(i<2500,'first background page did not complete '+token)
    await delay(2)
   }
   start=await page.evaluate(()=>performance.timeOrigin+performance.now())
   beforePress=clock()
  }
  await Promise.all([dispatch,box.press('Enter')])
  await page.waitForFunction(()=>window.frameTest.finished&&window.frameTest.closed,null,{timeout:20000})
  if(bg){
   afterDisplay=clock()
   end=await page.evaluate(()=>performance.timeOrigin+performance.now())
  }
 }catch(error){
  const trace=await page.evaluate(()=>{
   const {answer,text,...rest}=window.frameTest
   const p=Array.from(document.querySelectorAll('.chat-thread p')).findLast(p=>p.textContent.startsWith(rest.label))
   const thread=document.querySelector('.chat-thread')
   return {...rest,wireLength:text.length,wireMatch:text===answer,domLength:p?.textContent.length,domMatch:p?.textContent===answer,
    scroll:[thread?.scrollTop,thread?.clientHeight,thread?.scrollHeight],box:p?.getBoundingClientRect().toJSON()}
  })
  const last=(await orx.api(path+'/history')).messages.at(-1)
  const stored=last.parts.map(p=>p.text??'').join('')
  console.error('FRAME_TIMEOUT',JSON.stringify({trace,storedLength:stored.length,storedMatch:stored===answer,role:last.role}))
  throw error
 }finally{if(bg)writeFileSync(bg.out+'.stop','')}
 const r=await page.evaluate(()=>window.frameTest)
 assert(r.wireFull<=r.domFull&&r.domFull<=r.full&&r.answer===answer&&r.text===answer,'missing or inconsistent full reply')
 delete r.answer
 delete r.text
 assert(!r.mismatch&&r.enter<=r.ws&&r.ws<=r.dom&&r.dom<=r.first&&r.first<=r.full&&r.full<=r.done,JSON.stringify(r))
 await idle(path)
 const last=(await orx.api(path+'/history')).messages.at(-1)
 assert.equal(last.role,'assistant')
 assert.equal(last.id,r.message)
 assert.equal(last.parts.map(p=>p.text??'').join(''),answer)
 const events=lines(orx.agentLog,offset)
 const got=events.filter(l=>l.includes(' ← ')&&l.includes('session/prompt')&&l.includes(text)&&l.includes(native))
 assert.equal(got.length,1)
 const [agentPid,,received]=got[0].split(' ')
 assert.equal(agentPid,pid)
 const output=events.filter(l=>l.startsWith(pid+' → ')&&l.includes('agent_message_chunk'))
 assert.equal(output.length,plan.length)
 const emitted=Number(output[0].split(' ')[2])
 const written=events.filter(l=>l.startsWith(pid+' wrote ')&&l.endsWith(' '+label))
 assert.equal(written.length,1)
 const wrote=Number(written[0].split(' ')[2])
 assert(wrote>=emitted)
 const row={j,key,lag,kind,loaded,long,length:answer.length,token,received:Number(received),emitted,wrote,finalOutput:Number(output.at(-1).split(' ')[2]),...r}
 {
  const trace=lines(orx.log,serverOffset)
  const arms=trace.filter(s=>s.startsWith('FRAME arm '+r.id+' '))
  assert.deepEqual(arms.map(s=>s.split(' ')[3]),[key])
  row.scans=trace.filter(s=>s.startsWith('FRAME scan '+r.id+' ')).map(s=>s.split(' ').slice(-2).map(Number))
  assert(row.scans.every(([a,b])=>a>=r.enter-2&&b>=a))
  row.scanning=row.scans.reduce((n,[a,b])=>n+Math.max(0,Math.min(b,r.first)-a),0)
  for(const stage of ['kept','line','parsed','notified','queued','dequeued','drained','accepted']){
   const line=trace.find(s=>s.startsWith('FRAME '+stage+' '+label+' '))
   if(line)row[stage]=Number(line.split(' ').at(-1))
  }
  const order=[row.emitted,row.line,row.parsed,row.notified,row.queued,row.dequeued??row.drained]
  if(row.dequeued!=null)order.push(row.accepted)
  for(const stage of ['applied','persisted','socket']){
   const line=trace.find(s=>s.startsWith('FRAME '+stage+' '+(stage==='applied'?label:last.id)+' '))
   assert(line,stage+' '+token)
   row[stage]=Number(line.split(' ').at(-1))
  }
  order.push(row.applied)
  assert(order.every((v,i)=>Number.isFinite(v)&&(!i||v>=order[i-1])),JSON.stringify(row))
  if(long){
   for(const stage of ['persisted','socket']){
    const matches=trace.filter(s=>s.startsWith('FRAME '+stage+' '+last.id+' ')&&s.split(' ').at(-2)==='49152')
    assert(matches.length,stage+' missing full output '+token)
    row[stage+'Full']=Number(matches[0].split(' ').at(-1))
   }
   assert(row.finalOutput<=row.persistedFull&&row.persistedFull<=row.socketFull&&row.socketFull<=r.wireFull+2,JSON.stringify(row))
  }
  assert(row.emitted<=row.applied&&row.applied<=row.persisted&&row.persisted<=row.socket&&row.socket<=row.ws+2,JSON.stringify(row))
 }
 if(bg){
  await idle(bg.path)
  const {begin,stop,pages,verified,results}=JSON.parse(readFileSync(bg.out))
  const coverage={token,start,enter:r.enter,first:r.first,done:r.done,end,begin,beforePress,afterDisplay,stop,pages,verified}
  assert(start<=r.first&&end>=r.done&&results.length>0,JSON.stringify(coverage))
  assert(pages>0&&pages+1===results.length&&verified>stop,JSON.stringify(coverage))
  assert(start<=r.enter&&begin<=beforePress&&beforePress<afterDisplay&&afterDisplay<=stop,JSON.stringify(coverage))
  for(const [i,p] of results.entries()){
   const index=i%(archive.ids.length/archive.limit)
   assert.equal(p.rows,archive.limit)
   if(!digests.has(index))digests.set(index,p.hash)
   assert.equal(digests.get(index),p.hash)
  }
  Object.assign(row,{start,end,pages,coverage})
 }
 row.visible=r.first-r.enter
 row.script=emitted-row.received
 assert(row.script>=lag-2)
 row.wait=row.applied-emitted
 row.overhead=r.first-emitted
 row.overlap=row.scans.reduce((n,[a,b])=>n+Math.max(0,Math.min(b,row.applied)-Math.max(emitted,a)),0)
 row.tailSeen=Number(!!row.tailStable)
 row.outputToWire=r.ws-emitted
 row.wireToDom=r.dom-r.ws
 row.toFrame=r.first-r.dom
 row.complete=r.done-r.enter
 row.finishToWire=r.wireFull-row.finalOutput
 console.log(small?'CHECK_FRAME':'FRAME',JSON.stringify(row))
 const m={}
 for(const field of ['visible','wait','complete','scanning']){
  const name=[key,long?'stream':lag,loaded?'load':'idle',field].join('_')
  const samples=metrics[name]??=[]
  samples.push(row[field])
  m[name]=median(samples)
 }
 report({step:++step,m})
}
try{
 orx=await startOrx({agent,outside,env:{ORX_E2E_AGENT_LOAD_MODELS:'1',ORX_TEST_SPEEDUP:'1'}})
 await orx.onboard()
 project=await orx.createProject('frames')
 const history=await create(),count=small?20:320
 report({phase:'seed',step:0,of:count,unit:'messages'})
 for(let i=0;i<count;i++){
  await orx.api(history+'/shell',{command:"printf '%08192d' "+i})
  if((i+1)%20===0)report({step:i+1})
 }
 const ids=(await orx.api(history+'/messages')).messages.map(m=>m.id)
 assert.equal(ids.length,count)
 archive={chatId:history.slice(route.length),ids,limit:10}
 report({phase:'frames',step:0,of:rounds*16,unit:'sends'})
 const cases=[[0,false],[100,true],[500,false],[0,true],[100,false],[500,true]]
 for(let j=0;j<rounds;j++)for(const key of j%2?['next','current']:['current','next']){
  process.env.ORX_BENCH_WATCH=key
  await orx.restart()
  for(const long of [false,true]){
   const path=await create()
   const seed='Prepare session '+long+' '+j+'.'
   agent.script(seed,[{say:'Start ready.'}])
   await orx.api(path+'/message',{text:seed})
   await idle(path)
   const native=(await orx.api(path)).session.nativeConfiguration.sessionId
   assert(native)
   const page=await browser.newPage({viewport:{width:1440,height:960}})
   const errors=[]
   page.on('pageerror',e=>errors.push(e.message))
   await page.addInitScript(watch)
   await page.goto(orx.url+'/projects/'+project.id+'/tasks/'+path.slice(route.length))
   await page.getByText('Start ready.',{exact:true}).waitFor()
   const warm='Warm up '+long+' '+j+'.'
   agent.script(warm,[{say:'Warm reply.'}])
   const offset=statSync(orx.agentLog).size
   await orx.api(path+'/message',{text:warm})
   await idle(path)
   await page.getByText('Warm reply.',{exact:true}).waitFor()
   const pid=lines(orx.agentLog,offset).find(l=>l.includes('session/prompt')&&l.includes(warm)&&l.includes(native)).split(' ')[0]
   const order=long?[[0,false],[0,true]]:cases
   for(let i=0;i<order.length;i++){
    const [lag,loaded]=order[(j+i)%order.length]
    await measure(page,path,j,key,lag,loaded,pid,native,long)
   }
   assert.deepEqual(errors,[])
   await page.close()
  }
 }
 assert.equal(step,rounds*16)
 assert.deepEqual(agent.finish(),[])
 console.log('WATCH_VERIFIED',step)
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close();rmSync(harness,{recursive:true})}
}
