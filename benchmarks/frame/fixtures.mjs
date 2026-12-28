import assert from 'node:assert/strict'

const inputs = [
  ['short',24,2048], ['paragraph',320,1024], ['chinese',80,4096],
  ['paragraphs',80,4096], ['mixed',80,4096], ['boundary',65,16384],
]

export function schedule(smoke) {
  const cases = smoke ? inputs : inputs.filter(([shape]) => (shape==='boundary') === (process.env.P4_BOUNDARY==='1'))
  const samples = []
  for (let block=0; block<(smoke ? 1 : 6); block++) {
    for (let i=0; i<cases.length; i++) {
      const [shape,n,size] = cases[(i+block)%cases.length]
      const labels = block%2 ? ['prose','normalized'] : ['normalized','prose']
      for (const label of labels) {
        samples.push({block,shape,label,n:smoke && shape!=='boundary' ? 5 : n,size})
      }
    }
  }
  return samples
}

export function fixture(shape,n,size) {
  const mixed = shape==='mixed'
  const split = mixed || shape==='paragraphs'
  const text = shape==='chinese' ? '在相同的条件下，我们比较了两组实验的结果，并记录每次变化。' : 'abcdefg '
  const chunks = [], visible = []
  for (let i=0; i<n; i++) {
    const prefix = String(i).padStart(5,'0')+' '
    const sep = split && i ? '\n\n' : ''
    const format = mixed ? '**result** `model` ' : ''
    const budget = size - (sep+prefix+format).length - 2
    const width = Buffer.byteLength(text)
    const body = text.repeat(Math.floor(budget/width))+'a'.repeat(budget%width)+'yz'
    chunks.push(sep+prefix+format+body)
    visible.push(prefix+(mixed?'result model ':'')+body)
    assert.equal(Buffer.byteLength(chunks.at(-1)),size)
  }
  const paragraphs = split ? visible : [visible.join('')]
  return {chunks,expected:{paragraphs,mixed},target:{count:paragraphs.length,length:paragraphs.at(-1).length,prefix:'00000 '}}
}

export function checkReply({paragraphs,mixed}) {
  const first = [...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith('00000 '))
  const nodes = first?.closest('.md')?.children
  return nodes?.length===paragraphs.length && paragraphs.every((text,i)=>{
    const p = nodes[i]
    return p.tagName==='P' && p.textContent===text && (mixed
      ? p.children.length===2 && p.querySelector('strong')?.textContent==='result' && p.querySelector('code')?.textContent==='model'
      : p.children.length===0)
  })
}
