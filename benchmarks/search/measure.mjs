import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join, resolve} from 'node:path'
import {availableParallelism, loadavg} from 'node:os'

process.env.TEST_PARALLEL_INDEX = '31'
const bin = label => join(process.env.SEARCH_RELEASES, label, 'orx')
process.env.ORX_E2E_BINARY = bin('immediate')
const {startAgentScripts} = await import(resolve('e2e/src/agent.ts'))
const {startOutside} = await import(resolve('e2e/src/outside.ts'))
const {startOrx} = await import(resolve('e2e/src/orx.ts'))
const report = data => console.log('::orx:: ' + JSON.stringify(data))
const progress = (phase, step, of) => report({phase, step, of})
const labels = ['immediate', 'candidate']
const smoke = process.argv.includes('--check')
const sizes = smoke ? [12, 16] : [32, 2048]
const rounds = smoke ? 1 : 8
const repeats = smoke ? 1 : 3
const goal = sizes.reduce((a,n) => a+n+1, 0)
const agent = await startAgentScripts()
const outside = await startOutside()
const reference = new Map()
const deadline = setTimeout(() => { throw Error('Deep history timeout') }, 900000)
let orx, seeded = 0
async function seed(projectId, size) {
  const {session} = await orx.api('/api/chat/sessions', {projectId})
  const url = '/api/chat/sessions/' + session.id
  const docs = []
  async function append(word, parent) {
    const command = 'printf ' + word
    const {message} = await orx.api(url + '/shell', {command})
    assert.equal(message.parentId ?? null, parent)
    assert.equal(message.parts[0].state.output, word)
    docs.push({messageId:message.id, partId:message.parts[0].id, snippet:command+'\n'+word, sessionId:session.id})
    seeded++
    if (seeded % 32 === 0 || seeded === goal) progress('seed',seeded,goal)
  }
  for (let i=0; i<size-1; i++) {
    const token = i===0 ? 'ancient' : i===size-2 ? 'sibling' : i>=size-10 ? 'recent' : 'filler'
    await append(token + String(size-i).padStart(5,'0'),docs.at(-1)?.messageId ?? null)
  }
  const text = 'Create alternative ' + size
  const snippet = 'current00001'
  agent.script(text,[{say:snippet}])
  await orx.api(url+'/fork',{messageId:docs.at(-1).messageId,text})
  const start = performance.now()
  while ((await orx.api(url)).session.busy) {
    assert(performance.now()-start<60000,'fork timeout')
    await delay(100)
  }
  const {messages,activeLeafId} = await orx.api(url+'/messages')
  const tip = messages.at(-1)
  assert.equal(messages.length,size+1)
  assert.equal(messages.at(-2).parentId,docs.at(-2).messageId)
  assert.equal(tip.parentId,messages.at(-2).id)
  assert.equal(tip.id,activeLeafId)
  assert.equal(tip.parts[0].text,snippet)
  docs.push({messageId:tip.id,partId:tip.parts[0].id,snippet,sessionId:session.id})
  seeded+=2
  progress('seed',seeded,goal)
  const recent = docs.slice(-10,-2).reverse()
  assert.equal(recent.length,8)
  const cursorProbe = {shape:'page1',q:'recent',limit:4,expected:recent.slice(0,4)}
  return [
    {shape:'tip',q:'current',expected:[docs.at(-1)]},
    {shape:'old',q:'ancient',expected:[docs[0]]},
    {shape:'inactive',q:'sibling',expected:[docs.at(-2)]},
    {shape:'miss',q:'absent',expected:[]},
    cursorProbe,
    {shape:'page2',q:'recent',limit:4,expected:recent.slice(4)}
  ].map(probe => ({...probe,sessionId:session.id,size}))
}
async function request(probe) {
  const {shape,q,limit=50,expected,sessionId,size} = probe
  const params = new URLSearchParams({scope:'chat',sessionId,q,limit:String(limit)})
  if (shape==='page2') params.set('cursor', reference.get(size+'/page1').cursor)
  const start = performance.now()
  const page = await orx.api('/api/search?' + params)
  const elapsed = performance.now()-start
  assert.equal(page.requiresLongerQuery,false)
  assert.equal(Boolean(page.cursor),shape==='page1')
  assert.equal(page.hits.length,expected.length)
  for (const [i,hit] of page.hits.entries()) {
    assert.equal(hit.onActiveBranch,shape!=='inactive')
    for (const [k,v] of Object.entries(expected[i])) assert.equal(hit[k],v,k+' '+shape)
  }
  const key = size+'/'+shape
  if (!reference.has(key)) reference.set(key,page)
  else assert.deepEqual(page,reference.get(key))
  return elapsed
}
try {
  progress('seed',0,goal)
  orx = await startOrx({agent,outside,env:{ORX_TEST_SPEEDUP:'1'}})
  await orx.onboard()
  const project = await orx.createProject('path')
  const probes = []
  for (const size of sizes) probes.push(...await seed(project.id,size))
  assert.equal(seeded,goal)
  console.log('FIXTURE',seeded,createHash('sha256').update(JSON.stringify(probes)).digest('hex'))
  const total = probes.length*rounds*labels.length
  let step = 0
  progress('measure',0,total)
  for (let block=0; block<rounds; block++) {
    for (let order=0; order<2; order++) {
      const label=labels[(block+order)%2]
      const binary=bin(label)
      console.log('RESTART',block,order,label)
      await orx.restart('SIGTERM',{binary})
      assert.equal(orx.binary(),binary)
      for (const probe of probes) await request(probe)
      for (let i=0; i<probes.length; i++) {
        const probe=probes[(i+5*block)%probes.length]
        const {shape,size,expected}=probe
        const samples=[]
        for (let j=0; j<repeats; j++) samples.push(await request(probe))
        if (!smoke) {
          const ms=samples.toSorted((a,b)=>a-b)[1]
          const load=loadavg()[0]/availableParallelism()
          console.log('TIMES',JSON.stringify({block,label,shape,size,samples}))
          report({row:'search',m:{block,label,shape,size,order,ms,hits:expected.length,load}})
        }
        report({phase:'measure',step:++step,of:total,m:{verified:step}})
      }
    }
  }
  assert.equal(step,total)
  assert.deepEqual(agent.finish(),[])
} finally {
  clearTimeout(deadline)
  await orx?.close()
  await outside.close()
  await agent.close()
}
