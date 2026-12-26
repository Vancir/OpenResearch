import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const fixture = (count, n) => {
  const messages = Array.from({length:n}, (_,i) => ({
    id:'m'+i, createdAt:i, role:i%2?'assistant':'user', parts:[{type:'text',id:'p'+i,text:'iteration '+i}]
  }))
  for(let i=0;i<count;i++){
    const thread='thread-'+i
    const event=(tool,status)=>({id:tool+i,type:'tool',tool:'subagent',state:{status,input:{description:'Worker '+i,tool,agentThreadIds:[thread]}},children:[{id:thread+':result',type:'text',text:'result '+i}]})
    const at=2*Math.floor(i*n/(2*count))+1
    messages[at].parts.push(event('spawnAgent','completed'))
    messages[Math.min(at+2,n-1)].parts.push(event('wait',i%4===0?'running':i%4===1?'error':'completed'))
  }
  return messages
}
const extract=(name,start,end,base='ui/src/')=>{
  const source=readFileSync(base+name,'utf8')
  const a=source.indexOf(start), b=source.indexOf(end,a+1)
  assert(a>=0 && b>a)
  return source.slice(a,b).replaceAll('export function','function')
}
function selector(base='ui/src/') {
  const code=extract('chatRendering.ts','export function isParentUpdate','export function hasPendingInput',base)
    +extract('components/chat/ToolRows.tsx','function isSpawnTool','function isSubagentPart')
    +extract('components/SubagentMenu.tsx','function nativeSubagents','const selectNativeSubagents',base)
  return new Function('spawnRowTitle',stripTypeScriptTypes(code)+'\nreturn nativeSubagents')(part=>part.state.input.description)
}
export {fixture,selector}
if(import.meta.main) {
 const compute=selector()
 const samples=[[0,128],[4,128],[32,1408],[128,4096],[256,8192],[512,16384]]
 const quantile=(xs,f)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*f)-1]
 for(const [agents,n] of samples) {
   const ms=[], repetitions=agents<=4?100:agents<=32?5:1
   const messages=fixture(agents,n)
   let hash
   for(let k=-3;k<21;k++){
     let result
     const start=performance.now()
     for(let j=0;j<repetitions;j++)result=compute(messages.slice())
     const elapsed=(performance.now()-start)/repetitions
     if(k>=0)ms.push(elapsed)
     assert.equal(result.length,agents)
     result.forEach((a,i)=>assert.equal(a.state,i%4===0?'running':i%4===1?'error':'completed'))
     const digest=createHash('sha256').update(JSON.stringify(result)).digest('hex')
     assert.equal(digest,hash??digest)
     hash=digest
   }
   const median=quantile(ms,.5),p95=quantile(ms,.95)
   console.log('SUMMARY '+JSON.stringify({agents,n,median,p95,ms,hash}))
   console.log('::orx:: '+JSON.stringify({step:samples.findIndex(s=>s[0]===agents)+1,of:samples.length,m:{['menu_'+agents+'_ms']:median,['p95_'+agents+'_ms']:p95}}))
 }
}
