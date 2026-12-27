import {resolve} from 'node:path'
import {readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const keys=['current','next']
const orders=[keys,keys.toReversed()]
const binary=key=>smoke?process.env.ORX_E2E_BINARY:resolve(key==='fixed'?'next':key,'orx')
const cases=[10,50].flatMap(limit=>['solo','alternate','writes','append'].map(mode=>({limit,mode})))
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
 orx=await startOrx({agent,outside,binary:binary('current')})
 await orx.onboard()
 const project=await orx.createProject('read-pages')
 const create=async()=>'/api/chat/sessions/'+(await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const path=await create(),writer=await create(),chatId=path.split('/').at(-1)
 async function select(path,leafId){
  assert.equal((await orx.api(path+'/branch',{leafId})).activeLeafId,leafId)
  for(let n=0;;n++){
   const {session}=await orx.api(path)
   assert.equal(session.activeLeafId,leafId)
   if(!session.busy)return
   assert(n<300,'branch still busy '+leafId)
   await delay(50)
  }
 }
 async function invoke(reader,title,input,output){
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
  return offset
 }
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
     await select(path,other.at(-1))
     await orx.api(path+'/shell',{command:'echo discarded'})
     const side=await orx.api(path+'/messages')
     assert.equal(side.messages.at(-1).parentId,other.at(-1))
     other.push(side.activeLeafId)
    }
    await select(path,activeLeafId)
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
  const pathB=await create(),size=count
  report({phase:'second',step:0,of:size,unit:'messages'})
  for(let n=0;n<size;n++){
   await orx.api(pathB+'/shell',{command:'echo companion-'+n})
   if((n+1)%32===0||n+1===size)report({step:n+1})
  }
  const original=(await orx.api(pathB+'/messages')).messages
  const second={chatId:pathB.split('/').at(-1),ids:original.map(m=>m.id.slice(0,12))}
  for(let i=1;i<size;i++)assert.equal(original[i].parentId,original[i-1].id)
  assert.equal(new Set(second.ids).size,size)
  const probe=await create()
  for(let n=0;n<52;n++)await orx.api(probe+'/shell',{command:'echo probe-'+n})
  console.log('TREE',JSON.stringify({count,size,tree,bytes:Buffer.byteLength(JSON.stringify(messages))}))
  const stages=[['reads',cases],['growth',[10,50].map(limit=>({limit,mode:'growth'}))]]
  let step=0
  const reference={}
  for(const [phase,scenarios] of stages){
   let completed=0
   report({phase,step:0,of:rounds*keys.length*scenarios.length,unit:'visits'})
   for(let j=0;j<rounds;j++){
    for(const {mode,limit} of scenarios.slice(j%scenarios.length).concat(scenarios.slice(0,j%scenarios.length))){
     const growth=mode==='growth'
     const target=growth?second.chatId:chatId
     const length=count-2*Number(growth)
     for(const variant of orders[j%2]){
      const key=growth&&variant==='current'?'fixed':variant
      orx.env.ORX_BENCH_MODE=smoke&&key==='current'?'fixed':key
      await orx.restart('SIGTERM',{binary:binary(key)})
      const reader=await create()
      const sink=growth?pathB:mode==='append'?await create():writer
      if(growth){
       const text='Prepare equal branch '+j+' '+limit+' '+variant
       agent.script(text,[{say:'Branch ready.'}])
       await orx.api(pathB+'/fork',{messageId:original.at(-1).id,text})
       for(let n=0;(await orx.api(pathB)).session.busy;n++){
        assert(n<1200)
        await delay(50)
       }
      }
      const title=['Read',mode,limit,key,j].join(' ')
      const input=resolve(orx.root,'plan.json'),output=resolve(orx.root,'pages-'+step+'.json')
      const switchBranch=j===rounds-1&&mode==='alternate'
      writeFileSync(input,JSON.stringify({chatId:target,ids:growth?second.ids.slice(0,-1):ids,second,writer:sink,title,url:orx.url,limit,mode,side:switchBranch?{sideIds,leaf:other.at(-1),activeLeafId,probe}:null}))
      const offset=await invoke(reader,title,input,output)
      const {results,writes,companion,wall,switched,spans}=JSON.parse(readFileSync(output))
      assert.equal(switched,switchBranch)
      assert.equal(results.length,Math.ceil(length/limit))
      assert.equal(companion.length,mode==='alternate'?results.length-1:0)
      const append=mode==='append'
      assert.equal(writes.length,mode==='writes'?results.length-1:(append||growth)?Math.min(24,results.length-1):0)
      assert.equal(spans.length,(append||growth)?writes.length:0)
      const overlap=spans.filter(([a,b])=>results.some(r=>r.start<b&&r.end>a)).length
      if(append){
       assert(overlap>0)
       const saved=(await orx.api(sink+'/messages')).messages
       assert.equal(saved.length,writes.length)
       assert(saved.every((m,i)=>m.parentId===(saved[i-1]?.id??null)||(!i&&!m.parentId)))
      }
      const digestOf=records=>hash(JSON.stringify(records.map(r=>r.hash)))
      const digest=digestOf(results),secondDigest=digestOf(companion)
      const pairKey=phase+limit
      reference[pairKey]??=digest
      assert.equal(reference[pairKey],digest)
      if(companion.length){
       reference['other'+limit]??=secondDigest
       assert.equal(reference['other'+limit],secondDigest)
      }
      const log=readFileSync(orx.log,'utf8').slice(offset).split('\n')
      const visits=(session,pages,extra)=>{
       const rows=log.filter(s=>s.startsWith('VISIT '+session+' ')).map(s=>s.split(' ').slice(2))
       assert.equal(rows.length,pages.length+extra,title)
       assert(rows.every(r=>Number(r[0])===8&&Number(r[2])>0))
       const measured=rows.slice(0,pages.length)
       assert.deepEqual(measured.map(r=>Number(r[3])),pages.map(r=>r.rows))
       const reasons={first:0,absent:0,leaf:0,cursor:0,scope:0,connection:0,external:0,local:0,hit:0,extended:0}
       for(const [,,,,reason] of measured){
        assert(Object.hasOwn(reasons,reason))
        reasons[reason]++
       }
       assert.equal(reasons.hit+reasons.extended,sum(measured.map(r=>Number(r[1]))))
       return {hits:reasons.hit+reasons.extended,ancestors:sum(measured.map(r=>Number(r[2]))),reasons}
      }
      const counts=visits(target,results,switched?5:0)
      const otherCounts=visits(growth?chatId:second.chatId,companion,0)
      const transactions=(name,id)=>log.filter(s=>s.startsWith(name+' '+id+' ')).map(s=>s.split(' ').slice(2).map(Number))
      const reads=transactions('READ_TX',target).slice(0,results.length)
      const updates=transactions('WRITE_TX',sink.split('/').at(-1))
      assert.equal(reads.length,results.length)
      assert.equal(updates.length,append||growth?writes.length:0)
      const txOverlap=updates.filter(([,a,b])=>reads.some(([x,y])=>a<y&&x<b)).length
      if(growth){
       assert.equal(overlap,0)
       assert.equal(txOverlap,0)
       if(key==='next')assert.equal(counts.reasons.extended,writes.length)
       else assert.equal(counts.reasons.leaf,writes.length)
      }
      const rss=smoke?null:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
      const times=results.map(r=>r.elapsed)
      const trial={j,key,count:length,limit,mode,writes,updates,reads,txOverlap,digest,secondDigest,...counts,otherCounts,rss,times,overlap,first3:sum(times.slice(0,3)),first10:sum(times.slice(0,10)),first:times[0],p95:p95(times),last:times.at(-1),all:sum(times),wall,switched,write:writes.length?median(writes):null,write95:writes.length?p95(writes):null,bytes:sum(results.map(r=>r.bytes))}
      console.log('MCP',JSON.stringify(trial))
      const m={}
      for(const metric of ['all','ancestors','hits','write','write95','p95','wall','first3','first10']){
       if(trial[metric]===null)continue
       const id=[key,mode,limit,metric].join('_')
       const data=metrics[id]??=[]
       data.push(trial[metric])
       m[id]=median(data)
      }
      step++
      report({step:++completed,m})
     }
    }
   }
  }
  const final=(await orx.api(path+'/messages')).messages
  assert.equal(hash(JSON.stringify(final.slice(0,messages.length))),tree)
  assert.equal(final.length,messages.length)
  const grown=(await orx.api(pathB+'/messages')).messages
  assert.deepEqual(grown.slice(0,size),original)
  const additions=grown.slice(size)
  const perLimit=[10,50].map(limit=>Math.min(24,Math.ceil((count-2)/limit)-1)+2)
  assert.equal(additions.length,2*rounds*sum(perLimit))
  let index=0
  for(let j=0;j<rounds;j++){
   for(const n of j%2?perLimit.toReversed():perLimit){
    for(const _key of keys){
     for(let i=0;i<n;i++,index++)assert.equal(additions[index].parentId,i?additions[index-1].id:original.at(-2).id)
    }
   }
  }
  await select(pathB,original.at(-1).id)
  report({phase:'snapshot',step:0,of:1,unit:'checks'})
  orx.env.ORX_BENCH_MODE='next'
  const gate=orx.root
  const target=probe.split('/').at(-1)
  orx.env.ORX_BENCH_GATE=gate
  orx.env.ORX_BENCH_SESSION=target
  await orx.restart('SIGTERM',{binary:binary('next')})
  {
   const {messages,activeLeafId}=await orx.api(probe+'/messages')
   const input=resolve(gate,'plan.json'),output=resolve(gate,'snapshot.json')
   writeFileSync(input,JSON.stringify({gate,chatId:target,leaf:activeLeafId,ids:messages.map(m=>m.id.slice(0,12)),limit:10,url:orx.url}))
   const offset=await invoke(await create(),'Check snapshot',input,output)
   const log=readFileSync(orx.log,'utf8').slice(offset).split('\n')
   const lines=name=>log.filter(l=>l.startsWith(name+' '+target+' ')).map(l=>l.split(' ').slice(2))
   const reads=lines('READ_TX').map(r=>r.map(Number)),updates=lines('WRITE_TX').map(r=>r.map(Number))
   const reasons=lines('VISIT').map(r=>r[4])
   const {pages,committed}=JSON.parse(readFileSync(output))
   assert.deepEqual(lines('LEAVES'),[[activeLeafId,committed]])
   assert.notEqual(activeLeafId,committed)
   assert.equal(pages.length,4)
   assert.equal(reads.length,4)
   assert.equal(updates.length,17)
   assert.deepEqual(reasons,['first','extended','leaf','first'])
   assert(reads[0][0]<updates[0][1]&&updates[0][2]<reads[0][1])
   console.log('SNAPSHOT',JSON.stringify({reads,updates,reasons,leaves:[activeLeafId,committed],hashes:pages.map(p=>p.hash)}))
  }
  report({step:1})
  report({phase:'capacity',step:0,of:5,unit:'checks'})
  delete orx.env.ORX_BENCH_GATE
  delete orx.env.ORX_BENCH_SESSION
  async function fill(route,length,excluded=[]){
   const history=async()=>(await orx.api(route+'/messages')).messages.filter(m=>!excluded.includes(m.id))
   const start=(await history()).length
   assert(start<=length)
   for(let i=start;i<length;i++)await orx.api(route+'/shell',{command:'echo capacity-'+i})
   const rows=await history()
   const ids=rows.map(m=>m.id.slice(0,12))
   assert.equal(ids.length,length)
   assert.equal(new Set(ids).size,length)
   for(let i=1;i<length;i++)assert.equal(rows[i].parentId,rows[i-1].id)
   return {chatId:route.split('/').at(-1),ids}
  }
  let rotations=0
  const digests=new Map()
  async function rotate(rotation,serial=false){
   await orx.restart('SIGTERM',{binary:binary('next')})
   const input=resolve(orx.root,'plan.json'),output=resolve(orx.root,'cap-'+rotations+'.json')
   writeFileSync(input,JSON.stringify({rotation,serial,limit:10}))
   const offset=await invoke(await create(),'Rotate '+rotations,input,output)
   const pages=JSON.parse(readFileSync(output))
   const lines=readFileSync(orx.log,'utf8').slice(offset).split('\n')
   const stats=rotation.map(({chatId,ids},i)=>{
    const log=lines.filter(l=>l.startsWith('VISIT '+chatId+' ')).map(l=>l.split(' '))
    assert.equal(log.length,Math.ceil(ids.length/10))
    assert.equal(pages[i].length,log.length)
    const digest=hash(JSON.stringify(pages[i].map(r=>r.hash)))
    const key=chatId+':'+ids.length
    if(digests.has(key))assert.equal(digests.get(key),digest)
    digests.set(key,digest)
    const misses=log.flatMap((l,j)=>j&&l[3]==='0'?[[j*10,l[6]]]:[])
    return {digest,hits:sum(log.map(l=>Number(l[3]))),rows:sum(log.map(l=>Number(l[4]))),pages:log.length,misses,ms:sum(pages[i].map(r=>r.elapsed))}
   })
   const rss=smoke?null:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
   console.log('CAPACITY',JSON.stringify({sessions:rotation.length,length:rotation[0].ids.length,serial,stats,rss}))
   report({step:++rotations})
  }
  await rotate([{chatId,ids},second])
  const targetSize=smoke?64:5000
  const pair=[await fill(path,targetSize,other),await fill(pathB,targetSize,additions.map(m=>m.id))]
  await rotate(pair,true)
  await rotate(pair)
  const small=[]
  for(let i=0;i<9;i++)small.push(await fill(await create(),smoke?11:21))
  await rotate(small.slice(0,8))
  await rotate(small)
 }
 assert.deepEqual(agent.finish(),[])
 console.log('READ_VERIFIED')
}finally{
 try{
  await orx?.close()
  if(orx&&/^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 }finally{await outside.close();await agent.close()}
}
