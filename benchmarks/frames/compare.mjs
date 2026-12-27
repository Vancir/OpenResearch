import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,writeFileSync,renameSync,cpSync,mkdtempSync,existsSync,rmSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const small=process.argv.includes('--smoke')
process.env.ORX_E2E_BINARY??=resolve('next/orx')

process.env.TEST_PARALLEL_INDEX='37'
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
const chunks=small?96:336
const pace=small?25:42
function steps(token,role='Witness',shift=0){
 return Array.from({length:chunks},(_,i)=>{
  const begin=role+' '+token+' part '+String(i).padStart(3,'0')+'. '
  return {say:begin+'sample '.repeat(20).slice(0,127-begin.length)+'.',offset:i*pace+shift}
 })
}
function pressure(){
 if(process.platform!=='linux')return null
 const load=readFileSync('/proc/loadavg','utf8').trim().split(' ').slice(0,3).map(Number)
 const cpu=existsSync('/proc/pressure/cpu')?readFileSync('/proc/pressure/cpu','utf8').split('\n')[0]:null
 return {load,cpu}
}
const cpu=()=>{
 if(process.platform!=='linux')return null
 const stat=readFileSync('/proc/'+orx.pid()+'/stat','utf8')
 return stat.slice(stat.lastIndexOf(')')+2).split(' ').slice(11,15).map(Number)
}
function stats(values){
 assert(values.length&&values.every(Number.isFinite))
 const a=values.toSorted((x,y)=>x-y),q=p=>a[Math.ceil(p*a.length)-1]
 return {n:a.length,p50:q(.5),p95:q(.95),p99:q(.99),max:a.at(-1)}
}
function gaps(times){
 return times.slice(1).map((t,i)=>t-times[i])
}
const say="if ('say' in step) update("
const steer='if (turn) return steer(request, sessionId, text)'
replace(steer,steer+'\n  if(log)appendFileSync(log,"ACTIVE "+JSON.stringify({pid:process.pid,sessionId,text})+"\\n")')
replace(say,`if ('offset' in step) {
        epoch??=Number(readFileSync(new URL('./epoch',import.meta.url),'utf8'))
        const wait=epoch+step.offset-performance.timeOrigin-performance.now()
        if(wait>0)await new Promise(done=>setTimeout(done,wait))
        writes.push(performance.timeOrigin+performance.now())
      }
      `+say)
replace("    for (const step of await script(text)) {",`    let epoch
    const writes=[]
    for (const step of await script(text)) {`)
const finish="    send({ id: running.request.id, result: { stopReason: 'end_turn' } })\n  } catch"
replace(finish,`    send({ id: running.request.id, result: { stopReason: 'end_turn' } })
    if(log&&writes.length)appendFileSync(log,"OUTPUT "+JSON.stringify({pid:process.pid,writes,end:performance.timeOrigin+performance.now()})+"\\n")
  } catch`)
writeFileSync(agentFile,"import {readFileSync} from 'node:fs'\n"+code)
const orxFile=resolve(harness,'orx.ts')
const original=readFileSync(orxFile,'utf8')
const rootCode="realpathSync(mkdtempSync('/tmp/orx-e2e-'))"
assert.equal(original.split(rootCode).length,2)
writeFileSync(orxFile,original.replace(rootCode,"realpathSync(process.env.ORX_CHECK_ROOT!)"))
const {startOrx}=await import(resolve(harness,'orx.ts'))
const agent=await startAgentScripts(),outside=await startOutside()
const route='/api/chat/sessions/'
const report=value=>console.log((small?'SMOKE ':'::orx:: ')+JSON.stringify(value))
const median=a=>{const b=a.toSorted((x,y)=>x-y);return (b[Math.floor(b.length/2)]+b[Math.floor((b.length-1)/2)])/2}
let orx,project,step=0
const metrics={}
const create=async()=>route+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
async function idle(path){
 for(let n=0;n<1000;n++){
  if(!(await orx.api(path)).session.busy)return
  await delay(20)
 }
 throw Error('busy '+path)
}
function watch(){
 const Socket=window.WebSocket
 const now=()=>performance.timeOrigin+performance.now()
 new PerformanceObserver(list=>{
  const r=window.frameTest
  if(r)for(const e of list.getEntries())r.tasks.push([performance.timeOrigin+e.startTime,e.duration])
 }).observe({type:'longtask'})
 window.WebSocket=class extends Socket{
  send(data){
   const r=window.frameTest
   if(r&&typeof data==='string'&&data.includes('"request"')){
    const f=JSON.parse(data)
    if(f.type==='request')r.requests.push([now(),f.method,f.path.split('?')[0]])
   }
   super.send(data)
  }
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
    if(r.text.length>prior)r.wires.push([now,r.text.length])
    r.frames++
    if(r.text.length<prior||!r.answer.startsWith(r.text))r.mismatch=true
    if(r.text===r.answer)r.wireFull??=now
    if(data.message.completedAt!=null)r.closed=now
   })
  }
 }
}
function observe({answer,label,id,long}){
 const r=window.frameTest={answer,label,id,frames:0,bytes:0,text:'',wires:[],draw:[],mutations:[],tasks:[],requests:[],raf:[]}
 const time=()=>performance.timeOrigin+performance.now()
 const target=()=>[...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith(label))
 window.addEventListener('keydown',function start(e){
  if(e.key!=='Enter'||!e.isTrusted)return
  window.removeEventListener('keydown',start,true)
  r.enter=time()
  const observer=new MutationObserver(()=>{
   const node=target()
   if(node){
    r.dom??=time()
    if(node.textContent.length!==r.mutations.at(-1)?.[1])r.mutations.push([time(),node.textContent.length])
   }
   if(node?.textContent===answer){r.domFull=time();observer.disconnect()}
  })
  observer.observe(document.querySelector('.chat-thread'),{childList:true,subtree:true,characterData:true})
  const frame=()=>{
   r.raf.push(time())
   const p=target()
   if(r.done&&time()-r.done>=1000){r.finished=true;return}
   if(p&&p.checkVisibility()){
    const b=p.getBoundingClientRect(),a=p.closest('.chat-thread').getBoundingClientRect()
    const top=Math.max(0,a.top),bottom=Math.min(innerHeight,a.bottom)
    r.bounds=[top,bottom,b.top,b.bottom]
    if(b.height>0&&b.width>0&&(long?b.bottom>top&&b.top<bottom:b.top>=top&&b.bottom<=bottom)){
     r.first??=time()
     if(p.textContent.length!==r.draw.at(-1)?.[1])r.draw.push([time(),p.textContent.length])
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
async function bound(test,label){
 for(let i=0;i<1500;i++){
  if(await test())return
  await delay(20)
 }
 throw Error('timeout '+label)
}
const alive=pid=>{
 try{process.kill(pid,0);return true}
 catch(e){if(e.code==='ESRCH')return false; throw e}
}
async function send(path,text){
 const offset=statSync(orx.agentLog,{throwIfNoEntry:false})?.size??0
 agent.script(text,[{say:'Ready.'}])
 await orx.api(path+'/message',{text})
 await idle(path)
 await verify(path,'Ready.')
 const records=lines(orx.agentLog,offset).filter(l=>l.startsWith('ACTIVE ')).map(l=>JSON.parse(l.slice(7))).filter(r=>r.text.includes(text))
 assert.equal(records.length,1,JSON.stringify(records))
 const {pid,sessionId}=records[0]
 assert(sessionId)
 assert(Number.isSafeInteger(pid)&&pid>1&&alive(pid))
 return pid
}
async function verify(path,answer){
 await idle(path)
 const last=(await orx.api(path+'/history')).messages.at(-1)
 assert.equal(last.role,'assistant')
 assert.equal(last.parts.map(p=>p.text??'').join(''),answer)
}
async function trial(shape,reap,j){
 const key=shape+(reap?'_reap':'_idle')
 const root=mkdtempSync(resolve(process.env.ORX_BENCH_ROOT??'/tmp','h'))
 process.env.ORX_CHECK_ROOT=root
 const mark=name=>resolve(root,name)
 let page
 console.log('BEGIN',key,j,step)
 try{
  orx=await startOrx({agent,outside,env:{ORX_CHECK_DIR:root,ORX_CHECK_ARM:'control',ORX_E2E_AGENT_LOAD_MODELS:'1',ORX_TEST_SPEEDUP:'1'}})
  await orx.onboard()
  project=await orx.createProject('tails')
  const token=String(step+1).padStart(4,'0')
  const prefix=key+' '+j+' '
  const candidates=[]
  for(let i=0;i<(small?1:4);i++)candidates.push(await send(await create(),prefix+'idle '+i+'.'))
  const streams=[]
  for(let i=0;i<(shape==='solo'?1:4);i++){
   const path=await create(),text=prefix+'stream '+i+'.'
   const pid=await send(path,prefix+'warm '+i+'.')
   const plan=steps(token,i?'Peer'+i:'Witness',shape==='offset'?250*i:0)
   agent.script(text,plan)
   streams.push({path,text,pid,answer:plan.map(p=>p.say).join('')})
  }
  const [{path,text,answer},...peers]=streams
  const id=path.slice(route.length)
  const errors=[],network=[],http=[]
  page=await browser.newPage({viewport:{width:1440,height:960}})
  page.on('pageerror',e=>errors.push(e.message))
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  const clocks=new Map()
  cdp.on('Network.webSocketWillSendHandshakeRequest',e=>clocks.set(e.requestId,(e.wallTime-e.timestamp)*1000))
  cdp.on('Network.requestWillBeSent',e=>{
   if(e.type==='Fetch'||e.type==='XHR')http.push([e.wallTime*1000,e.request.method,new URL(e.request.url).pathname])
  })
  cdp.on('Network.webSocketFrameReceived',e=>{
   const payload=e.response.payloadData
   if(!payload.includes('chat.message')||!payload.includes(id))return
   const {event,data}=JSON.parse(payload)
   if(event?.startsWith('chat.message')&&data?.sessionId===id&&data.message?.role==='assistant'){
    network.push([e.timestamp*1000+clocks.get(e.requestId),data.message.id,event,data.message.parts.map(p=>p.text??'').join('').length])
   }
  })
  await page.addInitScript(watch)
  await page.goto(orx.url+'/projects/'+project.id+'/tasks/'+id)
  await page.getByText('Ready.',{exact:true}).waitFor()
  const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
  await box.fill(text)
  await page.evaluate(observe,{answer,label:'Witness '+token,id,long:true})
  const offset=statSync(orx.log).size,agentOffset=statSync(orx.agentLog).size
  const startLoad=pressure(),before=cpu()
  const epoch=Date.now()+1200
  writeFileSync(resolve(harness,'epoch'),String(epoch))
  await Promise.all([box.press('Enter'),...peers.map(p=>orx.api(p.path+'/message',{text:p.text}))])
  await page.waitForFunction(()=>window.frameTest.draw.length>=4)
  for(const p of streams)assert((await orx.api(p.path)).session.busy)
  const trigger=Date.now()
  if(reap){
   writeFileSync(mark('request'),'control due')
   renameSync(mark('request'),mark('go'))
   await bound(()=>existsSync(mark('done')),'idle recovery')
  }
  await page.waitForFunction(()=>window.frameTest.finished&&window.frameTest.closed,null,{timeout:30000})
  const after=cpu(),endLoad=pressure()
  await delay(150)
  const r=await page.evaluate(()=>window.frameTest)
  assert(!r.mismatch&&r.text===answer&&r.wireFull<=r.domFull&&r.domFull<=r.full)
  assert.equal(r.text.length,chunks*128)
  await Promise.all(streams.map(async p=>{await verify(p.path,p.answer);assert(alive(p.pid))}))
  const trace=lines(orx.log,offset).filter(s=>s.startsWith('PROBE '))
  const closed=trace.filter(s=>s.startsWith('PROBE close ')).map(s=>Number(s.split(' ')[2]))
  assert.deepEqual(closed.sort(),reap?candidates.toSorted():[])
  for(const pid of candidates)assert.equal(alive(pid),!reap)
  const wall=reap?Number(trace.find(s=>s.startsWith('PROBE end ')).split(' ')[2])/1000:0
  assert(r.done-trigger>wall+500)
  const outputs=lines(orx.agentLog,agentOffset).filter(l=>l.startsWith('OUTPUT ')).map(l=>JSON.parse(l.slice(7)))
  assert.equal(outputs.length,streams.length)
  const agents=streams.map(p=>outputs.find(a=>a.pid===p.pid))
  for(const a of agents)assert.equal(a.writes.length,chunks)
  const wire=[],dispatch=r.wires
  let size=0
  for(const [at,message,event,len] of network){
   if(message!==r.message)continue
   const next=event==='chat.message.append'?size+len:len
   if(next>size)wire.push([at,next])
   size=next
  }
  assert.deepEqual(wire.map(v=>v[1]),dispatch.map(v=>v[1]))
  const anchor=agents[0].writes.at(-1)
  const emit=agents[0].writes.map((t,i)=>[t,(i+1)*128])
  const stages=[emit,wire,dispatch,r.mutations,r.draw]
  const last=stages.map(a=>a.at(-1)[0])
  assert(last.every(Number.isFinite))
  const delta=last.slice(1).map((t,i)=>t-last[i])
  const relative=a=>a.map(([t,x])=>[Math.round((t-anchor)*10)/10,x])
  const final=stages.map(a=>relative(a.slice(-8)))
  const endOffsets=agents.map(a=>a.end-anchor)
  const intervals=gaps(r.draw.map(a=>a[0]))
  const endGap=Math.max(...intervals.slice(-2))
  const nearby=events=>events.filter(([t])=>Math.abs(t-anchor)<350).map(([t,...v])=>[t-anchor,...v])
  const tasks=r.tasks.filter(([t,d])=>t+d>=anchor-200&&t<=anchor+200).map(([t,d])=>[t-anchor,d])
  const reads=nearby([...r.requests,...http]).filter(([,method])=>method==='GET')
  const row={key,j,epoch,shape,reap,wall,closed:closed.length,startLoad,endLoad,endOffsets,
   firstOffsets:agents.map(a=>a.writes[0]-epoch),endDrift:anchor-epoch-(chunks-1)*pace,
   cpu:before?after.map((x,i)=>x-before[i]):null,final,delta,reads,tasks,raf:r.raf.filter(t=>Math.abs(t-anchor)<250).map(t=>t-anchor),
   updates:r.draw.length,bytes:r.bytes,first:r.first-emit[0][0],tail:Number(!!r.tailStable),tailMs:r.tailStable?r.tailStable-anchor:null,
   endGap,slow:Number(endGap>100),prior:Math.max(...intervals.slice(0,-2)),p99:stats(intervals).p99,
   net:delta[0],dispatch:delta[1],dom:delta[2],frame:delta[3],toDraw:last.at(-1)-anchor,complete:r.done-r.enter}
  assert.deepEqual(errors,[])
  console.log(small?'CHECK_FINISH':'FINISH',JSON.stringify(row))
  const m={}
  for(const k of ['endGap','prior','slow','net','dispatch','dom','frame','toDraw','tail','tailMs']){
   if(!Number.isFinite(row[k]))continue
   const id=key+'_'+k,a=metrics[id]??=[]
   a.push(row[k])
   m[id]=['slow','tail'].includes(k)?a.reduce((x,y)=>x+y)/a.length:median(a)
  }
  report({step:++step,m})
 }finally{
  await page?.close()
  await orx?.close()
  orx=undefined
  rmSync(root,{recursive:true})
 }
}
try{
 const cases=small?[['solo',false],['aligned',true],['offset',false]]:[
  ['solo',false],['aligned',true],['offset',false],['solo',true],['aligned',false],['offset',true]]
 const rounds=small?1:6
 report({phase:'finish',step:0,of:rounds*cases.length,unit:'visits'})
 for(let j=0;j<rounds;j++){
  for(let i=0;i<cases.length;i++){
   const [shape,reap]=cases[(j+(i%2?-(i+1)/2:i/2)+cases.length)%cases.length]
   await trial(shape,reap,j)
  }
 }
 assert.equal(step,rounds*cases.length)
 assert.deepEqual(agent.finish(),[])
 console.log(small?'CHECK_VERIFIED':'FINISH_VERIFIED',step)
}finally{
 await browser.close()
 await outside.close()
 await agent.close()
 rmSync(harness,{recursive:true})
}
