import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const report = data => console.log('::orx:: ' + JSON.stringify(data))
const check = process.argv.includes('--check')
const rounds = 6
const samples = {
  plain: 'Streamed results with short sentences and ordinary punctuation. ',
  cjk: '在多轮会话中，研究者可以比较实验结果、检查日志，并继续讨论。',
  markdown: '## Findings\n\n- **Output** with [links](doc.md)\n\n~~~ts\nlet rate = 2\n~~~\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\nNext paragraph.\n',
  math: 'We estimate $x_i$ using \\(z\\) with a reference \uE200cite\uE202https://example.org\uE201.\n\n',
  currency: 'The rate is $25/month, alternatives cost $20–$50. Compare `$8` with $x^2$.\n',
}
const cases = Object.entries(samples)
report({phase:'verify', step:0, of:cases.length, unit:'cases'})
const source = readFileSync('ui/src/markdownNormalization.ts','utf8')
const base = source.split('\n').filter(line => ![
  '  if (!text.includes("$")) return text;',
  '  if (!standaloneTriples.size && !escaped.size) return text;',
  '  if (!source.includes("$") && !source.includes("\\\\") && !source.includes("\\uE200")) return source;',
].includes(line)).join('\n')
assert.equal(createHash('sha256').update(base).digest('hex'), 'c80181580751167764f9e38de776644a6f75c9b09566c90334a981eda4d2ec3e')
async function load(text) {
  const encoded = Buffer.from(stripTypeScriptTypes(text)).toString('base64')
  return (await import('data:text/javascript;base64,' + encoded)).normalizeMarkdownForRendering
}
const before = await load(base)
const after = await load(source)
const inputs = new Map()
let verified = 0
for (const [name, pattern] of cases) {
  const length = check ? 1024 : 65536
  const text = pattern.repeat(Math.ceil(length / pattern.length)).slice(0,length)
  const chunks = []
  for (let end = 1024; end <= length; end += 1024) chunks.push([text.slice(0,end), {predictMath:true}])
  chunks.push([text, {predictMath:false}])
  for (const [chunk, options] of chunks) {
    assert.equal(before(chunk, options) === after(chunk, options),true,name + ' prefix ' + chunk.length)
    verified++
  }
  inputs.set(name,chunks)
  report({step:inputs.size, m:{verified}})
}
if (!check) {
  function time(fn,chunks) {
    let sum = 0
    const start = performance.now()
    for (const [chunk,options] of chunks) {
      const output = fn(chunk,options)
      sum += output.length + output.charCodeAt(output.length - 1)
    }
    return {ms:performance.now() - start, sum}
  }
  const total = rounds * cases.length
  let step = 0
  report({phase:'measure', step, of:total, unit:'pairs'})
  for (let round = 0; round < rounds; round++) {
    for (const [index,[name]] of cases.entries()) {
      const reversed = (round + index) % 2
      const pair = reversed ? [after,before] : [before,after]
      const times = pair.map(fn => time(fn,inputs.get(name)))
      const [baseline,candidate] = reversed ? times.reverse() : times
      assert.equal(baseline.sum,candidate.sum)
      assert(candidate.ms > 0)
      report({row:'paired', m:{name,round,first:reversed?'candidate':'baseline',oldMs:baseline.ms,newMs:candidate.ms,ratio:baseline.ms/candidate.ms}})
      report({step:++step, m:{pairs:step}})
    }
  }
}
