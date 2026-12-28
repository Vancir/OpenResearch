import assert from 'node:assert/strict'

const inputs = [
  ['short',24,2048], ['paragraph',320,1024], ['early',320,1024],
  ['middle',320,1024], ['burst',320,1024], ['chinese',80,4096], ['mixed',80,4096],
]

export function schedule(smoke) {
  const samples = []
  for (let block=0; block<(smoke ? 1 : 4); block++) {
    for (let i=0; i<inputs.length; i++) {
      const [shape,n,size] = inputs[(i+block)%inputs.length]
      const labels = (block + (i+block)%inputs.length)%2 ? ['inline','append'] : ['append','inline']
      for (const label of labels) {
        samples.push({block,shape,label,n:smoke ? 5 : n,size})
      }
    }
  }
  return samples
}

export function fixture(shape,n,size) {
  const mixed = shape==='mixed'
  const chinese = shape==='chinese'
  const codeAt = shape==='middle' ? Math.floor(n/2) : chinese ? 1 : (shape==='early' || shape==='burst') ? 0 : -1
  const text = chinese ? '在相同的条件下，我们比较了两组实验的结果，并记录每次变化。' : 'abcdefg '
  const chunks = [], visible = []
  for (let i=0; i<n; i++) {
    const prefix = String(i).padStart(5,'0')+' '
    const sep = mixed && i ? '\n\n' : ''
    const format = mixed ? '**result** `model` ' : i===codeAt ? '`model` ' : ''
    const budget = size - (sep+prefix+format).length - 2
    const width = Buffer.byteLength(text)
    const body = text.repeat(Math.floor(budget/width))+'a'.repeat(budget%width)+'yz'
    chunks.push(sep+prefix+format+body)
    visible.push(prefix+(mixed?'result model ':i===codeAt?'model ':'')+body)
    assert.equal(Buffer.byteLength(chunks.at(-1)),size)
  }
  const paragraphs = mixed ? visible : [visible.join('')]
  return {chunks,expected:{paragraphs,mixed,inline:codeAt>=0},target:{count:paragraphs.length,length:paragraphs.at(-1).length,prefix:'00000 '}}
}

export function checkReply({paragraphs,mixed,inline}) {
  const first = [...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith('00000 '))
  const nodes = first?.closest('.md')?.children
  return nodes?.length===paragraphs.length && paragraphs.every((text,i)=>{
    const p = nodes[i]
    if (p.tagName!=='P' || getComputedStyle(p).direction!=='ltr' || p.textContent!==text) return false
    if (mixed || inline) {
      if (p.querySelector('code')?.textContent!=='model') return false
      return mixed ? p.children.length===2 && p.querySelector('strong')?.textContent==='result' : p.children.length===1
    }
    return p.children.length===0
  })
}
