import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {statSync} from 'node:fs'

const choice=approve=>approve?'opaque-allow':'opaque-reject'
function cards(messages){
 const walk=parts=>parts.flatMap(p=>[...(p.prompt?[p]:[]),...walk(p.children??[])])
 return messages.flatMap(m=>walk(m.parts))
}

export function checkCards(messages,expected){
 const found=cards(messages)
 assert.equal(found.length,expected.length)
 for(const [i,{id,prompt}] of found.entries()){
  const {promptId,approve,title}=expected[i]
  assert.equal(id,promptId)
  assert.equal(prompt.header,title)
  assert.equal(prompt.resolved,true)
  assert.equal(prompt.approved,approve)
  assert.deepEqual(prompt.answers,[choice(approve)])
 }
}

export async function answer(orx,path,title,approve){
 for(let n=0;n<500;n++){
  const pending=cards((await orx.api(path+'/history')).messages).filter(p=>!p.prompt.resolved)
  if(!pending.length){
   await delay(20)
   continue
  }
  assert.equal(pending.length,1)
  const [{id:promptId,prompt}]=pending
  assert.equal(prompt.header,title)
  assert.equal(prompt.kind,'permission')
  const send=value=>orx.api(path+'/respond',{promptId,approve:value,answers:[choice(value)]})
  const start=performance.now()
  if(approve===undefined){
   const results=await Promise.allSettled([send(true),send(false)])
   const errors=results.filter(r=>r.status==='rejected')
   assert.equal(errors.length,1,JSON.stringify(results))
   assert.match(errors[0].reason.message,/400 .*permission request is no longer pending/)
   approve=results[0].status==='fulfilled'
  }else await send(approve)
  return {promptId,title,approve,ms:performance.now()-start}
 }
 throw Error('missing permission '+title)
}

export async function seedDialogue({orx,path,agent,count,width,index,report,idle,permissions}){
 const expected=[]
 for(let i=0;i<count/2;i++){
  const text='Prepare sample '+i+'.',title='Check fixture '+i
  const ask=permissions&&i%2===0
  const say='Sample '+i+' '+(i%4===1?'prompt ':'')+'x'.repeat(width)
  agent.script(text,[...(ask?[{permission:title}]:[]),{say}])
  await orx.api(path+'/message',{text})
  if(ask)expected.push(await answer(orx,path,title,i%4===0))
  await idle(path)
  if((i+1)%4===0||i+1===count/2)report({step:index*count+2*(i+1)})
 }
 return expected
}

export async function race({orx,path,agent,idle,since,key}){
 const title='Resolve once '+key,text='Contend '+key+'.'
 const off=statSync(orx.agentLog).size
 agent.script(text,[{permission:title},{say:'Done.'}])
 await orx.api(path+'/message',{text})
 const resolved=await answer(orx,path,title)
 await idle(path)
 checkCards((await orx.api(path+'/messages')).messages,[resolved])
 const outcomes=since(orx.agentLog,off).filter(s=>s.includes(' ← ')&&s.includes('"outcome"'))
  .map(s=>JSON.parse(s.slice(s.indexOf('{'))).result?.outcome).filter(Boolean)
 assert.deepEqual(outcomes,[{outcome:'selected',optionId:choice(resolved.approve)}])
 console.log('RESOLVED_ONCE',key,choice(resolved.approve))
}

export async function interrupted({orx,path,agent,idle,since,key}){
 const title='Interrupted workspace fixture',text='Interrupt '+key+'.'
 const start=statSync(orx.log).size,id=path.split('/').at(-1)
 agent.script(text,[{permission:title}])
 await orx.api(path+'/message',{text})
 async function check(resolved){
  for(let attempt=0;attempt<500;attempt++){
   const messages=(await orx.api(path+'/messages')).messages
   const found=cards(messages)
   const top=found.find(p=>p.prompt.header===title)
   if(top&&!!top.prompt.resolved===resolved){
    assert.equal(found.length,5)
    assert.equal(top.prompt.approved??null,null)
    for(const [name,expected] of [['orphan',true],['held',true],['local',false],['answered',true]]){
     const card=found.find(p=>p.id==='fixture-'+name)
     assert(card,name)
     assert.equal(!!card.prompt.resolved,expected)
     assert.equal(card.prompt.approved??null,name==='answered'?false:null)
    }
    return top.id
   }
   await delay(20)
  }
  throw Error('missing interrupted card state '+resolved)
 }
 const card=await check(false)
 await orx.api(path+'/interrupt',{})
 await idle(path)
 assert.equal(await check(true),card)
 const lines=since(orx.log,start)
 assert.equal(lines.filter(s=>s==='NESTED_OK '+id).length,1)
 const writes=lines.filter(s=>s.startsWith('WRITEBACK '+id+' '))
 assert(writes.length>=3,JSON.stringify(writes))
 assert.equal(new Set(writes).size,1)
 console.log('STALE_VERIFIED',key,writes.length)
}
