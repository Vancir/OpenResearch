import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

export function reply(mode,j){
 const label='Measured '+mode+' reply '+String(j).padStart(2,'0')+'.'
 const body=label+' sample'.repeat(7018)+'.'
 const steps=mode==='single'?[{say:body}]:body.match(/.{1,2048}/g).map((say,i)=>({say,paceMs:i?40:0}))
 assert.equal(steps.map(s=>s.say).join(''),body)
 return {body,steps,label}
}

export function watchEvents(page,id){
 const messages=[]
 page.on('websocket',socket=>socket.on('framereceived',({payload})=>{
  if(typeof payload!=='string'||!payload.includes('chat.message'))return
  const {event,data,id:subscription}=JSON.parse(payload)
  if((event==='chat.message'||event==='chat.message.append')&&data.sessionId===id&&data.message.role==='assistant'){
   messages.push({subscription,append:event==='chat.message.append',bytes:Buffer.byteLength(payload),message:data.message})
  }
 }))
 return messages
}

export function io(pid){
 if(process.platform!=='linux')return
 const data=readFileSync('/proc/'+pid+'/io','utf8')
 return Object.fromEntries(['wchar','write_bytes'].map(k=>[k,Number(data.match(new RegExp('^'+k+': (\\d+)','m'))[1])]))
}

const content=message=>message.parts.map(p=>p.text??'').join('')
export function checkStream(events,last,expected,timing,after,before){
 assert.equal(last.role,'assistant')
 assert(content(last)===expected,'stored reply differs')
 const frames=events.filter(e=>e.message.id===last.id)
 assert(frames.length>0,'no assistant WebSocket event')
 let length=0,previous='',appends=0,full=0,subscription
 for(const {message,append,subscription:id} of frames){
  if(append){
   assert.equal(subscription,id)
   assert.equal(message.parts.length,1)
   appends++
  }else full++
  const text=(append?previous:'')+content(message)
  previous=text
  subscription=id
  assert(text.length>=length&&expected.startsWith(text),'incorrect reply in event')
  length=text.length
 }
 assert.equal(length,expected.length)
 const {changes}=timing
 assert.equal(changes.at(-1).length,expected.length)
 const gaps=changes.slice(1).map((c,i)=>c.at-changes[i].at).sort((a,b)=>a-b)
 return {appends,full,wsBytes:frames.reduce((n,f)=>n+f.bytes,0),wsMessages:frames.length,updates:changes.length,
  gap95:gaps[Math.ceil(gaps.length*.95)-1]??null,output:Buffer.byteLength(expected),
  io:after&&Object.fromEntries(Object.keys(after).map(k=>[k,after[k]-before[k]]))}
}

export function observeStream({body,label}){
 window.result=null
 window.streamTrace={started:false}
 window.addEventListener('keydown',function start(event){
  if(event.key!=='Enter'||!event.isTrusted)return
  window.removeEventListener('keydown',start,true)
  const begin=performance.now(),changes=[]
  const trace=window.streamTrace={started:true,changes,frames:0}
  let firstAt,complete=false,previousTail=false
  const frame=()=>{
   const p=Array.from(document.querySelectorAll('.chat-thread p')).findLast(p=>p.textContent.startsWith(label))
   trace.frames++
   const now=performance.now()-begin
   if(trace.visible!==undefined&&now-trace.visible>=1000){
    window.result={first:changes[0].at,firstAt,...trace,tailStable:null}
    return
   }
   if(p?.textContent===body)trace.dom??=now
   if(p&&p.checkVisibility()){
    const b=p.getBoundingClientRect(),area=p.closest('.chat-thread').getBoundingClientRect()
    if(b.width>0&&b.height>0&&b.bottom>Math.max(0,area.top)&&b.top<Math.min(innerHeight,area.bottom)){
     const text=p.textContent,at=now
     if(!body.startsWith(text)||text.length<(changes.at(-1)?.length??0))throw Error('unexpected stream content')
     firstAt??=Date.now()
     if(changes.at(-1)?.length!==text.length)changes.push({at,length:text.length})
     if(text===body){
      const range=document.createRange()
      const end=p.lastChild
      if(end?.nodeType===Node.TEXT_NODE&&end.length){
       range.setStart(end,end.length-1)
       range.setEnd(end,end.length)
      }else range.selectNodeContents(p)
      const bounds=range.getClientRects()
      const glyph=bounds.item(bounds.length-1)
      const tail=Boolean(glyph&&glyph.top>=Math.max(0,area.top)&&glyph.bottom<=Math.min(innerHeight,area.bottom))
      if(tail)trace.tailFirst??=at
      if(complete)trace.visible??=at
      if(tail&&previousTail){
       window.result={first:changes[0].at,firstAt,...trace,tailStable:at}
       return
      }
      previousTail=tail
      complete=true
      requestAnimationFrame(frame)
      return
     }
    }
   }
   previousTail=false
   complete=false
   requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
 },true)
}
