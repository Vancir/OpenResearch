import assert from 'node:assert/strict'

export const origin=process.hrtime.bigint()
export const clock=()=>Number(process.hrtime.bigint()-origin)

function stamps(log,prefix){
 return log.filter(s=>s.startsWith(prefix)).map(s=>JSON.parse(s.slice(prefix.length)))
}
export function timeline(server,agent,{id,text,native,sent,confirmed,previous}){
 const ticks=agent.flatMap(line=>{
  const m=line.match(/^(\d+) ([←→]) (\d+) (\d+) (\{.*\})$/)
  if(!m)return []
  return [{pid:Number(m[1]),incoming:m[2]==='←',loaded:Number(BigInt(m[3])-origin),
   ns:Number(BigInt(m[4])-origin),packet:JSON.parse(m[5])}]
 })
 const arrivals=ticks.filter(r=>r.incoming&&r.packet.method==='session/prompt'&&r.packet.params.sessionId===native&&
  r.packet.params.prompt.some(block=>block.text?.includes(text)))
 assert.equal(arrivals.length,1)
 const [{pid,loaded,ns:received}]=arrivals
 const messages=ticks.filter(r=>r.pid===pid&&r.loaded===loaded)
 const init=messages.find(r=>r.packet.method==='initialize')
 const load=messages.find(r=>r.packet.method==='session/load'&&r.packet.params.sessionId===native)
 const response=r=>messages.find(x=>!x.incoming&&x.packet.id===r.packet.id)
 const starts=stamps(server,'SPAWN '+id+' ').filter(row=>row[2]===pid)
 const entries=stamps(server,'SUBMIT '+id+' ')
 const slots=stamps(server,'SLOT '+id+' ')
 assert.equal(entries.length,1)
 assert.equal(slots.length,1)
 const [submit]=entries,[,,released]=slots[0]
 const reused=!!previous&&previous.pid===pid&&previous.loaded===loaded
 assert(sent<=submit&&submit<=released&&released<=received&&received<=confirmed,
  JSON.stringify({sent,submit,released,received,confirmed}))
 const stage={pid,loaded,sent,submit,released,received,confirmed,reused,
  ingress:(submit-sent)/1e6,throughLaunch:(released-submit)/1e6,
  postLaunch:(received-released)/1e6,prompt:(received-sent)/1e6,control:(confirmed-received)/1e6}
 if(starts.length){
  assert.equal(starts.length,1)
  const [[spawn,attached]]=starts
  assert(!reused&&init&&response(init)&&load)
  assert(spawn<=attached&&spawn<=loaded&&loaded<=init.ns&&attached<=init.ns&&response(init).ns<=received)
  Object.assign(stage,{spawn,attached,init:init.ns,initReply:response(init).ns,
   keeper:(attached-spawn)/1e6,loadAgent:(loaded-spawn)/1e6,toInit:(init.ns-loaded)/1e6})
 }else assert(reused,'Missing process launch and no verified process reuse')
 if(load){
  assert(response(load)&&load.ns<=response(load).ns&&response(load).ns<=received)
  Object.assign(stage,{load:load.ns,loadReply:response(load).ns,afterLoad:(received-response(load).ns)/1e6})
 }
 return stage
}
