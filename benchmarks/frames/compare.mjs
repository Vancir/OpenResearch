import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync,writeFileSync,renameSync,cpSync,mkdtempSync,existsSync,rmSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const small=process.argv.includes('--smoke')
process.env.ORX_E2E_BINARY??=resolve('next/orx')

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
const chunks=small?112:144
const pace=small?25:42
function steps(token,role='Witness'){
 return Array.from({length:chunks},(_,i)=>{
  const begin=role+' '+token+' part '+String(i).padStart(3,'0')+'. '
  return {say:begin+'sample '.repeat(20).slice(0,127-begin.length)+'.',pace:i?pace:0}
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
replace("input.on('close', () => process.exit(0))",`input.on('close', () => {
 if(log) appendFileSync(log,"EOFMARK "+process.pid+" "+Date.now()+"\\n")
 if(profile==='ignore')setInterval(()=>{},1000)
 else if(profile==='delay')setTimeout(()=>process.exit(0),120)
 else process.exit(0)
})`)
replace("case 'session/cancel':",`case 'session/cancel':
      if(log) appendFileSync(log,"CANCELMARK "+process.pid+" "+Date.now()+"\\n")`)
replace(steer,steer+'\n  profile=text.match(/(?:control|input) (fast|delay|ignore|low) [0-9]+ [0-9]+ idle /)?.[1]??"normal"'+'\n  if(log)appendFileSync(log,"ACTIVE "+JSON.stringify({pid:process.pid,sessionId,text})+"\\n")')
replace(say,"if ('pace' in step)await new Promise(done=>setTimeout(done,step.pace))\n      "+say)
replace("if ('say' in step) update(",`if (step.child) {
        const sub=spawn('/bin/cat',[],{detached:true,stdio:['pipe','ignore','ignore']})
        childPipes.push(sub.stdin)
        await once(sub,'spawn')
      }
      if ('say' in step) update(`)
writeFileSync(agentFile,"import {spawn} from 'node:child_process'\nimport {once} from 'node:events'\nlet profile='normal'\nconst childPipes=[]\n"+code)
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
    if(r.text.length>prior)r.wires.push(now)
    r.frames++
    if(r.text.length<prior||!r.answer.startsWith(r.text))r.mismatch=true
    if(r.text===r.answer)r.wireFull??=now
    if(data.message.completedAt!=null)r.closed=now
   })
  }
 }
}
function observe({answer,label,id,long}){
 const r=window.frameTest={answer,label,id,frames:0,bytes:0,text:'',wires:[],draw:[]}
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
async function send(path,text,child=false){
 const offset=statSync(orx.agentLog,{throwIfNoEntry:false})?.size??0
 agent.script(text,[{say:'Ready.',child}])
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
async function trial(key,kind,n,j){
 const root=mkdtempSync(resolve(process.env.ORX_BENCH_ROOT??'/tmp','h'))
 process.env.ORX_CHECK_ROOT=root
 const mark=name=>resolve(root,name)
 const go=()=>{
  writeFileSync(mark('request'),key+' '+kind)
  renameSync(mark('request'),mark('go'))
 }
 const done=()=>bound(()=>existsSync(mark('done')),'reap')
 console.log('BEGIN',key,kind,n,j,step)
 let page
 try{
  orx=await startOrx({agent,outside,env:{ORX_CHECK_DIR:root,ORX_CHECK_ARM:key,ORX_E2E_AGENT_LOAD_MODELS:'1',ORX_TEST_SPEEDUP:'1'}})
  await orx.onboard()
  project=await orx.createProject('batch')
  const prefix=key+' '+kind+' '+j+' '+n+' '
  if(key==='guard'){
   const path=await create()
   const first=await send(path,prefix+'before.')
   go()
   await bound(()=>existsSync(mark('checked')),'final command check')
   try{assert.equal(await send(path,prefix+'during.'),first)}
   finally{writeFileSync(mark('release'),'ok')}
   await done()
   assert.equal(await send(path,prefix+'after.'),first)
   assert(!lines(orx.log,0).some(s=>s.startsWith('PROBE close')))
   console.log('REUSE_VERIFIED',first)
   return
  }
  const candidates=[]
  for(let i=0;i<n;i++){
   const path=await create()
   const child=kind!=='low'&&i>=n/2
   const pid=await send(path,prefix+'idle '+i+'.',child)
   candidates.push({path,pid,keep:child||(kind==='low'&&i===n-1)})
  }
  assert.equal(new Set(candidates.map(p=>p.pid)).size,n)
  const token=String(step+1).padStart(4,'0')
  const streams=[]
  for(let i=0;i<4;i++){
   const path=await create(),text=prefix+'stream '+i+'.'
   const pid=await send(path,prefix+'warm '+i+'.')
   const plan=steps(token,i?'Peer'+i:'Witness')
   agent.script(text,plan)
   streams.push({path,text,pid,answer:plan.map(p=>p.say).join('')})
  }
  const [{path,text,answer},...peers]=streams
  page=await browser.newPage({viewport:{width:1440,height:960}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(watch)
  await page.goto(orx.url+'/projects/'+project.id+'/tasks/'+path.slice(route.length))
  assert.equal(await page.getByRole('heading',{name:'UI not built',exact:true}).count(),0,'Missing UI assets')
  await page.getByText('Ready.',{exact:true}).waitFor().catch(async error=>{
   console.error('OPEN',errors,await page.title(),(await page.locator('body').innerText()).slice(0,200))
   throw error
  })
  const box=page.getByRole('textbox',{name:/^(Describe |Ask a follow-up)/})
  await box.fill(text)
  await page.evaluate(observe,{answer,label:'Witness '+token,id:path.slice(route.length),long:true})
  const offset=statSync(orx.log).size
  await Promise.all([box.press('Enter'),...peers.map(p=>orx.api(p.path+'/message',{text:p.text}))])
  await page.waitForFunction(()=>window.frameTest.draw.length>=4)
  for(const p of streams)assert((await orx.api(p.path)).session.busy)
  const eligible=candidates.filter(p=>!p.keep)
  for(const p of eligible){
   assert(alive(p.pid))
   if(process.platform==='linux'){
    const status=readFileSync('/proc/'+p.pid+'/status','utf8')
    const kb=Number(status.match(/^RssAnon:\s+(\d+) kB/m)?.[1])
    assert(kb>0)
    p.anon=kb/1024
   }
  }
  const agentOffset=statSync(orx.agentLog).size
  const startLoad=pressure()
  const before=cpu()
  const at=await page.evaluate(()=>performance.timeOrigin+performance.now())
  const start=performance.now()
  go()
  const watchExit=bound(()=>{
   for(const p of eligible)if(p.exit===undefined&&!alive(p.pid))p.exit=performance.now()-start
   return eligible.every(p=>p.exit!==undefined)
  },'PID release')
  const [after]=await Promise.all([done().then(cpu),watchExit])
  const endLoad=pressure()
  const exits=eligible.map(p=>p.exit)
  const memory=before?eligible.reduce((a,p)=>a+p.exit*p.anon/1000,0):null
  await page.waitForFunction(()=>window.frameTest.finished&&window.frameTest.closed,null,{timeout:30000})
  const endCpu=cpu()
  const r=await page.evaluate(()=>window.frameTest)
  assert(!r.mismatch&&r.text===answer&&r.wireFull<=r.domFull&&r.domFull<=r.full)
  assert(r.first<at&&r.done>at)
  for(const p of streams){await verify(p.path,p.answer);assert(alive(p.pid))}
  await bound(()=>lines(orx.log,offset).some(s=>s.startsWith('PROBE end ')),'log')
  const trace=lines(orx.log,offset).filter(s=>s.startsWith('PROBE '))
  const closed=trace.filter(s=>s.startsWith('PROBE close ')).length
  const calls=trace.filter(s=>s==='PROBE ps').length
  assert.equal(closed,candidates.filter(p=>!p.keep).length,JSON.stringify(trace))
  assert.equal(calls,1+closed,JSON.stringify(trace))
  const limit=4
  const grace=trace.filter(s=>s.startsWith('PROBE grace ')).map(s=>s.split(' ').slice(2).map(Number))
  const eof=trace.filter(s=>s.startsWith('PROBE eof ')).map(s=>Number(s.split(' ')[2]))
  const observed=lines(orx.agentLog,agentOffset).filter(s=>/^(CANCEL|EOF)MARK /.test(s)).map(s=>s.split(' '))
  const ids=eligible.map(p=>p.pid).sort((a,b)=>a-b)
  const orderly=rows=>rows.toSorted((a,b)=>a-b)
  const recorded=action=>observed.filter(([k])=>k===action).map(([,pid])=>Number(pid))
  console.log('SHUTDOWN',JSON.stringify({key,kind,ids,grace,eof,observed}))
  assert.deepEqual(orderly(grace.map(g=>g[0])),ids)
  assert.deepEqual(orderly(eof),key==='input'?ids:[])
  assert.deepEqual(orderly(recorded('CANCELMARK')),ids)
  assert.deepEqual(orderly(recorded('EOFMARK')),key==='input'?ids:[])
  if(key==='input')for(const id of ids){
   assert.deepEqual(observed.filter(([,pid])=>Number(pid)===id).map(([k])=>k),['CANCELMARK','EOFMARK'])
  }
  const timeouts=grace.reduce((a,g)=>a+g[2],0)
  if(key==='control'||kind==='ignore')assert.equal(timeouts,closed)
  if(key==='input'&&kind==='delay')assert(grace.every(g=>g[1]>=115000))
  const pending=new Map(),lengths=[],timeline=[]
  let peak=0
  for(const event of trace){
   const match=event.match(/^PROBE (close|ended) (\d+) (\d+)$/)
   if(!match)continue
   const [,action,id,us]=match,pid=Number(id),ms=Number(us)/1000
   assert(eligible.some(p=>p.pid===pid))
   if(action==='close'){
    assert(!pending.has(pid))
    pending.set(pid,ms)
    peak=Math.max(peak,pending.size)
   }else{
    assert(pending.has(pid))
    const begin=pending.get(pid)
    timeline.push([begin,ms])
    lengths.push(ms-begin)
    pending.delete(pid)
   }
  }
  assert.equal(pending.size,0)
  assert.equal(lengths.length,closed)
  assert(peak>0&&peak<=limit)

  await bound(()=>candidates.every(p=>alive(p.pid)===p.keep),'expected PID exits')
  for(const [i,p] of candidates.entries()){
   if(p.keep||i===0){
    const next=await send(p.path,prefix+'post '+i+'.')
    assert.equal(next===p.pid,p.keep)
   }
  }
  const times=r.draw.map(a=>a[0])
  const all=gaps(times)
  const window=all.filter((_,i)=>times[i+1]>=at&&times[i]<=at+1500)
  const ticks=before&&after.map((x,i)=>x-before[i])
  const row={key,kind,n,j,closed,calls,ticks,child:ticks?ticks[2]+ticks[3]:null,wall:Number(trace.find(s=>s.startsWith('PROBE end ')).split(' ')[2])/1000,visible:r.first-r.enter,complete:r.done-r.enter,tail:Number(!!r.tailStable),gap:stats(window).max,max:stats(all).max,p99:stats(all).p99,updates:times.length,draw:times.map(t=>Math.round((t-at)*10))}
  assert(Number.isFinite(row.wall)&&r.done>at+1500)
  const during=all.filter((_,i)=>times[i+1]>=at&&times[i]<=at+row.wall)
  const finish=all.filter((_,i)=>times[i+1]>=at+row.wall-500&&times[i]<=at+row.wall+500)
  const covered=times.at(-1)-at-row.wall
  if(!small)assert(covered>=500,JSON.stringify({covered,wall:row.wall,key,kind}))
  Object.assign(row,{startLoad,endLoad,timeouts,graceMs:median(grace.map(g=>g[1]/1000)),limit,peak,timeline,ends:median(lengths),exit50:median(exits),exitMax:Math.max(...exits),
   exits,anon:before?eligible.map(p=>p.anon):null,memory,covered,
   during:stats(during).max,finish:finish.length?stats(finish).max:null,
   tailMs:r.tailStable?r.tailStable-r.enter:null,
   streamChild:before?endCpu[2]+endCpu[3]-before[2]-before[3]:null})
  assert.deepEqual(errors,[])
  console.log(small?'CHECK_HOST':'HOST',JSON.stringify(row))
  const m={}
  for(const k of ['wall','graceMs','timeouts','exit50','memory','streamChild','max','finish','tail']){
   if(!Number.isFinite(row[k]))continue
   const id=key+'_'+kind+'_'+k
   const a=metrics[id]??=[]
   a.push(row[k])
   m[id]=k==='tail'?a.reduce((x,y)=>x+y)/a.length:median(a)
  }
  report({step:++step,m})
 }catch(e){
  if(orx)console.error('TRACE',lines(orx.log,0).filter(s=>s.includes('PROBE ')||s.includes('panicked')).slice(-48))
  throw e
 }finally{
  await page?.close()
  await orx?.close()
  orx=undefined
  rmSync(root,{recursive:true})
 }
}
try{
 const arms=['control','input']
 const cases=small?[['fast',2],['delay',4],['ignore',4],['low',5]]:[['fast',8],['delay',8],['ignore',8],['low',16]]
 const rounds=small?1:4
 if(small)await trial('guard','due',1,0)
 const total=small?5:rounds*arms.length*cases.length
 report({phase:'host',step:0,of:total,unit:'visits'})
 for(let j=0;j<rounds;j++){
  for(let i=0;i<cases.length;i++){
   const [kind,n]=cases[(j+i)%cases.length]
   const order=small?(i===0?arms:['input']):((cases.findIndex(c=>c[0]===kind)+j)%2?arms.toReversed():arms)
   for(const arm of order)await trial(arm,kind,n,j)
  }
 }
 assert.equal(step,total)
 assert.deepEqual(agent.finish(),[])
 console.log(small?'CHECK_VERIFIED':'EOF_VERIFIED',step)
}finally{
 await browser.close()
 await outside.close()
 await agent.close()
 rmSync(harness,{recursive:true})
}
