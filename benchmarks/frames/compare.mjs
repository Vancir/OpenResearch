import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,writeFileSync,cpSync,mkdtempSync,existsSync,rmSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const small=process.argv.includes('--smoke'),local=process.argv.includes('--local')
assert(!local||small)
process.env.ORX_E2E_BINARY=resolve(local?'target/debug/orx':'next/orx')
process.env.TEST_PARALLEL_INDEX='36'
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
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
function steps(token,stream){
 const answer='Witness '+token+' begins. The reply is now complete.'
 return stream?[{say:answer.slice(0,22)},{say:answer.slice(22,35),pace:80},{say:answer.slice(35),pace:80}]:[{say:answer}]
}
const marker='async function script(text: string): Promise<Step[]> {'
replace(marker,steps.toString()+'\n'+marker+'\n  const direct=text.match(/Immediate (single|stream) ([0-9]{4})$/)\n  if(direct)return steps(direct[2],direct[1]==="stream")')
const say="if ('say' in step) update("
replace(say,"if ('pace' in step)await new Promise(done=>setTimeout(done,step.pace))\n      "+say)
writeFileSync(agentFile,code)
const {startOrx}=await import(resolve(harness,'orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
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
    const {data,event:name}=JSON.parse(event.data)
    if(!name?.startsWith('chat.message')||data.sessionId!==r.id||data.message.role!=='assistant')return
    const chunk=data.message.parts.map(p=>p.text??'').join('')
    if(!r.ws&&!chunk.startsWith(r.label))return
    r.ws??=now
    r.text=(name==='chat.message.append'?r.text:'')+chunk
    r.frames++
    if(!r.answer.startsWith(r.text))r.mismatch=true
   })
  }
 }
}
function observe({answer,label,id}){
 const r=window.frameTest={answer,label,id,frames:0,text:''}
 const time=()=>performance.timeOrigin+performance.now()
 const target=()=>[...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith(label))
 window.addEventListener('keydown',function start(e){
  if(e.key!=='Enter'||!e.isTrusted)return
  window.removeEventListener('keydown',start,true)
  r.enter=time()
  const observer=new MutationObserver(()=>{
   if(target()){r.dom=time();observer.disconnect()}
  })
  observer.observe(document.querySelector('.chat-thread'),{childList:true,subtree:true,characterData:true})
  const frame=()=>{
   const p=target()
   if(p&&p.checkVisibility()){
    const b=p.getBoundingClientRect(),a=p.closest('.chat-thread').getBoundingClientRect()
    if(b.height>0&&b.width>0&&b.top>=Math.max(0,a.top)&&b.bottom<=Math.min(innerHeight,a.bottom)){
     r.first??=time()
     if(p.textContent===answer){
      if(r.full){r.done=time();return}
      r.full=time()
      requestAnimationFrame(frame)
      return
     }
    }
   }
   r.full=null
   requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
 },true)
}
const lines=(file,offset)=>readFileSync(file).subarray(offset).toString().split('\n')
async function measure(page,path,j,kind,loaded,direct,pid,native){
 const token=String(step+1).padStart(4,'0'),label='Witness '+token
 const text=(direct?'Immediate':'Controlled')+' '+kind+' '+token
 const plan=steps(token,kind==='stream'),answer=plan.map(p=>p.say).join('')
 if(!direct)agent.script(text,plan)
 const bg=loaded?await reader(token):null
 const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
 await box.fill(text)
 const offset=statSync(orx.agentLog).size,serverOffset=statSync(orx.log).size
 await page.evaluate(observe,{label,answer,id:path.slice(route.length)})
 const dispatch=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname===path+'/message')
 const t=clock(),epoch=Date.now()
 if(bg)writeFileSync(bg.out+'.go','')
 try{
  await Promise.all([dispatch,box.press('Enter')])
  await page.waitForFunction(()=>window.frameTest.done,null,{timeout:20000})
 }finally{if(bg)writeFileSync(bg.out+'.stop','')}
 const r=await page.evaluate(()=>window.frameTest)
 assert(!r.mismatch&&r.text===answer&&r.enter<=r.ws&&r.ws<=r.dom&&r.dom<=r.first&&r.first<=r.full&&r.full<=r.done,JSON.stringify(r))
 await idle(path)
 const last=(await orx.api(path+'/history')).messages.at(-1)
 assert.equal(last.role,'assistant')
 assert.equal(last.parts.map(p=>p.text??'').join(''),answer)
 const events=lines(orx.agentLog,offset)
 const got=events.filter(l=>l.includes(' ← ')&&l.includes('session/prompt')&&l.includes(text)&&l.includes(native))
 assert.equal(got.length,1)
 const [agentPid,,received]=got[0].split(' ')
 assert.equal(agentPid,pid)
 const output=events.filter(l=>l.startsWith(pid+' → ')&&l.includes('agent_message_chunk'))
 assert.equal(output.length,plan.length)
 const emitted=Number(output[0].split(' ')[2])
 const row={j,kind,loaded,direct,token,received:Number(received),emitted,...r}
 if(!local){
  const trace=lines(orx.log,serverOffset)
  for(const stage of ['applied','persisted','socket']){
   const line=trace.find(s=>s.startsWith('FRAME '+stage+' '+(stage==='applied'?label:last.id)+' '))
   assert(line,stage+' '+token)
   row[stage]=Number(line.split(' ').at(-1))
  }
  assert(row.emitted<=row.applied&&row.applied<=row.persisted&&row.persisted<=row.socket&&row.socket<=row.ws+2,JSON.stringify(row))
 }
 if(bg){
  await idle(bg.path)
  const {begin,stop,results}=JSON.parse(readFileSync(bg.out))
  const start=epoch+(begin-t)/1e6,end=epoch+(stop-t)/1e6
  assert(start<=r.first&&end>=r.first&&results.length>0)
  for(const [i,p] of results.entries()){
   const index=i%(archive.ids.length/archive.limit)
   assert.equal(p.rows,archive.limit)
   if(!digests.has(index))digests.set(index,p.hash)
   assert.equal(digests.get(index),p.hash)
  }
  Object.assign(row,{start,end,pages:results.length})
 }
 row.visible=r.first-r.enter
 row.script=emitted-row.received
 row.outputToWire=r.ws-emitted
 row.wireToDom=r.dom-r.ws
 row.toFrame=r.first-r.dom
 console.log(small?'CHECK_FRAME':'FRAME',JSON.stringify(row))
 const m={}
 for(const field of ['visible','script','outputToWire','wireToDom','toFrame']){
  const name=[kind,loaded?'load':'idle',direct?'direct':'control',field].join('_')
  const samples=metrics[name]??=[]
  samples.push(row[field])
  m[name]=median(samples)
 }
 report({step:++step,m})
}
try{
 orx=await startOrx({agent,outside,env:{ORX_E2E_AGENT_LOAD_MODELS:'1'}})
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
 report({phase:'frames',step:0,of:rounds*8,unit:'sends'})
 const cases=[['single',false],['stream',true],['single',true],['stream',false]]
 for(let j=0;j<rounds;j++){
  const path=await create()
  const seed='Prepare session '+j+'.'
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
  const warm='Warm up '+j+'.'
  agent.script(warm,[{say:'Warm reply.'}])
  const offset=statSync(orx.agentLog).size
  await orx.api(path+'/message',{text:warm})
  await idle(path)
  await page.getByText('Warm reply.',{exact:true}).waitFor()
  const pid=lines(orx.agentLog,offset).find(l=>l.includes('session/prompt')&&l.includes(warm)&&l.includes(native)).split(' ')[0]
  for(let i=0;i<4;i++){
   const [kind,loaded]=cases[(j+i)%4]
   for(const direct of j%2?[true,false]:[false,true])await measure(page,path,j,kind,loaded,direct,pid,native)
  }
  assert.deepEqual(errors,[])
  await page.close()
 }
 assert.deepEqual(agent.finish(),[])
 console.log('FRAME_VERIFIED',step)
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close();rmSync(harness,{recursive:true})}
}
