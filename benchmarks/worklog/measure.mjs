import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {loadavg} from 'node:os'
import {counts,fixture,schedule} from './cases.mjs'
import {observeExpansion,inspectCards} from './open.mjs'

const cache=resolve(process.env.WORKLOG_CACHE)
process.env.ORX_E2E_BINARY=join(cache,'server/orx')
process.env.TEST_PARALLEL_INDEX='34'
const {chromium,expect}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startOrx}=await import('../../e2e/src/orx.ts')
const {startOutside}=await import('../../e2e/src/outside.ts')
const {startAgentScripts}=await import('../../e2e/src/agent.ts')
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const setup=step=>report({phase:'setup',step,of:6,unit:'checks'})
const sha=data=>createHash('sha256').update(data).digest('hex')
const pins=readFileSync(join(cache,'assets.sha256'),'utf8').split('\n')
const samples=schedule()
const trials=process.env.P4_SMOKE==='1' ? samples.filter(r=>r.block===0 && r.count===2) : samples
const progress=step=>report({phase:'measure',step,of:trials.length,unit:'opens'})
const sessions=new Map()
const agent=await startAgentScripts()
let outside,server,browser
async function seed(count){
  const {reports,prompt,answer}=fixture(count)
  const project=await server.createProject('reports-'+count)
  const {session}=await server.api('/api/chat/sessions',{projectId:project.id})
  const url='/api/chat/sessions/'+session.id
  agent.script(prompt,[...reports,{say:answer}])
  console.log('SEED',count,sha(JSON.stringify(reports)))
  await server.api(url+'/message',{text:prompt})
  let history
  await expect.poll(async()=>{
    history=await server.api(url+'/history')
    const last=history.messages.at(-1)
    return last?.role==='assistant' && last.completedAt!=null && last.parts.at(-1)?.text===answer
  },{timeout:120000,intervals:[200,500,1000]}).toBe(true)
  const edits=history.messages.flatMap(m=>m.parts).filter(p=>p.type==='tool')
  assert.equal(edits.length,reports.length)
  for(const [i,edit] of edits.entries()){
    assert.equal(edit.state.status,'completed')
    assert.equal(edit.state.input.file_path,reports[i].writeReport)
    assert.equal(edit.state.input.content,reports[i].content)
  }
  const ids=edits.map(e=>e.id)
  assert.equal(new Set(ids).size,edits.length)
  sessions.set(count,{route:'/projects/'+project.id+'/tasks/'+session.id,answer,ids,url,hash:sha(JSON.stringify(edits))})
}
async function sample({label,count,block}){
  const {route,answer,ids,hash}=sessions.get(count)
  const errors=[]
  const modules=new Set()
  const page=await browser.newPage({viewport:{width:1280,height:850}})
  try {
    page.on('pageerror',e=>errors.push(String(e)))
    await page.route(server.url+'/**',async request=>{
      const path=new URL(request.request().url()).pathname
      const file=path===route?'index.html':path.slice(1)
      if(!/^(assets\/[\w.-]+|index\.html|update-overlay\.js|favicon\.svg)$/.test(file))return request.continue()
      const asset=label+'/'+file
      if(file.startsWith('assets/AppRoot-'))modules.add(asset)
      await request.fulfill({path:join(cache,asset)})
    })
    await page.goto(server.url+route)
    await page.getByText(answer,{exact:true}).waitFor()
    const toggle=page.locator('[data-work-toggle]')
    await expect(toggle).toHaveAttribute('aria-expanded','false')
    await expect(page.locator('.report-card')).toHaveCount(0)
    await page.evaluate(async()=>{await document.fonts.ready})
    await toggle.scrollIntoViewIfNeeded()
    assert.equal(modules.size,1)
    const [module]=modules
    const bundle=sha(readFileSync(join(cache,module)))
    assert(pins.includes(bundle+'  '+module))
    console.log('OPEN',block,count,label,hash,bundle)
    const cdp=await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]))
    await toggle.evaluate(observeExpansion,count)
    const before=await metrics()
    const load=loadavg()[0]
    await toggle.click()
    await page.waitForFunction(()=>window.worklog?.stable!=null || window.worklog?.timeout,null,{timeout:10000})
    const after=await metrics()
    const marks=await page.evaluate(()=>window.worklog)
    assert(!marks.timeout && marks.attached>=marks.clickDispatch && marks.firstHit>=marks.attached && marks.stable>=marks.firstHit,JSON.stringify(marks))
    const cards=await page.evaluate(inspectCards)
    assert.equal(cards.length,count)
    for(const [i,card] of cards.entries()){
      assert.equal(card.title,'\u2068'+(i===0?'Revised 0':'Report '+i)+'\u2069')
      assert.deepEqual(card.anchors,i===0?[ids[0],ids[count]]:[ids[i]])
      assert(card.meta.includes('r'+i+'.md') && card.meta.includes(i===0?'3 lines':'2 lines'))
    }
    assert.deepEqual(errors,[])
    return {block,count,label,...marks,scriptMs:1000*(after.ScriptDuration-before.ScriptDuration),layoutMs:1000*(after.LayoutDuration-before.LayoutDuration),load,correct:1}
  } finally {
    await page.close()
  }
}
try {
  outside=await startOutside()
  browser=await chromium.launch()
  console.log('BROWSER',browser.version())
  setup(2)
  server=await startOrx({agent,outside,claude:true})
  await server.onboard('',{harness:'claude-code'})
  setup(3)
  for(const [i,count] of counts.entries()){
    if(trials.some(t=>t.count===count))await seed(count)
    setup(4+i)
  }
  assert.deepEqual(agent.finish(),[])
  progress(0)
  for(const [i,trial] of trials.entries()){
    report({row:'opening',m:await sample(trial)})
    report({step:i+1,m:{verified:i+1}})
    progress(i+1)
  }
  for(const {url,hash} of sessions.values()){
    const history=await server.api(url+'/history')
    assert.equal(sha(JSON.stringify(history.messages.flatMap(m=>m.parts).filter(p=>p.type==='tool'))),hash)
  }
  console.log('Stored edits unchanged')
} finally {
  try { await browser?.close() }
  finally {
    try { await server?.close() }
    finally { await Promise.all([outside?.close(),agent.close()]) }
  }
}
