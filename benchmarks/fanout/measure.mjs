import assert from 'node:assert/strict'
import {readFileSync,rmSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once,on} from 'node:events'
import {availableParallelism,loadavg} from 'node:os'
import {resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

process.env.TEST_PARALLEL_INDEX='33'
const binary=label=>resolve(process.env.FAN_RELEASES,label,'orx')
process.env.ORX_E2E_BINARY=binary('candidate')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const {NodeWebSocket}=await import(resolve('e2e/src/terminal.ts'))
const check=process.argv.includes('--check')
const hz=check?0:Number(execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'}))
if(!check)assert(hz>0)
function stats(pid) {
  if(check)return {cpu:0,rss:0,peak:0}
  const row=readFileSync('/proc/'+pid+'/stat','utf8')
  const fields=row.slice(row.lastIndexOf(')')+2).split(' ')
  const status=readFileSync('/proc/'+pid+'/status','utf8')
  const rss=Number(status.match(/VmRSS:\s+(\d+) kB/)[1])
  const peak=Number(status.match(/VmHWM:\s+(\d+) kB/)[1])
  return {cpu:(Number(fields[11])+Number(fields[12]))*1000/hz,rss,peak}
}
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const profiles=[
  ['short',1,false,1],['limit',48,false,4],['beyond',52,false,1],['beyond',52,false,4],
  ['tool',48,true,4],['six',96,false,1],['six',96,false,4],['slow',52,true,4],
]
const schedule=[]
for(let block=0;block<(check?1:6);block++){
  for(let i=0;i<profiles.length;i++){
    const j=(block*3+i)%profiles.length
    const [shape,n,tool,count]=profiles[j]
    if(check && ![0,3,4,6,7].includes(j))continue
    for(const label of (check?['candidate']:(block+j)%2?['candidate','immediate']:['immediate','candidate'])){
      schedule.push({shape,n,tool,count,block,label})
    }
  }
}
const agent=await startAgentScripts(),outside=await startOutside()
const timed=async (name,promise)=>{
  let timer
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout '+name)),60000)})])
  } finally { clearTimeout(timer) }
}
async function next(events){
  while(true){
    const {done,value}=await events.next()
    assert(!done,'socket closed')
    const raw=value[0].data
    const frame=JSON.parse(raw)
    assert.equal(frame.id,1)
    if(frame.type==='ready')return {frame}
    assert.equal(frame.type,'event')
    assert.notEqual(frame.event,'resync.required')
    if(['chat.message','chat.message.append'].includes(frame.event) && frame.data.message.role==='assistant'){
      return {frame,bytes:Buffer.byteLength(raw)}
    }
  }
}
async function drain(events,sessionId,chunks,tool,start){
  let id,partId,first,wire=0,bytes=0,full=0,appends=0,seen=0,head=[],text=''
  while(true){
    const {frame,bytes:len}=await next(events)
    assert.equal(frame.data.sessionId,sessionId)
    const msg=frame.data.message
    id??=msg.id
    assert.equal(msg.id,id)
    wire+=len
    const part=msg.parts.at(-1)
    const append=frame.event==='chat.message.append'
    if(part?.type!=='text'){
      assert(tool && !seen && !append && msg.completedAt==null)
      continue
    }
    first??=performance.now()-start
    partId??=part.id
    assert.equal(part.id,partId)
    const done=msg.completedAt!=null
    const delta=done?'':chunks[seen]
    assert.notEqual(delta,undefined)
    bytes+=Buffer.byteLength(part.text)
    if(append){
      assert(seen>0 && msg.parts.length===1 && part.text===delta,'wrong suffix')
      appends++
      text+=part.text
    }else{
      full++
      assert(part.text===text+delta,'wrong full snapshot')
      text=part.text
      head=msg.parts.slice(0,-1)
      assert.deepEqual(head.map(p=>p.type),tool?['reasoning','tool']:[])
    }
    if(done){
      assert.equal(seen,chunks.length)
      return {id,partId,text,head,bytes,wire,full,appends,first,done:performance.now()-start}
    }
    seen++
  }
}
async function measure(index,{shape,n,tool,count,block,label}){
  console.log('START',index,shape,count,block,label)
  const orx=await startOrx({agent,outside,binary:binary(label),env:{ORX_TEST_SPEEDUP:'1'}})
  const clients=[]
  try{
    assert.equal(orx.binary(),binary(label))
    await orx.onboard()
    const project=await orx.createProject('fanout')
    const {session}=await orx.api('/api/chat/sessions',{projectId:project.id})
    const url='/api/chat/sessions/'+session.id
    const prompt='Produce '+block+' '+shape+' '+count+'.'
    const thought='Verify the units.'
    const plan='Inspect '+('sample '.repeat(3072))
    const chunks=Array.from({length:n},(_,i)=>('batch'+String(i).padStart(3,'0')+' ').padEnd(shape==='short'?1024:65536,'x'))
    const source=chunks.join('')
    const prelude=tool?[{think:thought},{plan}]:[]
    console.log('INPUT',index,createHash('sha256').update(JSON.stringify([prelude,source])).digest('hex'))
    agent.script(prompt,[{hold:prompt},...prelude,...chunks.map(say=>({say}))])
    await orx.api(url+'/message',{text:prompt})
    await timed('gate',agent.reached(prompt))
    for(let i=0;i<count;i++){
      const socket=new NodeWebSocket(new URL('/api/events/ws',orx.url.replace('http','ws')),{headers:{origin:orx.url}})
      const events=on(socket,'message',{close:['close']})
      clients.push({socket,events})
      await timed('open',once(socket,'open'))
      socket.send(JSON.stringify({type:'subscribe',machine:'local',id:1,prefixes:true,prefixOverflow:true,prefixParts:true,prefixLarge:true}))
      const {frame}=await timed('ready',next(events))
      assert.equal(frame.type,'ready')
    }
    const load=loadavg()[0]/availableParallelism()
    const pid=orx.pid(), before=stats(pid), decoder=process.cpuUsage()
    const start=performance.now()
    const reads=clients.map(async ({events},i)=>{
      if(shape==='slow' && i===count-1)await delay(1000)
      return drain(events,session.id,chunks,tool,start)
    })
    agent.release(prompt)
    const results=await timed('receive',Promise.all(reads))
    const client=process.cpuUsage(decoder)
    const end=stats(pid)
    const a=results[0]
    assert(a.text===source)
    for(const other of results.slice(1)){
      for(const k of ['id','partId','bytes','wire','full','appends'])assert.equal(other[k],a[k],k)
      assert(other.text===source)
      assert.deepEqual(other.head,a.head)
    }
    const {messages}=await orx.api(url+'/history')
    const last=messages.at(-1)
    assert(last.completedAt!=null && last.id===a.id)
    assert(last.parts.at(-1).id===a.partId && last.parts.at(-1).text===source)
    assert.deepEqual(last.parts.slice(0,-1),a.head)
    if(tool)assert(a.head[0].text===thought && JSON.stringify(a.head[1]).includes(plan))
    assert.equal(a.full+a.appends,n+1)
    const expected=label==='candidate'||n<=1?1:tool?47:48
    assert.equal(a.full,expected===1?1:1+n-expected+(n>expected?1:0))
    if(label==='candidate' || n<=expected)assert.equal(a.bytes,source.length)
    if(!check)report({row:'fanout',m:{index,block,label,shape,count,load,n,unique:source.length,body:a.bytes,wire:a.wire,full:a.full,appends:a.appends,amplification:a.bytes/source.length,first:a.first,foreground:a.done,last:Math.max(...results.map(r=>r.done)),serverCpu:end.cpu-before.cpu,clientCpu:(client.user+client.system)/1000,rss:before.rss,peak:end.peak}})
  } finally {
    for(const {socket,events} of clients){
      socket.close()
      await events.return()
    }
    await orx.close()
    if (!process.env.ORX_E2E_KEEP && /^\/(?:private\/)?tmp\/orx-e2e-[A-Za-z0-9]+$/.test(orx.root)) {
      rmSync(orx.root,{recursive:true,force:true})
    }
  }
}
try{
  report({phase:'measure',step:0,of:schedule.length})
  for(const [i,spec] of schedule.entries()){
    await measure(i,spec)
    report({phase:'measure',step:i+1,of:schedule.length,m:{verified:i+1}})
  }
  assert.deepEqual(agent.finish(),[])
}finally{
  await outside.close()
  await agent.close()
}
