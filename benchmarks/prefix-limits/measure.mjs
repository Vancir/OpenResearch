import assert from 'node:assert/strict'
import {on,once} from 'node:events'
import {resolve} from 'node:path'
import {cases,chunk,consume} from './cases.mjs'

process.env.TEST_PARALLEL_INDEX='32'
process.env.ORX_E2E_BINARY=resolve(process.env.P4_CACHE,'overflow/orx')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const {NodeWebSocket}=await import(resolve('e2e/src/terminal.ts'))
const report=record=>console.log('::orx:: '+JSON.stringify(record))
const setup=step=>report({phase:'setup',step,of:3,unit:'checks'})
const schedule=process.env.P4_SMOKE ? [['legacy',1,3,2048,false],['shared',2,3,262144,true],['beyond',1,5,262144,true]] : cases
const of=schedule.reduce((n,[,count,blocks])=>n+2*count*(blocks+1),0)
let step=0,verified=0
const progress=()=>report({phase:'measure',step,of,unit:'frames'})

async function bounded(name,promise){
  let timer
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Timed out at '+name)),60000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function next(events){
  for (;;) {
    const {done,value}=await events.next()
    assert(!done,'closed socket')
    const data=value[0].data
    assert.equal(typeof data,'string')
    const frame=JSON.parse(data)
    assert([1,2].includes(frame.id))
    if(frame.type==='ready')return {frame}
    assert.equal(frame.type,'event')
    assert.notEqual(frame.event,'resync.required')
    if(['chat.message','chat.message.append'].includes(frame.event) && frame.data.message.role==='assistant'){
      return {frame,bytes:Buffer.byteLength(data)}
    }
  }
}

async function measure(orx,agent,projectId,[name,count,blocks,size,prefixes]){
  console.log('START',name,count,blocks,size,prefixes)
  const socket=new NodeWebSocket(new URL('/api/events/ws',orx.url.replace('http','ws')),{headers:{origin:orx.url}})
  const events=on(socket,'message',{close:['close']})
  const stats=[0,1].map(overflow=>({overflow,name,count,blocks,size,prefixes:Number(prefixes),frames:0,full:0,appends:0,body:0,wire:0,completion:0,firstRepeat:0}))
  try{
    await bounded('open',once(socket,'open'))
    for(const id of [1,2]){
      socket.send(JSON.stringify({type:'subscribe',machine:'local',id,prefixes,prefixOverflow:id===2}))
      const {frame}=await bounded('subscription',next(events))
      assert.equal(frame.type,'ready')
      assert.equal(frame.id,id)
    }
    const streams=[]
    for(let i=0;i<count;i++){
      const {session}=await orx.api('/api/chat/sessions',{projectId})
      const url='/api/chat/sessions/'+session.id
      const token='Limit '+name+' stream '+i+'.'
      const gate=k=>token+' '+k
      const chunks=Array.from({length:blocks},(_,k)=>chunk(i,k,size))
      assert(chunks.every(c=>c.length===chunks[0].length))
      agent.script(token,[...chunks.flatMap((say,k)=>[{hold:gate(k)},{say}]),{hold:gate(blocks)}])
      await orx.api(url+'/message',{text:token})
      await bounded(gate(0),agent.reached(gate(0)))
      streams.push({url,gate,arms:stats.map(stats=>({id:session.id,width:chunks[0].length,source:chunks.join(''),text:'',prefixes,stats}))})
      console.log('HELD',name,i+1,count)
    }
    for(let k=0;k<=blocks;k++){
      for(const stream of streams){
        const gate=stream.gate(k)
        if(k)await bounded(gate,agent.reached(gate))
        agent.release(gate)
        const seen=new Set()
        for(let i=0;i<2;i++){
          const {frame,bytes}=await bounded('receive '+gate,next(events))
          assert(!seen.has(frame.id))
          seen.add(frame.id)
          consume(stream.arms[frame.id-1],frame,bytes,k,k===blocks)
          step++
        }
        assert.equal(stream.arms[0].messageId,stream.arms[1].messageId)
        assert.equal(stream.arms[0].partId,stream.arms[1].partId)
        if(step%16===0 || step===of)progress()
      }
    }
    for(const stream of streams){
      const {messages}=await orx.api(stream.url+'/history')
      const final=messages.at(-1)
      assert(final.completedAt!=null && final.id===stream.arms[0].messageId)
      assert(final.parts.length===1 && final.parts[0].text===stream.arms[0].source,'stored source')
    }
    const unique=count*blocks*size
    for(const arm of stats){
      assert.equal(arm.frames,count*(blocks+1))
      assert(arm.wire>arm.body && arm.body>=unique)
      report({row:'wire',m:{...arm,unique,amplification:arm.body/unique,correct:1}})
    }
    assert(stats[1].body<=stats[0].body)
    if(!prefixes)assert.equal(stats[1].appends,0)
    if(prefixes && !['spill-limit','compete'].includes(name))assert.equal(stats[1].body,unique)
    if(name==='spill-limit')assert.equal(stats[1].firstRepeat,13)
    report({step,m:{verified:++verified}})
  }finally{
    socket.close()
    await events.return()
  }
}

const agent=await startAgentScripts(),outside=await startOutside()
let orx
const watchdog=setTimeout(()=>{throw Error('Suite timeout')},900000)
try{
  orx=await startOrx({agent,outside,env:{ORX_TEST_SPEEDUP:'1'}})
  setup(1)
  await orx.onboard()
  setup(2)
  const project=await orx.createProject('prefix')
  setup(3)
  progress()
  for(const visit of schedule)await measure(orx,agent,project.id,visit)
  assert.equal(step,of)
  assert.deepEqual(agent.finish(),[])
}finally{
  clearTimeout(watchdog)
  agent.finish()
  try{await orx?.close()}finally{
    await outside.close()
    await agent.close()
  }
}
