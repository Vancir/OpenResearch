import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {readdirSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {availableParallelism,loadavg} from 'node:os'

process.env.TEST_PARALLEL_INDEX='31'
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const check=process.argv.includes('--check')
const rounds=check?1:12
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const agent=await startAgentScripts()
const outside=await startOutside()
let orx,browser
const watchdog=setTimeout(()=>{throw Error('Search experiment timeout')},600000)

async function seed(projectId,filler,word) {
  const {session}=await orx.api('/api/chat/sessions',{projectId})
  const url='/api/chat/sessions/'+session.id
  const text='Identify sample '+filler
  const body='Sample marker '+word+' recorded.'
  agent.script(text,[{say:body}])
  await orx.api(url+'/message',{text})
  const start=performance.now()
  while((await orx.api(url)).session.busy) {
    assert(performance.now()-start<30000,'agent timeout')
    await delay(50)
  }
  const {messages}=await orx.api(url+'/messages')
  const part=messages.at(-1).parts.at(-1)
  assert.equal(part.text,body)
  for(let i=0;i<filler;i++){
    const {message}=await orx.api(url+'/shell',{command:'echo batch'+i})
    assert.equal(message.parts[0].state.output.trim(),'batch'+i)
    if((i+1)%16===0) report({phase:'seed',step:2+i,of:1+filler})
  }
  return {path:'/projects/'+projectId+'/tasks/'+session.id,sessionId:session.id,word,part:part.id,last:filler?'batch'+(filler-1):body}
}

function observe(input,{word,part,passive=false}) {
  const marks=window.searchMarks={queries:[]}
  const fetch=window.fetch
  window.fetch=async function(resource,...args){
    const url=new URL(resource instanceof Request?resource.url:resource,location.href)
    if(url.pathname!=='/api/search') return fetch.call(this,resource,...args)
    marks.queries.push(url.searchParams.get('q'))
    marks.request=performance.now()
    const response=await fetch.call(this,resource,...args)
    marks.response=performance.now()
    return response
  }
  input.addEventListener('input',()=>{marks.input=performance.now()},{capture:true})
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter') marks.enter=performance.now()
  },{capture:true})
  let previous
  function tick(){
    const highlight=CSS.highlights.get(passive?'chat-search-results':'chat-search')
    const range=highlight && [...highlight].find(r=>String(r)===word)
    if(range){
      const rect=range.getBoundingClientRect()
      const el=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)
      const target=range.startContainer.parentElement.closest(passive?'[role=option]':'[data-part-id]')
      if(target && (passive||target.dataset.partId===part) && target.contains(el) && rect.width>0 && rect.height>0 && input.ariaExpanded===String(passive)){
        if(previous && previous.x===rect.x && previous.y===rect.y){
          marks.visible=performance.now()
          return
        }
        previous=rect
      }else previous=undefined
    }else previous=undefined
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

async function measure(probe,label){
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const root=join(process.env.P4_VARIANTS,label)
  const bundle=readdirSync(join(root,'assets')).filter(file=>/^AppRoot-.*\.js$/.test(file))
  assert.equal(bundle.length,1)
  let loaded=false
  const responses=[]
  page.on('response',res=>{
    const url=new URL(res.url())
    if(url.pathname==='/api/search') responses.push(res)
    if(url.pathname==='/assets/'+bundle[0] && res.ok()) loaded=true
  })
  await page.route(url=>/^\/(projects\/|assets\/|update-overlay\.js$|favicon\.svg$)/.test(url.pathname),route=>{
    const path=new URL(route.request().url()).pathname
    const file=path.startsWith('/projects/')?'index.html':path.slice(1)
    if(!/^(assets\/)?[a-zA-Z0-9_.-]+$/.test(file)||file.includes('..'))return route.abort()
    return route.fulfill({path:join(root,file)})
  })
  try{
    await page.goto(orx.url+probe.path)
    await page.getByRole('feed').getByText(probe.last,{exact:true}).first().waitFor()
    assert(loaded,bundle[0])
    if(probe.shape==='old') await page.getByRole('button',{name:'Load earlier messages'}).waitFor({state:'attached'})
    await page.keyboard.press('ControlOrMeta+f')
    const field=page.getByRole('combobox',{name:'Find in chats'})
    await field.waitFor()
    await field.evaluate(observe,probe)
    await page.keyboard.insertText(probe.word)
    if(!probe.passive) await page.keyboard.press('Enter')
    await page.waitForFunction(()=>window.searchMarks.visible,null,{timeout:8000})
    await page.waitForTimeout(110)
    const m=await page.evaluate(()=>window.searchMarks)
    assert.deepEqual(errors,[])
    assert.deepEqual(m.queries,[probe.word])
    assert.equal(responses.length,1)
    const {hits}=await responses[0].json()
    assert.equal(hits.length,1)
    assert.equal(hits[0].partId,probe.part)
    assert.equal(hits[0].sessionId,probe.sessionId)
    assert(hits[0].onActiveBranch)
    assert(m.request>=m.input && m.visible>=m.response)
    if(!probe.passive) assert(m.enter>=m.input && m.visible>=m.enter)
    return {input:m.visible-m.input,dispatch:m.request-m.input,api:m.response-m.request,requests:responses.length,
      ...(!probe.passive && {enter:m.visible-m.enter,gap:m.enter-m.input})}
  }catch(error){
    console.error('DIAGNOSTIC',errors,await page.evaluate(()=>[window.searchMarks,document.body.innerText.slice(-260),[...CSS.highlights].map(([k,h])=>[k,[...h].map(r=>[String(r),r.startContainer.parentElement.closest('[data-part-id]')?.dataset.partId])])]))
    throw error
  }finally{
    await page.close()
  }
}

try{
  report({phase:'seed',step:0,of:97})
  orx=await startOrx({agent,outside,env:{ORX_TEST_SPEEDUP:'1'}})
  await orx.onboard()
  const project=await orx.createProject('submit')
  const recent=await seed(project.id,0,'cobalt')
  report({phase:'seed',step:1,of:97})
  const old=await seed(project.id,96,'青铜样本')
  const cases=[{...recent,shape:'recent'},{...old,shape:'old'},{...recent,shape:'typing',passive:true}]
  browser=await chromium.launch()
  console.log('BROWSER',browser.version())
  const of=cases.length*2*rounds
  let step=0
  report({phase:'measure',step,of})
  for(let block=0;block<rounds;block++){
    for(let i=0;i<cases.length;i++){
      const probe=cases[(block+i)%cases.length]
      for(let order=0;order<2;order++){
        const label=['integrated','submit'][(block+order+i)%2]
        const load=loadavg()[0]/availableParallelism()
        console.log('START',step,probe.shape,label)
        const data=await measure(probe,label)
        if(!check)report({row:'search',m:{block,order,shape:probe.shape,label,load,...data}})
        report({phase:'measure',step:++step,of,m:{verified:step}})
      }
    }
  }
  assert.equal(step,of)
  assert.deepEqual(agent.finish(),[])
}finally{
  clearTimeout(watchdog)
  await browser?.close()
  await orx?.close()
  await outside.close()
  await agent.close()
}
