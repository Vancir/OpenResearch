import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'

const report=r=>console.log('::orx:: '+JSON.stringify(r))
const src=readFileSync('ui/src/eventSocket.ts','utf8')
function extract(begin,end){
  const from=src.indexOf(begin), to=src.indexOf(end,from)
  assert(from>=0 && to>from)
  return src.slice(from,to)
}
const code=stripTypeScriptTypes(extract('type Prefix =','const answers =')+extract('function takePrefix','function subscribe('))
const restore=new Function(code+'\nreturn {restoreMessage,prefixes}')()
const MiB=1024*1024
const sum=entries=>Array.from(entries.values()).reduce((a,b)=>a+b,0)
const policies=['single','reserve','evict','pool8','pool12']
const profiles=[
  ['solo',1,96],['edge',1,129],['two',2,52],['twoFull',2,64],
  ['three',3,55],['six',2,96],['medium',4,32],['small',9,8],
  ['stalled',2,80],['rewrite',2,53],['rejoin',2,52],['tools',2,52]
]
const check=process.argv.includes('--check')
const work=check?profiles.filter(([name])=>['two','edge','rewrite','tools'].includes(name)):profiles

function events(name,count,steps){
  const output=[]
  const add=(id,k)=>output.push({id,k,done:k===steps+1})
  if(name==='stalled'){
    for(let k=1;k<=64;k++)add(0,k)
    for(let k=1;k<=steps+1;k++)add(1,k)
    for(let k=65;k<=steps+1;k++)add(0,k)
  }else{
    for(let k=1;k<=steps+1;k++)for(let id=0;id<count;id++)add(id,k)
  }
  return output
}

function simulation([name,count,steps],policy){
  const chunkSize=65536
  const recent=new Map(), spill=new Map(), reserve=new Map()
  const caches=[recent,spill,reserve]
  const pooled=policy.startsWith('pool')
  const available=policy==='pool12'?12*MiB:8*MiB
  const head=name==='tools'?[{type:'reasoning',id:'thought',text:'检查工具🌿'.repeat(1024)}]:[]
  const headBytes=head.length?Buffer.byteLength(JSON.stringify(head)):0
  function admit(id,bytes){
    if(pooled){
      if(reserve.size<33 && sum(reserve)+bytes<=available)reserve.set(id,bytes)
      return
    }
    if(bytes<=MiB){
      recent.set(id,bytes)
      if(recent.size<=8 && sum(recent)<=MiB)return
      while(recent.size>8 || sum(recent)>MiB){
        const [key,size]=recent.entries().next().value
        recent.delete(key)
        overflow(key,size)
      }
    }else overflow(id,bytes)
  }
  function overflow(id,bytes){
    if(spill.size<24 && sum(spill)+bytes<=3*MiB){
      spill.set(id,bytes)
    }else if(policy==='single'){
      if(bytes>3*MiB){
        reserve.clear()
        reserve.set(id,bytes)
      }
    }else{
      if(policy==='evict'){
        while(reserve.size>=8 || sum(reserve)+bytes>available)reserve.delete(reserve.keys().next().value)
      }
      if(reserve.size<8 && sum(reserve)+bytes<=available)reserve.set(id,bytes)
    }
  }
  const bodies=Array(count).fill('')
  const received=Array(count).fill('')
  const repeats=Array(count).fill(0)
  const input=createHash('sha256').update(JSON.stringify([name,count,steps,head]))
  let body=0, full=0, frames=0, peak=0, unique=0
  const actual=policy==='single'
  restore.prefixes.clear()
  for(const {id,k,done} of events(name,count,steps)){
    if(name==='rejoin' && id===0 && k===51){
      for(const m of caches)m.clear()
      restore.prefixes.clear()
      received.fill('')
    }
    const old=bodies[id]
    const mark='样本🌿 '+id+' '+k+' '
    const chunk=done?'':mark+'x'.repeat(chunkSize-Buffer.byteLength(mark))
    const rewrite=name==='rewrite' && id===0 && k===51
    const text=(rewrite?'修订'+old.slice(2):old)+chunk
    bodies[id]=text
    input.update(JSON.stringify([id,k,rewrite,done])).update(chunk)
    const bytes=Math.min(k,steps)*chunkSize+headBytes
    const saved=caches.find(m=>m.has(id))
    if(saved){
      assert.equal(saved.get(id),bytes-(done?0:chunkSize))
      saved.delete(id)
    }
    const append=saved!==undefined && !rewrite && bytes<=8*MiB
    const sent=append?chunk:text
    if(!append){
      full++
      if(k>1)repeats[id]++
    }
    if(!done)unique+=chunkSize
    body+=Buffer.byteLength(sent)
    frames++
    if(actual){
      const part={id:'p'+id,type:'text',text:sent}
      const message={id:'m'+id,role:'assistant',parts:append?[part]:[...head,part],completedAt:done?100:null}
      const frame={id:1,event:append?'chat.message.append':'chat.message',data:{sessionId:String(id),message}}
      if(!append && headBytes && bytes<=8*MiB)frame.data.headBytes=headBytes
      assert(restore.restoreMessage(frame))
      assert.equal(frame.event,'chat.message')
      assert.deepEqual(message.parts.slice(0,-1),head)
      received[id]=message.parts.at(-1).text
    }else received[id]=append?received[id]+sent:sent
    assert(received[id]===text,'wrong prefix '+name+' '+policy+' '+id+' '+k)
    if(!done && bytes<=8*MiB)admit(id,bytes)
    const entries=caches.flatMap(m=>[...m.keys()])
    assert.equal(new Set(entries).size,entries.length)
    const total=caches.reduce((n,m)=>n+sum(m),0)
    assert(total<=(pooled?available:12*MiB))
    peak=Math.max(peak,total)
    if(actual){
      const state=restore.prefixes.get(1)
      for(const [i,key] of ['recent','overflow','large'].entries()){
        const retained=(state?.[key]??[]).map(p=>[Number(p.session),p.bytes])
        assert.deepEqual(retained,[...caches[i]],name+' '+key+' '+k)
      }
    }
  }
  assert(caches.every(m=>m.size===0))
  assert.equal(unique,count*steps*chunkSize)
  assert.equal(frames,count*(steps+1))
  return {name,policy,frames,body,unique,full,peak,amplification:body/unique,largestRepeats:Math.max(...repeats),digest:input.digest('hex')}
}

const of=work.length*policies.length
let step=0
report({phase:'replay',step,of})
for(const profile of work){
  let digest
  for(const policy of policies){
    const result=simulation(profile,policy)
    digest??=result.digest
    assert.equal(digest,result.digest)
    if(!check)report({row:'traces',m:result})
    report({phase:'replay',step:++step,of,m:{verified:step}})
  }
  console.log('VERIFIED',profile[0],digest)
}
