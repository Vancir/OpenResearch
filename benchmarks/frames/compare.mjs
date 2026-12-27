import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,writeFileSync,cpSync,mkdtempSync,existsSync,rmSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const small=process.argv.includes('--smoke'),local=process.argv.includes('--local')
assert(!local||small)
process.env.ORX_E2E_BINARY=resolve(local?process.env.ORX_TAIL_BINARY:'next/orx')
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
function steps(token,stream){
 const start='Witness '+token+'. '
 const reply=start+'sample '.repeat(7022).slice(0,49151-start.length)+'.'
 return stream?reply.match(/.{2048}/g).map((say,i)=>({say,pace:i?40:0})):[{say:reply}]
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
const rounds=small?(local?2:1):12
const initial=small?2:0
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
function watch(key){
 window.tailVariant=key==='next'
 window.traceTail=(...args)=>{
  const r=window.frameTest
  if(r?.enter&&!r.finished)r.events.push([performance.timeOrigin+performance.now()-r.enter,...args])
 }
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
function observe({answer,label,id}){
 const r=window.frameTest={answer,label,id,events:[],frames:0,bytes:0,text:''}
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
    if(b.height>0&&b.width>0&&b.bottom>top&&b.top<bottom){
     r.first??=time()
     if(p.textContent===answer){
      if(r.full)r.done??=time()
      else r.full=time()
      const node=p.lastChild
      if(node?.nodeType!==Node.TEXT_NODE||!node.length)throw Error('unexpected final node')
      const range=document.createRange()
      range.setStart(node,node.length-1)
      range.setEnd(node,node.length)
      const glyph=range.getBoundingClientRect()
      const tail=glyph.height>0&&glyph.top>=top&&glyph.bottom<=bottom&&glyph.left>=0&&glyph.right<=innerWidth
      if(tail&&r.tail){r.tailStable=time();r.finished=true;return}
      r.tail=tail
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
async function measure(page,path,j,kind,loaded,pid,native,key,index){
 const manual=index===4
 const token=String(step+1).padStart(4,'0'),label='Witness '+token
 const text='Controlled '+kind+' '+token
 const plan=steps(token,kind==='stream'),answer=plan.map(p=>p.say).join('')
 if(manual)plan[8].pace=500
 assert.equal(Buffer.byteLength(answer),49152)
 assert.equal(plan.length,kind==='stream'?24:1)
 agent.script(text,plan)
 const bg=loaded?await reader(token):null
 const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
 await box.fill(text)
 const offset=statSync(orx.agentLog).size,serverOffset=statSync(orx.log).size
 await page.evaluate(observe,{label,answer,id:path.slice(route.length)})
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
  if(manual){
   await page.waitForFunction(()=>window.frameTest.frames>=8&&window.frameTest.first)
   const thread=page.locator('.chat-thread')
   const b=await thread.boundingBox()
   await page.mouse.move(b.x+b.width/2,b.y+b.height/2)
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
   await thread.evaluate(el=>{
    const r=window.frameTest
    r.beforeWheel=r.frames
    r.scrollStart=el.scrollTop
    r.distStart=el.scrollHeight-el.clientHeight-el.scrollTop
    el.addEventListener('wheel',event=>{r.wheel=event.deltaY},{once:true,passive:true})
   })
   await page.mouse.wheel(0,-520)
   await page.waitForFunction(()=>window.frameTest.wheel<0)
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))))
   await thread.evaluate(el=>{
    const r=window.frameTest
    r.reading=el.scrollTop
    r.chunksAtWheel=r.frames
    r.readingHeight=el.scrollHeight
   })
  }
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
 const r=await page.evaluate(()=>{
  const el=document.querySelector('.chat-thread')
  return {...window.frameTest,stopTop:el.scrollTop,distance:el.scrollHeight-el.clientHeight-el.scrollTop}
 })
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
 const row={j,key,index,manual,kind,loaded,length:answer.length,token,received:Number(received),emitted,wrote,finalOutput:Number(output.at(-1).split(' ')[2]),...r}
 {
  const trace=lines(orx.log,serverOffset)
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
  for(const stage of ['persisted','socket']){
   const matches=trace.filter(s=>s.startsWith('FRAME '+stage+' '+last.id+' ')&&s.split(' ').at(-2)==='49152')
   assert(matches.length,stage+' missing full output '+token)
   row[stage+'Full']=Number(matches[0].split(' ').at(-1))
  }
  assert(row.finalOutput<=row.persistedFull&&row.persistedFull<=row.socketFull&&row.socketFull<=r.wireFull+2,JSON.stringify(row))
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
 row.outputToWire=r.ws-emitted
 row.wireToDom=r.dom-r.ws
 row.toFrame=r.first-r.dom
 row.complete=r.done-r.enter
 row.finishToWire=r.wireFull-row.finalOutput
 assert(r.events.some(e=>e[1]==='target'),'scroll hook inactive')
 assert.equal(await page.evaluate(()=>window.tailVariant),key==='next')
 row.lost=r.events.filter(e=>e[1]==='scroll'&&e[2]&&!e[3]).length
 row.tailSeen=Number(!!r.tailStable)
 if(manual){
  assert(r.wheel<0&&r.chunksAtWheel<24,'manual input came too late')
  assert(r.beforeWheel===8&&r.chunksAtWheel===8,'expected stable eighth chunk during wheel')
  row.shift=Math.abs(r.stopTop-r.reading)
  row.held=Number(r.scrollStart-r.reading>300&&row.shift<=2&&r.distance>300)
 }
 console.log(small?'CHECK_TAIL':'TAIL',JSON.stringify(row))
 const m={}
 for(const field of manual?['held','shift']:['visible','complete','tailSeen','lost']){
  const name=[key,manual?'manual':kind,loaded?'load':'idle',field].join('_')
  const samples=metrics[name]??=[]
  samples.push(row[field])
  m[name]=['held','tailSeen'].includes(field)?samples.reduce((a,b)=>a+b,0)/samples.length:median(samples)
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
 report({phase:'frames',step:0,of:rounds*10,unit:'sends'})
 const cases=[['single',false],['stream',true],['single',true],['stream',false]]
 for(let j=initial;j<initial+rounds;j++)for(const key of ((j+Math.floor(j/4))%2===0?['current','next']:['next','current'])){
  const path=await create()
  const seed='Prepare session true '+j+'.'
  agent.script(seed,[{say:'Start ready.'}])
  await orx.api(path+'/message',{text:seed})
  await idle(path)
  const native=(await orx.api(path)).session.nativeConfiguration.sessionId
  assert(native)
  const page=await browser.newPage({viewport:{width:1440,height:960}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(watch,key)
  if(local){
   page.on('console',m=>{if(m.type()==='error')console.error('PAGE',m.text().slice(0,180))})
   page.on('websocket',ws=>ws.on('socketerror',e=>console.error('SOCKET',e)))
  }
  await page.goto(orx.url+'/projects/'+project.id+'/tasks/'+path.slice(route.length))
  await page.getByText('Start ready.',{exact:true}).waitFor({timeout:15000}).catch(async error=>{
   console.error('OPEN',errors,(await page.locator('body').innerText()).slice(0,300))
   throw error
  })
  const warm='Warm up true '+j+'.'
  agent.script(warm,[{say:'Warm reply.'}])
  const offset=statSync(orx.agentLog).size
  await orx.api(path+'/message',{text:warm})
  await idle(path)
  await page.getByText('Warm reply.',{exact:true}).waitFor()
  const pid=lines(orx.agentLog,offset).find(l=>l.includes('session/prompt')&&l.includes(warm)&&l.includes(native)).split(' ')[0]
  for(let i=0;i<4;i++){
   const [kind,loaded]=cases[(j+i)%4]
   await measure(page,path,j,kind,loaded,pid,native,key,i)
  }
  await measure(page,path,j,'stream',j%2===1,pid,native,key,4)
  assert.deepEqual(errors,[])
  await page.close()
 }
 assert.deepEqual(agent.finish(),[])
 assert.equal(step,rounds*10)
 console.log('TAIL_VERIFIED',step)
}finally{
 await browser.close()
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close();rmSync(harness,{recursive:true})}
}
