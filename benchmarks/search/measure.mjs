import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join, resolve} from 'node:path'
import {availableParallelism, loadavg} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'

process.env.TEST_PARALLEL_INDEX = '31'
const bin = label => join(process.env.SEARCH_RELEASES, label, 'orx')
process.env.ORX_E2E_BINARY = bin('immediate')
const {startAgentScripts} = await import(resolve('e2e/src/agent.ts'))
const {startOutside} = await import(resolve('e2e/src/outside.ts'))
const {startOrx} = await import(resolve('e2e/src/orx.ts'))
const report = data => console.log('::orx:: ' + JSON.stringify(data))
const progress = (phase, step, of) => report({phase, step, of})
const labels = ['immediate', 'candidate']
const profiles = [
  ['short', 'sample ', 120, 'NeedleSmall'],
  ['long', 'sample ', 18720, 'NeedleLong'],
  ['unicode', '样本İ🧪', 10922, 'NeedleWide']
]
const probes = [
  ['small', 'needlesmall', 'short'],
  ['long', 'needlelong', 'long'],
  ['many', 'sample needlelong', 'long'],
  ['unicode', 'needlewide', 'unicode'],
  ['scan', '🧪', 'unicode'],
  ['absent', 'missingword', 'none']
]
const docs = []
for (let i = 0; i < 8; i++) {
  for (const [shape, word, count, term] of profiles) {
    const text = word.repeat(count) + term + ' result ' + i + ' end'
    const snippet = '…' + [...word.repeat(60)].slice(-60).join('') + term + ' result ' + i + ' end'
    docs.push({text, snippet, shape})
  }
}
console.log('CORPUS', docs.length, createHash('sha256').update(JSON.stringify(docs)).digest('hex'))
const agent = await startAgentScripts()
const outside = await startOutside()
const servers = []
const env = {}
const deadline = setTimeout(() => { throw Error('Search experiment exceeded 10 minutes') }, 600000)
async function seed(label, service) {
  await service.onboard()
  const project = await service.createProject('search')
  const {session} = await service.api('/api/chat/sessions', {projectId:project.id})
  const url = '/api/chat/sessions/' + session.id
  const saved = []
  for (const [index, doc] of docs.entries()) {
    const text = 'Record ' + index
    agent.script(text, [{say:doc.text}])
    await service.api(url + '/message', {text})
    const start = performance.now()
    while (true) {
      await delay(75)
      const {messages} = await service.api(url + '/history')
      const last = messages.at(-1)
      if (messages.at(-2)?.parts.some(part => part.text === text) && last.role === 'assistant' && last.completedAt != null) {
        assert.equal(last.parts.length, 1)
        assert(last.parts[0].text === doc.text, 'history mismatch')
        saved.unshift({...doc, id:last.id, part:last.parts[0].id})
        break
      }
      assert(performance.now() - start < 30000, 'reply timeout ' + index)
    }
    progress('seed', labels.indexOf(label) * docs.length + index + 1, labels.length * docs.length)
  }
  return {service, sessionId:session.id, saved}
}
async function query(label, [shape,q,target], limit = 50, cursor) {
  const {service, sessionId, saved} = env[label]
  const params = new URLSearchParams({scope:'chat',sessionId,q,limit:String(limit)})
  if (cursor) params.set('cursor',cursor)
  const expected = saved.filter(doc => doc.shape === target)
  const start = performance.now()
  const result = await service.api('/api/search?' + params)
  const ms = performance.now() - start
  assert.equal(result.requiresLongerQuery, false)
  const offset = cursor ? 3 : 0
  const page = expected.slice(offset,offset + limit)
  assert.equal(result.hits.length, page.length)
  assert.equal(!!result.cursor, offset + limit < expected.length)
  for (const [i,hit] of result.hits.entries()) {
    const doc = page[i]
    assert.equal(hit.sessionId, sessionId)
    assert.equal(hit.messageId, doc.id)
    assert.equal(hit.role, 'assistant')
    assert.equal(hit.partId, doc.part)
    assert.equal(hit.onActiveBranch, true)
    assert.equal(hit.snippet, shape === 'scan' ? [...doc.text.slice(0,500)].slice(0,240).join('') + '…' : doc.snippet)
  }
  return {ms, hits:page.length, cursor:result.cursor}
}
try {
  progress('seed',0,labels.length * docs.length)
  for (const label of labels) {
    console.log('START', label)
    const server = await startOrx({agent, outside, binary:bin(label), env:{ORX_TEST_SPEEDUP:'1'}})
    servers.push(server)
    env[label] = await seed(label,server)
  }
  assert.deepEqual(agent.finish(),[])
  for (const label of labels) {
    for (const probe of probes) await query(label,probe)
    const {cursor} = await query(label, probes[1], 3)
    await query(label, probes[1], 5, cursor)
  }
  const total = probes.length * 8 * labels.length
  let step = 0
  progress('measure',step,total)
  for (let block = 0; block < 8; block++) {
    for (let i = 0; i < probes.length; i++) {
      const index = (block + i) % probes.length
      const probe = probes[index]
      for (let order = 0; order < 2; order++) {
        const label = labels[(index + block + order) % 2]
        const load = loadavg()[0] / availableParallelism()
        const {ms,hits} = await query(label,probe)
        report({row:'search',m:{block,shape:probe[0],label,order,ms,hits,load}})
        report({phase:'measure',step:++step,of:total,m:{verified:step}})
      }
    }
  }
  assert.equal(step,total)
} finally {
  clearTimeout(deadline)
  await Promise.all(servers.map(service => service.close()))
  await outside.close()
  await agent.close()
}
