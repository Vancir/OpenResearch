import {resolve} from 'node:path'
import {readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const keys=['current','paged','next']
const orders=[keys,keys.toReversed(),['paged','next','current'],['current','next','paged'],['next','current','paged'],['paged','current','next']]
const builds=smoke?{current:resolve('target/debug/orx-before-transcript'),paged:resolve('target/debug/orx-before-cursor'),next:resolve(process.argv.includes('--count')?'target/debug/orx-cursor-count':'target/debug/orx')}:Object.fromEntries(keys.map(k=>[k,resolve(k,'orx')]))
process.env.ORX_E2E_BINARY=builds.next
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
 const binaries=keys.map(key=>hash(readFileSync(builds[key])))
 console.log('BINARIES',...binaries)
 assert.equal(new Set(binaries).size,keys.length)
 orx=await startOrx({agent,outside})
 await orx.onboard()
 const project=await orx.createProject('read-pages')
 const create=async()=>'/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const path=await create(),writer=await create(),chatId=path.split('/').at(-1)
 let seeded=0
 const other=[]
 for(const count of smoke?[53]:[130,4096]){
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
  const limit=smoke?5:50
  console.log('TREE',JSON.stringify({count,tree,limit,bytes:Buffer.byteLength(JSON.stringify(messages))}))
  report({phase:'read'+count,step:0,of:rounds*keys.length,unit:'visits'})
  let step=0,reference
  for(let j=0;j<rounds;j++){
   for(const key of orders[j%6]){
    await orx.restart('SIGTERM',{binary:builds[key]})
    const reader=await create()
    const title='Read selected pages '+count+' '+j+' '+key
    const input=resolve(orx.root,'plan.json'),output=resolve(orx.root,'pages-'+count+'-'+step+'.json')
    const switchBranch=j===rounds-1&&count<=130
    writeFileSync(input,JSON.stringify({chatId,ids,writer,title,url:orx.url,limit,side:switchBranch?{sideIds,leaf:other.at(-1),activeLeafId}:null}))
    const command=[process.execPath,resolve(import.meta.dirname,'client.mjs'),input,output].map(shell).join(' ')
    agent.script(title,[{run:command},{say:'Read complete.'}])
    const offset=readFileSync(orx.log,'utf8').length
    await orx.api(reader+'/message',{text:title})
    for(let i=0;;i++){
     if(!(await orx.api(reader)).session.busy)break
     assert(i<900)
     await delay(100)
    }
    if(!existsSync(output))throw Error('reader did not complete '+JSON.stringify(await orx.api(reader+'/messages')).slice(-2500))
    const {results,...concurrent}=JSON.parse(readFileSync(output))
    assert.equal(results.length,Math.ceil(count/limit))
    const digest=hash(JSON.stringify(results.map(r=>r.hash)))
    reference??=digest
    assert.equal(reference,digest)
    assert.equal(concurrent.switched,switchBranch)
    const counts={}
    let rss
    if(!smoke||key==='next'&&process.argv.includes('--count')){
     const records=readFileSync(orx.log,'utf8').slice(offset).split('\n').filter(s=>s.startsWith('DECODE '+chatId+' ')).map(s=>s.split(' ').slice(2).map(Number))
     assert.equal(records.length,results.length+1+Number(switchBranch))
     const rows=records.slice(0,results.length)
     assert.deepEqual(rows.map(r=>r[0]),results.map(r=>key==='current'?messages.length:r.rows))
     assert.deepEqual(rows.map(r=>r[1]),results.map((_,i)=>Number(i>0&&key!=='next')))
     assert.deepEqual(rows.map(r=>r[2]),results.map((_,i)=>Number(i>0&&key==='next')))
     counts.scans=rows.map(r=>r[3])
     assert(rows.every(r=>key==='current'?r[3]===0:r[3]>0))
     for(const [i,name] of ['bodies','cursorBodies','cursorIds','ancestors'].entries())counts[name]=rows.reduce((a,r)=>a+r[i],0)
     counts.decoded=counts.bodies+counts.cursorBodies
    }
    if(!smoke){
     rss=Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
    }
    const times=results.map(r=>r.elapsed)
    const sum=n=>times.slice(0,n).reduce((a,b)=>a+b,0)
    const trial={j,key,count,digest,...counts,rss,times,first:times[0],ten:times.length>=10?sum(10):undefined,all:sum(times.length),bytes:results.reduce((a,r)=>a+r.bytes,0),...concurrent}
    console.log('READ',JSON.stringify(trial))
    const m={}
    for(const metric of ['first','ten','all','write']){
     if(trial[metric]===undefined)continue
     const id=key+'_'+metric+'_'+count
     const data=metrics[id]??=[]
     data.push(trial[metric])
     m[id]=median(data)
    }
    report({step:++step,m})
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
