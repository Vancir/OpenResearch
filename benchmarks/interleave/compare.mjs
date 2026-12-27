import {resolve} from 'node:path'
import {readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const slots={zero:0,single:1,multi:8}
const keys=Object.keys(slots)
const orders=[keys,keys.toReversed(),['single','multi','zero'],['zero','multi','single'],['multi','zero','single'],['single','zero','multi']]
const cases=[10,50].flatMap(limit=>['solo','alternate','writes'].map(mode=>({limit,mode})))
const sum=values=>values.reduce((a,b)=>a+b,0)
const p95=values=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*.95)-1]
process.env.TEST_PARALLEL_INDEX='24'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
const agent=await startAgentScripts(),outside=await startOutside()
const rounds=smoke?1:12
const shell=s=>"'"+s.replaceAll("'","'\\''")+"'"
const metrics={}
let orx
try{
 orx=await startOrx({agent,outside,env:{ORX_BENCH_SLOTS:'8'}})
 await orx.onboard()
 const project=await orx.createProject('read-pages')
 const create=async()=>'/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const path=await create(),writer=await create(),chatId=path.split('/').at(-1)
 let seeded=0
 const other=[]
 for(const count of smoke?[53]:[4096]){
  const initial=seeded
  report({phase:'seed'+count,step:0,of:count-seeded,unit:'messages'})
  while(seeded<count){
   await orx.api(path+'/shell',{command:"printf '%015000d' "+seeded})
   seeded++
   if([6,12].includes(seeded)){
    const {messages,activeLeafId}=await orx.api(path+'/messages')
    if(seeded===6){
     const text='Try the alternate route.'
     agent.script(text,[{say:'Alternate answer.'}])
     await orx.api(path+'/fork',{messageId:messages[2].id,text})
     for(let n=0;(await orx.api(path)).session.busy;n++){
      assert(n<300)
      await delay(50)
     }
     const fork=(await orx.api(path+'/messages')).messages.slice(-2)
     assert.equal(fork[0].parentId,messages[1].id)
     assert.equal(fork[1].parentId,fork[0].id)
     other.push(...fork.map(m=>m.id))
    }else{
     await orx.api(path+'/branch',{leafId:other.at(-1)})
     await orx.api(path+'/shell',{command:'echo discarded'})
     const side=await orx.api(path+'/messages')
     assert.equal(side.messages.at(-1).parentId,other.at(-1))
     other.push(side.activeLeafId)
    }
    await orx.api(path+'/branch',{leafId:activeLeafId})
   }
   if(seeded%32===0||seeded===count)report({step:seeded-initial})
  }
  const {messages,activeLeafId}=await orx.api(path+'/messages')
  const active=messages.filter(m=>!other.includes(m.id))
  const sideIds=[...active.slice(0,2).map(m=>m.id),...other].map(id=>id.slice(0,12))
  assert.equal(messages.length,count+other.length)
  assert.equal(new Set(messages.map(m=>m.id.slice(0,12))).size,messages.length)
  const ids=active.map(m=>m.id.slice(0,12))
  assert.equal(new Set(ids).size,count)
  assert.equal(activeLeafId,messages.at(-1).id)
  for(let i=0;i<count;i++)assert.equal(active[i].parentId??null,active[i-1]?.id??null)
  const tree=hash(JSON.stringify(messages))
  const pathB=await create(),size=smoke?53:130
  for(let n=0;n<size;n++)await orx.api(pathB+'/shell',{command:'echo companion-'+n})
  const second={chatId:pathB.split('/').at(-1),ids:(await orx.api(pathB+'/messages')).messages.map(m=>m.id.slice(0,12))}
  assert.equal(new Set(second.ids).size,size)
  console.log('TREE',JSON.stringify({count,size,tree,bytes:Buffer.byteLength(JSON.stringify(messages))}))
  report({phase:'reads',step:0,of:rounds*keys.length*cases.length,unit:'visits'})
  let step=0
  const reference={}
  for(let j=0;j<rounds;j++){
   for(const key of orders[j%6]){
    for(const {mode,limit} of cases.slice(j%6).concat(cases.slice(0,j%6))){
     orx.env.ORX_BENCH_SLOTS=String(slots[key])
     await orx.restart()
     const reader=await create()
     const title=['Read',mode,limit,key,j].join(' ')
     const input=resolve(orx.root,'plan.json'),output=resolve(orx.root,'pages-'+step+'.json')
     const switchBranch=j===rounds-1&&mode==='alternate'
     writeFileSync(input,JSON.stringify({chatId,ids,second,writer,title,url:orx.url,limit,mode,side:switchBranch?{sideIds,leaf:other.at(-1),activeLeafId}:null}))
     const command=[process.execPath,resolve(import.meta.dirname,'client.mjs'),input,output].map(shell).join(' ')
     agent.script(title,[{run:command},{say:'Read complete.'}])
     const offset=readFileSync(orx.log,'utf8').length
     await orx.api(reader+'/message',{text:title})
     for(let i=0;;i++){
      if(!(await orx.api(reader)).session.busy)break
      assert(i<1800,title)
      await delay(100)
     }
     if(!existsSync(output))throw Error(title+' '+JSON.stringify(await orx.api(reader+'/messages')).slice(-2500))
     const {results,writes,companion,wall,switched}=JSON.parse(readFileSync(output))
     assert.equal(switched,switchBranch)
     assert.equal(results.length,Math.ceil(count/limit))
     assert.equal(companion.length,mode==='alternate'?results.length-1:0)
     assert.equal(writes.length,mode==='writes'?results.length-1:0)
     const digestOf=records=>hash(JSON.stringify(records.map(r=>r.hash)))
     const digest=digestOf(results),secondDigest=digestOf(companion)
     reference[limit]??=digest
     assert.equal(reference[limit],digest)
     if(companion.length){
      reference['other'+limit]??=secondDigest
      assert.equal(reference['other'+limit],secondDigest)
     }
     const log=readFileSync(orx.log,'utf8').slice(offset).split('\n')
     const visits=(session,pages,extra)=>{
      const rows=log.filter(s=>s.startsWith('VISIT '+session+' ')).map(s=>s.split(' ').slice(2))
      assert.equal(rows.length,pages.length+extra,title)
      assert(rows.every(r=>Number(r[0])===slots[key]&&Number(r[2])>0))
      const measured=rows.slice(0,pages.length)
      assert.deepEqual(measured.map(r=>Number(r[3])),pages.map(r=>r.rows))
      const reasons={first:0,absent:0,leaf:0,cursor:0,version:0,hit:0}
      for(const [,,,,reason] of measured){
       assert(Object.hasOwn(reasons,reason))
       reasons[reason]++
      }
      assert.equal(reasons.hit,sum(measured.map(r=>Number(r[1]))))
      return {hits:reasons.hit,ancestors:sum(measured.map(r=>Number(r[2]))),reasons}
     }
     const counts=visits(chatId,results,switched?2:0)
     const otherCounts=visits(second.chatId,companion,0)
     if(key==='zero')assert.equal(counts.hits,0)
     const rss=smoke?null:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
     const times=results.map(r=>r.elapsed)
     const trial={j,key,count,limit,mode,digest,secondDigest,...counts,otherCounts,rss,times,first:times[0],p95:p95(times),last:times.at(-1),all:sum(times),wall,switched,write:writes.length?median(writes):null,write95:p95(writes),bytes:sum(results.map(r=>r.bytes))}
     console.log('MCP',JSON.stringify(trial))
     const m={}
     for(const metric of ['all','ancestors','write']){
      if(trial[metric]===null)continue
      const id=[key,mode,limit,metric].join('_')
      const data=metrics[id]??=[]
      data.push(trial[metric])
      m[id]=median(data)
     }
     report({step:++step,m})
    }
   }
  }
  assert.equal(hash(JSON.stringify((await orx.api(path+'/messages')).messages)),tree)
 }
 assert.deepEqual(agent.finish(),[])
 console.log('READ_VERIFIED')
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
