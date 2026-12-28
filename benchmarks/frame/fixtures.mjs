import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'

const inputs = [
  ['tinyPaced',4,256,10], ['plainBurst',256,64,0], ['plainPaced',256,64,10],
  ['mixedBurst',64,1024,0], ['mixedPaced',64,1024,10],
  ['longBurst',320,1024,0],
]

export function schedule(smoke) {
  const samples = []
  const rank=key=>createHash('sha256').update('162253ab/'+key).digest('hex')
  const orderBy=key=>(a,b)=>rank(key(a)).localeCompare(rank(key(b)))
  for (let block=0;block<(smoke?1:8);block++){
    for (const [shape,n,size,pace] of inputs.toSorted(orderBy(([name])=>block+'/'+name))){
      const labels=shape.startsWith('mixed') ? ['base','front','multi','batch','combo']
        : shape==='longBurst' ? ['base','combo'] : ['base','multi','combo']
      labels.sort(orderBy(label=>shape+'/'+label))
      const off=Math.floor(block/2)%labels.length
      const order=labels.slice(off).concat(labels.slice(0,off))
      if(block%2)order.reverse()
      for(const label of order)samples.push({block,shape,label,n:smoke?Math.min(n,5):n,size,pace})
    }
  }
  return samples
}

export function fixture(shape,n,size) {
  const mixed=shape.startsWith('mixed')
  const thought='Check the unit conversion before interpreting the results.'
  const plan='Check units '+('核对🌱 '.repeat(750))
  const prelude=mixed?[{think:thought},{plan}]:[]
  const chunks=[],visible=[]
  const template='Training loss decreased after the warmup period. The validation error remained stable across the three seeds. '
  for(let i=0;i<n;i++){
    const prefix=String(i).padStart(5,'0')+' '
    const code='model_'+i
    const markup=mixed?'**Result** for `'+code+'` 误差保持稳定。 ':''
    const rendered=mixed?'Result for '+code+' 误差保持稳定。 ':''
    const newline=mixed && i<n-1?'\n\n':''
    const budget=size-Buffer.byteLength(prefix+markup+newline)-2
    const segment=template.repeat(Math.ceil(budget/template.length)).slice(0,budget)+'yz'
    chunks.push(prefix+markup+segment+newline)
    visible.push(prefix+rendered+segment)
    assert.equal(Buffer.byteLength(chunks.at(-1)),size)
  }
  const paragraphs=mixed?visible:[visible.join('')]
  return {chunks,prelude,expected:{paragraphs,mixed},target:{count:paragraphs.length,length:paragraphs.at(-1).length,prefix:'00000 '}}
}

export function checkReply({paragraphs,mixed}) {
  const p=[...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith('00000 '))
  const root=p?.closest('.md')
  if(!root || root.childElementCount!==paragraphs.length)return false
  return [...root.children].every((el,i)=>el.tagName==='P' && getComputedStyle(el).direction==='ltr' &&
    el.textContent===paragraphs[i] && (mixed
      ? el.children.length===2 && el.querySelector('strong')?.textContent==='Result' && el.querySelector('code')?.textContent==='model_'+i
      : el.children.length===0))
}
