import {resolve} from 'node:path'
import {readFileSync,writeFileSync,mkdirSync,existsSync,openSync,readSync,closeSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const smoke=process.argv.includes('--smoke')
const resume=process.argv.includes('--resume-large')
assert(!resume||!smoke)
const keys=['current','next']
const binary=()=>resolve('server','orx')
const order=seed=>seed%2?keys.toReversed():keys
const sum=values=>values.reduce((a,b)=>a+b,0)
const p95=values=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*.95)-1]
process.env.TEST_PARALLEL_INDEX='24'
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const hash=data=>createHash('sha256').update(data).digest('hex')
const report=data=>{if(!smoke)console.log('::orx:: '+JSON.stringify(data))}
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
 async function invoke(reader,title,input,output){
  const command=[process.execPath,resolve(import.meta.dirname,'client.mjs'),input,output].map(shell).join(' ')
  agent.script(title,[{run:command},{say:'Read complete.'}])
  const offset=statSync(orx.log).size
  await orx.api(reader+'/message',{text:title})
  for(let i=0;;i++){
   if(!(await orx.api(reader)).session.busy)break
   assert(i<1800,title)
   await delay(100)
  }
  if(!existsSync(output))throw Error(title+' '+JSON.stringify(await orx.api(reader+'/messages')).slice(-2500))
  return offset
 }
 const digests=new Map()
 const targets=smoke?[31,53,55,57,60]:[6000,7168,7200,7250,8000]
 const prefixes=new Set(),duplicates=new Set()
 const sessions=[await create(),await create(),await create(),await create()]
 async function extend(path,start,end,advance){
  for(let i=start;i<end;i++){
   await orx.api(path+'/shell',{command:'echo entry-'+i})
   advance()
  }
  const {messages,activeLeafId}=await orx.api(path+'/messages')
  assert.equal(messages.length,end)
  assert.equal(messages.at(-1).id,activeLeafId)
  for(let i=0;i<end;i++){
   assert.match(messages[i].id,/^msg_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
   if(i)assert.equal(messages[i].parentId,messages[i-1].id)
  }
  const ids=messages.map(m=>m.id)
  assert.equal(new Set(ids).size,end)
  for(const id of ids.slice(start)){
   const short=id.slice(0,12)
   if(prefixes.has(short))duplicates.add(short)
   prefixes.add(short)
  }
  return {chatId:path.split('/').at(-1),ids,leaf:activeLeafId}
 }
 let token=0
 async function probe(plan){
  const input=resolve(orx.root,'plan.json'),output=resolve(orx.root,'response-'+(++token)+'.json')
  writeFileSync(input,JSON.stringify({...plan,duplicates:[...duplicates]}))
  const offset=await invoke(await create(),'Read sample '+token+'.',input,output)
  const fd=openSync(orx.log,'r')
  const data=Buffer.alloc(statSync(orx.log).size-offset)
  try{assert.equal(readSync(fd,data,0,data.length,offset),data.length)}finally{closeSync(fd)}
  const lines=data.toString('utf8').split('\n')
  return {result:JSON.parse(readFileSync(output)),lines}
 }
 const snapshot=[]
 const small=[]
 let n=0
 const first=smoke?31:130
 const mini=21
 const initial=(resume?0:first+9*mini)+keys.length*31
 report({phase:'short',step:0,of:initial,unit:'messages'})
 const advance=()=>{if(++n%32===0||n===initial)report({step:n})}
 const solo=resume?null:await extend(await create(),0,first,advance)
 if(!resume)for(let i=0;i<9;i++)small.push(await extend(await create(),0,mini,advance))
 for(const key of keys)snapshot.push(await extend(await create(),0,31,advance))
 let index=0
 async function trial(name,key,j,rotation,{limit=10,serial=false,lead=0,parallel=false}={}){
  orx.env.ORX_BENCH_MODE=key
  orx.env.ORX_BENCH_PAIRS=name==='forced'?String(Math.ceil(rotation[0].ids.length/limit)-lead):'0'
  await orx.restart('SIGTERM',{binary:binary(key)})
  const {result:{pages,wall,pairs},lines}=await probe({rotation,serial,lead,parallel,limit})
  const logs=lines.filter(l=>l.startsWith('VISIT ')).map(l=>l.split(' '))
  const reads=lines.filter(l=>l.startsWith('READ_TX ')).map(l=>l.split(' '))
  assert.equal(pages.length,rotation.length)
  const events=pages.flatMap((rows,i)=>rows.map((r,k)=>({...r,i,k}))).sort((a,b)=>a.start-b.start)
  assert.equal(events.length,logs.length)
  assert(logs.every(row=>row[7]===key))
  assert.equal(events.length,reads.length)
  assert.equal(pairs,parallel?pages[0].length-lead:0)
  let txOverlap=0,rpcOverlap=0
  const byWave=(i,k)=>!parallel?k:i===0?k:k+lead
  if(parallel){
   const anchors=new Map()
   for(const event of events){
    const {i,k}=event
    const ids=rotation[i].ids
    const anchor=ids[ids.length-k*limit]??'-'
    if(!anchors.has(anchor))anchors.set(anchor,[])
    anchors.get(anchor).push(event)
   }
   const timing=reads.map(([,chat,open,close,a,b])=>{assert.equal(chat,rotation[0].chatId);assert(+open<=+a&&+a<=+b&&+b<=+close);return [+a,+b]}).sort((a,b)=>a[0]-b[0])
   for(let k=0;k<pairs;k++){
    const q=lead+2*k
    const [a,b]=timing.slice(q,q+2)
    if(b[0]<a[1])txOverlap++
    const l=pages[0][lead+k],r=pages[1][k]
    if(Math.max(l.start,r.start)<Math.min(l.end,r.end))rpcOverlap++
   }
   assert.equal(rpcOverlap,pairs)
   logs.forEach((log,j)=>{
    const event=anchors.get(log[6])?.shift()
    assert(event)
    assert.equal(byWave(event.i,event.k),byWave(events[j].i,events[j].k))
    event.log=log
   })
  }
  const hashes=pages.map((list,i)=>{
   const {chatId,ids}=rotation[i]
   assert.equal(list.length,Math.ceil(ids.length/limit))
   const digest=hash(JSON.stringify(list.map(r=>r.hash)))
   const match=chatId+':'+ids.length+':'+limit
   if(!digests.has(match))digests.set(match,digest)
   assert.equal(digest,digests.get(match))
   return digest
  })
  const counts=rotation.map(()=>({rows:0,hits:0,misses:[]}))
  let cache=0
  for(const [i,row] of events.entries()){
   const [,id,hit,visited,decoded,memory,bookmark]=row.log??logs[i]
   const ids=rotation[row.i].ids
   assert.equal(bookmark,ids[ids.length-row.k*limit]??'-')
   const [,chat,a,b]=reads[i]
   assert.equal(id,rotation[row.i].chatId)
   assert.equal(chat,id)
   assert(+a<=+b)
   assert.equal(+decoded,row.rows)
   assert(+visited>=row.rows&&(+hit===0||+hit===1))
   if(!row.k)assert.equal(+hit,0)
   const count=counts[row.i]
   count.rows+=+visited
   count.hits+=+hit
   if(row.k&&!+hit)count.misses.push(row.k*limit)
   cache=Math.max(cache,+memory)
  }
  assert(cache<=512*1024)
  const active=lines.filter(l=>l.startsWith('ACTIVE ')).map(l=>l.split(' ').slice(1).map(Number))
  if(name==='forced'){
   assert.equal(txOverlap,pairs)
   assert.equal(active.length,pairs)
   active.forEach(([wave,count,bytes],n)=>{assert.equal(wave,n);assert(count===1||count===2);assert(bytes>0)})
   console.log(smoke?'CHECK_OVERLAP':'OVERLAP',JSON.stringify({key,pairs,txOverlap,hashes,counts,cache,shared:active.filter(a=>a[1]===1).length,held:Math.max(...active.map(a=>a[2]))}))
   report({step:++index})
   return
  }
  assert.equal(active.length,0)
  const ms=events.map(e=>e.elapsed)
  const rss=smoke?null:Number(readFileSync('/proc/'+orx.pid()+'/status','utf8').match(/^VmHWM:\s+(\d+) kB/m)[1])/1024
  const full=events.filter(e=>e.before?.length>12).length
  const sample={name,key,j,full,duplicatePrefixes:duplicates.size,limit,lead,serial,length:rotation[0].ids.length,parallel,pairs,rpcOverlap,txOverlap,hashes,counts,wall,rss,cache,all:sum(ms),p95:p95(ms),first3:sum(ms.slice(0,3)),first10:sum(ms.slice(0,10)),last:ms.at(-1),bytes:sum(events.map(e=>e.bytes)),pages:ms.length,rows:sum(counts.map(r=>r.rows)),hits:sum(counts.map(r=>r.hits))}
  assert(wall*(parallel?2:1)>=sample.all-1e-6&&cache>0)
  console.log(smoke?'CHECK_CAP':'CAP',JSON.stringify(sample))
  const m={}
  const fields=['below','above','margin'].includes(name)?[]:['wall','rows','first10','p95']
  for(const stat of fields){
   const id=[key,name,stat].join('_')
   const history=metrics[id]??=[]
   history.push(sample[stat])
   m[id]=median(history)
  }
  assert(Object.keys(metrics).length<=64)
  report({step:++index,m})
 }
 async function compare(phase,groups,reps=rounds){
  index=0
  report({phase,step:0,of:reps*groups.length*keys.length,unit:'visits'})
  for(let j=0;j<reps;j++){
   for(let k=0;k<groups.length;k++){
    const i=(k+j)%groups.length
    const [name,rotation,opts]=groups[i]
    for(const key of order(i+j))await trial(name,key,j,rotation,opts)
   }
  }
 }
 async function growing(paths){
  report({phase:'growing',step:0,of:rounds*2,unit:'visits'})
  const [{chatId,ids},...others]=paths
  const path=sessions[0]
  async function fork(messageId,text){
   agent.script(text,[{say:'Branch ready.'}])
   await orx.api(path+'/fork',{messageId,text})
   for(let n=0;(await orx.api(path)).session.busy;n++){
    assert(n<1200)
    await delay(50)
   }
   const {messages,activeLeafId}=await orx.api(path+'/messages')
   const parent=new Map(messages.map(m=>[m.id,m.parentId]))
   assert.equal(parent.get(parent.get(activeLeafId)),ids[ids.indexOf(messageId)-1])
   return activeLeafId
  }
  const otherLeaf=await fork(ids[1],'Prepare sibling.')
  const growth={end:smoke?50:400,others,otherLeaf}
  let expected,step=0
  for(let j=0;j<rounds;j++){
   for(const key of j%2?['next','strict']:['strict','next']){
    orx.env.ORX_BENCH_MODE=key
    orx.env.ORX_BENCH_PAIRS='0'
    await orx.restart('SIGTERM',{binary:binary(key)})
    await orx.api(path+'/branch',{leafId:ids.at(-1)})
    const leaf=await fork(ids.at(-1),'Grow '+key+' '+j+'.')
    const {result:{pages,updates},lines}=await probe({growth,chatId,ids,leaf,limit:smoke?5:10,url:orx.url})
    const reads=lines.filter(l=>l.startsWith('VISIT '+chatId+' ')).map(l=>l.split(' '))
    assert.equal(reads.length,6)
    assert.equal(pages.length,6)
    assert.deepEqual(updates.map(w=>w.length),[0,1,8,9])
    const hashes=pages.map(p=>p.hash)
    expected??=hashes
    assert.deepEqual(hashes,expected)
    const details=reads.map((row,i)=>{
     assert.equal(row[7],key)
     assert.equal(row[6],ids[growth.end-i*(smoke?5:10)])
     assert(+row[5]<=524288)
     return {hit:+row[2],rows:+row[3],sparse:+row[8],ms:pages[i].elapsed}
    })
    assert.equal(details[1].sparse,smoke?0:1)
    assert.deepEqual(details.slice(1,5).map(r=>r.hit),smoke||key==='next'?[1,1,1,0]:[1,0,0,0])
    console.log(smoke?'CHECK_GROW':'GROW',JSON.stringify({j,key,hashes,details,updates}))
    report({step:++step})
   }
  }
 }
 if(!resume)await compare('controls',[['short',[solo]],['nine',small]])
 let previous=0
 for(const [i,length] of targets.entries()){
  if(resume&&i!==targets.length-1)continue
  const count=i===0?4:3
  const size=count*(length-previous)
  let done=0
  report({phase:'fill'+i,step:0,of:size,unit:'messages'})
  const step=()=>{if(++done%32===0||done===size)report({step:done})}
  const paths=[]
  for(const session of sessions.slice(0,count))paths.push(await extend(session,previous,length,step))
  assert.equal(done,size)
  console.log("PREFIXES",JSON.stringify({length,unique:prefixes.size,duplicatePrefixes:duplicates.size}))
  previous=length
  if(i===0){
   await compare('pressure',[['four',paths],['triple',paths.slice(0,3)],['parallel',[paths[0],paths[0]],{lead:2,parallel:true}]])
   report({phase:'forced',step:0,of:keys.length,unit:'checks'})
   index=0
   for(const key of keys)await trial('forced',key,0,[paths[0],paths[0]],{lead:2,parallel:true})
  }else if(i<4){
   await compare('boundary'+i,[[['below','margin','above'][i-1],paths]],1)
  }else{
   await compare('large',[['large',paths],['serial',paths,{serial:true}],['wide',paths,{limit:50}]])
   await growing(paths)
  }
 }
 report({phase:'snapshot',step:0,of:keys.length,unit:'checks'})
 for(const [i,key] of keys.entries()){
  const gate=resolve(orx.root,'gate-'+key)
  mkdirSync(gate)
  const target=snapshot[i]
  orx.env.ORX_BENCH_MODE=key
  orx.env.ORX_BENCH_PAIRS='0'
  orx.env.ORX_BENCH_GATE=gate
  orx.env.ORX_BENCH_SESSION=target.chatId
  await orx.restart('SIGTERM',{binary:binary(key)})
  const {result:{pages,committed},lines}=await probe({gate,...target,limit:10,url:orx.url})
  const trace=name=>lines.filter(l=>l.startsWith(name+' '+target.chatId+' ')).map(l=>l.split(' ').slice(2))
  const reads=trace('READ_TX').map(r=>r.map(Number)),updates=trace('WRITE_TX').map(r=>r.map(Number))
  const hit=trace('VISIT').map(r=>Number(r[0]))
  assert.deepEqual(trace('LEAVES'),[[target.leaf,committed]])
  assert.notEqual(target.leaf,committed)
  assert.equal(pages.length,4)
  assert.equal(reads.length,4)
  assert.equal(updates.length,17)
  assert.deepEqual(hit,[0,1,0,0])
  assert(trace('VISIT').every(row=>row[5]===key))
  assert(reads[0][2]<updates[0][1]&&updates[0][2]<reads[0][3])
  assert(updates[7][2]<reads[1][0]&&reads[1][1]<updates[8][1]&&updates[16][2]<reads[2][0])
  console.log(smoke?'CHECK_SNAPSHOT':'SNAPSHOT',JSON.stringify({key,reads,updates,hit,leaves:[target.leaf,committed],hashes:pages.map(p=>p.hash)}))
  report({step:i+1})
 }
 assert.equal(Object.keys(metrics).length,resume?24:64)
 assert.deepEqual(agent.finish(),[])
 console.log(smoke?'CHECK_VERIFIED':'ANCHOR_VERIFIED')
}finally{
 try{await orx?.close()}finally{await outside.close();await agent.close()}
}
