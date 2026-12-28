import {readFileSync} from 'node:fs'

function traceMethods(file){
 const methods={}
 for(const line of readFileSync(file,'utf8').split('\n')){
  const match=line.match(/^\d+ ← (.+)$/)
  if(!match)continue
  const {method}=JSON.parse(match[1])
  if(method)methods[method]=(methods[method]??0)+1
 }
 return methods
}

export async function waitForWarmAgent(orx,url,reached){
 const ready=reached.then(()=>true)
 const start=performance.now()
 while(performance.now()-start<55000){
  let timer
  try{
   if(await Promise.race([ready,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),5000)})])){
    console.log('AGENT READY',traceMethods(orx.agentLog))
    return
   }
  }finally{
   clearTimeout(timer)
  }
  const [{session},{messages}]=await Promise.all([orx.api(url),orx.api(url+'/history')])
  const audit=messages.map(m=>({role:m.role,done:m.completedAt!=null,types:m.parts.map(p=>p.type)}))
  console.log('AGENT PENDING',JSON.stringify({
   elapsed:Math.round(performance.now()-start),busy:session.busy,paused:session.paused,
   messages:audit,methods:traceMethods(orx.agentLog),
  }))
  if(!session.busy && messages.some(m=>m.role==='assistant' && m.completedAt!=null)){
   throw Error('Agent completed without reaching the warm-up hold')
  }
 }
 throw Error('Warm agent failed to reach its hold in 55 seconds')
}
