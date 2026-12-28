import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once,on} from 'node:events'
import {availableParallelism,loadavg} from 'node:os'
import {resolve} from 'node:path'

process.env.TEST_PARALLEL_INDEX='33'
const build=label=>resolve(process.env.P4_CACHE,label,'orx')
process.env.ORX_E2E_BINARY=build('overflow')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const {NodeWebSocket}=await import(resolve('e2e/src/terminal.ts'))
const labels=['overflow','multi']
const orders=['01','10']
const cases=[['plain',256,64],['thought',256,64],['tool',256,64],['large',128,2048]]
const blocks=process.env.P4_SMOKE ? 1 : 6
const report=record=>console.log('::orx:: '+JSON.stringify(record))
const load=()=>loadavg()[0]/availableParallelism()
const agent=await startAgentScripts(),outside=await startOutside()
const hosts={}
let prepared=0,verified=0
const setup=()=>report({phase:'setup',step:++prepared,of:6,unit:'checks'})
const progress=()=>report({phase:'measure',step:verified,of:blocks*cases.length*labels.length,unit:'replies'})
const watchdog=setTimeout(()=>{throw Error('ACP suite timeout')},1200000)

function usage(orx){
  const [time,rss]=execFileSync('/bin/ps',['-p',String(orx.pid()),'-o','time=,rss='],{encoding:'utf8'}).trim().split(/\s+/)
  const cpu=time.split(':').reduce((s,p)=>s*60+Number(p),0)*1000
  assert(Number.isFinite(cpu) && Number(rss)>0)
  return {cpu,rss:Number(rss)}
}

async function bounded(label,promise){
  let timer
  try{
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Timeout at '+label)),60000)
    })])
  }finally{clearTimeout(timer)}
}

async function sample(label,block,[shape,n,size],order){
  const {orx,project}=hosts[label]
  const {session}=await orx.api('/api/chat/sessions',{projectId:project.id})
  const url='/api/chat/sessions/'+session.id
  const gate='Release '+verified+'.'
  const token='Stream sample '+verified+'.'
  const source=Array.from({length:n*size/64},(_,i)=>String(i).padStart(6,'0')+' '+('blue sky '.repeat(7)).slice(0,57)).join('')
  assert.equal(Buffer.byteLength(source),n*size)
  const digest=createHash('sha256').update(source).digest('hex')
  const chunks=Array.from({length:n},(_,i)=>source.slice(i*size,(i+1)*size))
  const contents=shape==='large'?'Check units '+('核对🌱 '.repeat(3000)):'Check units'
  const prelude=shape==='thought'?[{think:contents}]:shape==='plain'?[]:[{plan:contents}]
  agent.script(token,[...prelude,{hold:gate},...chunks.map(say=>({say}))])
  const ws=new NodeWebSocket(new URL('/api/events/ws',orx.url.replace('http','ws')),{headers:{origin:orx.url}})
  const events=on(ws,'message',{close:['close']})
  async function next(){
    const item=await events.next()
    const at=performance.now()
    assert(!item.done,'socket closed')
    const raw=item.value[0].data
    const frame=JSON.parse(raw)
    assert.equal(frame.id,1)
    assert(!['down','response'].includes(frame.type))
    assert.notEqual(frame.event,'resync.required')
    return {frame,at,raw}
  }
  try{
    await bounded('connect',once(ws,'open'))
    ws.send(JSON.stringify({type:'subscribe',machine:'local',id:1,prefixes:true,prefixOverflow:true,prefixParts:true}))
    assert.equal((await bounded('subscribe',next())).frame.type,'ready')
    const sent=performance.now()
    await orx.api(url+'/message',{text:token})
    await bounded('agent',agent.reached(gate))
    let prior
    if(prelude.length){
      prior=await bounded('prelude',(async()=>{
        for(;;){
          const {frame}=await next()
          if(frame.event!=='chat.message' || frame.data.sessionId!==session.id || frame.data.message.role!=='assistant')continue
          const {message}=frame.data
          assert.equal(message.parts.length,1)
          const [part]=message.parts
          if(shape!=='thought'){
            assert.equal(part.type,'tool')
            if(part.state.status==='running')continue
            assert.equal(part.state.status,'completed')
            assert(JSON.stringify(part).includes(contents))
          }else{
            assert.equal(part.type,'reasoning')
            assert.equal(part.text,'Check units')
          }
          return message
        }
      })())
    }
    const ready=performance.now()-sent
    const base=usage(orx)
    const loadStart=load()
    const frames=[]
    const start=performance.now()
    agent.release(gate)
    await bounded('completion',(async()=>{
      for(;;){
        const item=await next()
        const {frame}=item
        if(frame.type!=='event' || frame.data?.sessionId!==session.id)continue
        if(!['chat.message','chat.message.append'].includes(frame.event))continue
        if(frame.data.message.role!=='assistant')continue
        frames.push(item)
        if(frame.data.message.completedAt!=null)return
      }
    })())
    const end=usage(orx)
    const loadEnd=load()
    const first=frames[0].at-start,done=frames.at(-1).at-start
    const multipart=Boolean(prior && label==='multi')
    const count=frames.length-1
    assert.equal(count,n)
    const id=frames[0].frame.data.message.id,part=frames[0].frame.data.message.parts.at(-1).id
    assert(id && part && (!prior || id===prior.id))
    let wire=0,text='',appends=0,headBytes=0
    const gaps=[]
    for(const [i,{at,frame,raw}] of frames.entries()){
      const {message}=frame.data
      assert.equal(message.id,id)
      const append=(!prior || multipart) && i>0
      if(multipart && i===0){
        headBytes=Buffer.byteLength(JSON.stringify([prior.parts[0]]))
        assert.equal(frame.data.headBytes,headBytes)
      }else assert.equal(frame.data.headBytes,undefined)
      assert.equal(message.parts.length,append?1:prelude.length+1)
      if(prior && !append)assert.deepEqual(message.parts[0],prior.parts[0])
      const tail=message.parts.at(-1)
      assert.equal(tail.id,part)
      assert.equal(tail.type,'text')
      if(append)appends++
      assert.equal(frame.event,append?'chat.message.append':'chat.message')
      const full=append?text+tail.text:tail.text
      assert(full.startsWith(text) && source.startsWith(full),'prefix')
      const advanced=(full.length-text.length)/size
      assert(Number.isInteger(advanced))
      assert.equal(advanced,i===count?0:1)
      text=full
      wire+=Buffer.byteLength(raw)
      if(i && i<count)gaps.push(at-frames[i-1].at)
    }
    assert(text===source,'reconstruction')
    const {messages}=await orx.api(url+'/history')
    const stored=messages.at(-1)
    assert(stored.id===id && stored.completedAt!=null && stored.parts.at(-1).text===source,'history')
    const finalParts=structuredClone(frames.at(-1).frame.data.message.parts)
    finalParts.at(-1).text=text
    if(multipart)finalParts.unshift(prior.parts[0])
    assert.deepEqual(stored.parts,finalParts)
    const last=frames[count-1].at-start
    const p95=gaps.sort((a,b)=>a-b)[Math.ceil(.95*gaps.length)-1]
    const cpu=end.cpu-base.cpu
    assert(cpu>=0)
    console.log('INPUT',verified,shape,label,digest)
    report({row:'delivery',m:{block,order,shape,label,n,size,ready,loadStart,loadEnd,first,last,done,p95,wire,cpu,headBytes,appends,rssBefore:base.rss,rssAfter:end.rss,frames:frames.length,correct:1}})
    report({step:++verified,m:{verified}})
    progress()
  }finally{ws.close();await events.return()}
}

try{
  for(const label of labels){
    console.log('START',label,load())
    const orx=await startOrx({agent,outside,binary:build(label),env:{ORX_TEST_SPEEDUP:'1'}})
    hosts[label]={orx}
    setup()
    await orx.onboard()
    setup()
    hosts[label].project=await orx.createProject('burst')
    setup()
  }
  progress()
  for(let block=0;block<blocks;block++){
    for(let visit=0;visit<cases.length;visit++){
      const position=(block+visit)%cases.length
      for(let order=0;order<labels.length;order++){
        const label=labels[orders[(block+position)%orders.length][order]]
        console.log('START',verified,label,cases[position][0],load())
        await sample(label,block,cases[position],order)
      }
    }
  }
  assert.equal(verified,blocks*cases.length*labels.length)
  assert.deepEqual(agent.finish(),[])
}finally{
  agent.finish()
  try{await Promise.all(Object.values(hosts).map(({orx})=>orx.close()))}finally{
    await outside.close()
    await agent.close()
    clearTimeout(watchdog)
  }
}
