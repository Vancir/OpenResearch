import assert from 'node:assert/strict'

const inputs = [
  ['short',24,2048], ['paragraph',320,1024], ['inline',320,1024],
]

export function schedule(smoke) {
  const samples = []
  for (let block=0; block<(smoke ? 1 : 4); block++) {
    for (let i=0; i<inputs.length; i++) {
      const [shape,n,size] = inputs[(i+block)%inputs.length]
      const labels = block%2 ? ['append','base'] : ['base','append']
      for (const label of labels) {
        samples.push({block,shape,label,n:smoke ? 5 : n,size})
      }
    }
  }
  return samples
}

export function fixture(shape,n,size) {
  const inline = shape==='inline'
  const text = 'abcdefg '
  const chunks = [], visible = []
  for (let i=0; i<n; i++) {
    const prefix = String(i).padStart(5,'0')+' '
    const format = inline && i===0 ? '`model` ' : ''
    const budget = size - prefix.length - format.length - 2
    const body = text.repeat(Math.floor(budget/text.length))+'a'.repeat(budget%text.length)+'yz'
    chunks.push(prefix+format+body)
    visible.push(prefix+(format?'model ':'')+body)
    assert.equal(Buffer.byteLength(chunks.at(-1)),size)
  }
  const content = visible.join('')
  return {chunks,expected:{content,inline},target:{count:1,length:content.length,prefix:'00000 '}}
}

export function checkReply({content,inline}) {
  const p = [...document.querySelectorAll('.chat-thread p')].findLast(p=>p.textContent.startsWith('00000 '))
  return p?.closest('.md')?.childElementCount===1 && getComputedStyle(p).direction==='ltr' &&
    p.textContent===content && (inline
      ? p.children.length===1 && p.querySelector('code')?.textContent==='model'
      : p.children.length===0)
}
