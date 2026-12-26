import {createRequire} from 'node:module'
import {cpus, loadavg} from 'node:os'
import {setTimeout as pause} from 'node:timers/promises'
import {resolve,join,basename} from 'node:path'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root=process.env.MENU_SOURCE||process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
const {chromium,webkit}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='20'
process.env.ORX_E2E_BINARY=resolve(process.argv[4],'orx')
const {startAgentScripts}=await import(resolve(root,'e2e/src/agent.ts'))
const {startOutside}=await import(resolve(root,'e2e/src/outside.ts'))
const {startOrx}=await import(resolve(root,'e2e/src/orx.ts'))
const {send}=await import(resolve(root,'e2e/src/test.ts'))
function cpu(){
 const ticks=cpus().map(v=>v.times)
 return {idle:ticks.reduce((n,c)=>n+c.idle,0),total:ticks.reduce((n,c)=>n+Object.values(c).reduce((s,t)=>s+t,0),0)}
}
const idleSince=(initial,now=cpu())=>(now.idle-initial.idle)/Math.max(1,now.total-initial.total)
const report=signal=>console.log('::orx:: '+JSON.stringify(signal))
if(Number(process.argv[2])>0){
 report({phase:'prepare',step:0,of:1,unit:'fixtures'})
 let quiet=0
 for(let i=0;i<60&&quiet<3;i++){
  const t=cpu()
  await pause(3000)
  const idle=idleSince(t)
  quiet=idle>=0.5?quiet+1:0
  console.log('PREFLIGHT',JSON.stringify({i,idle,quiet,load:loadavg()[0]}))
 }
 if(quiet<3)throw Error('Host busy during preflight. No timings collected.')
}
const agent=await startAgentScripts(),outside=await startOutside(),engine=process.env.ENGINE||'chromium',browser=await ({chromium,webkit})[engine].launch()
const rounds=Number(process.argv[2]||5)
const n=Number(process.argv[3]||130)
const hash=b=>createHash('sha256').update(b).digest('hex')
const metrics=async session=>(await session.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value*1000
const frames=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(performance.now())))))
function capture(target) {
 window.detect=(wanted,inView)=>{
  const start=performance.now()
  window.mark=null
  const tick=()=>{
   const feed=document.querySelector('[role="feed"]')
   if(feed?.textContent.includes(wanted)){
    const walker=document.createTreeWalker(feed,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
     const text=walker.currentNode
     if(text.textContent.trim()!==wanted)continue
     const r=text.parentElement.getBoundingClientRect()
     if(!r.height || !r.width)continue
     if(inView && (r.bottom<=0 || r.top>=innerHeight || !text.parentElement.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))))continue
     const found=performance.now()
     requestAnimationFrame(()=>window.mark={start,found,end:performance.now()})
     return
    }
   }
   if(performance.now()-start<15000)requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return start
 }
 if(target)window.detect(target,true)
 const probe=()=>{
  const el=document.querySelector('.cm-content[contenteditable="true"][role="textbox"]')
  if(el?.isContentEditable && /^(Ask a follow-up|继续提问)/.test(el.getAttribute('aria-label'))){
   const r=el.getBoundingClientRect()
   if(r.height && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))){
    window.composerReady=performance.now()
    return
   }
  }
  if(performance.now()<15000)requestAnimationFrame(probe)
 }
 requestAnimationFrame(probe)
}
const mark=async page=>{
 await page.waitForFunction(()=>window.mark!==null && window.mark!==undefined,undefined,{timeout:17000})
 return page.evaluate(()=>window.mark)
}
const dirs=process.argv.slice(4)
const bins=dirs.map(dir=>join(dir,'orx'))
const builds=dirs.map(d=>hash(readFileSync(join(d,'dist/index.html'))))
assert.equal(new Set(builds).size,dirs.length)
const median=v=>{const a=[...v].sort((x,y)=>x-y);return (a[(a.length-1)>>1]+a[a.length>>1])/2}
const samples=[]
const locales=['en','zh-CN']
const labels=['Load earlier messages','加载更早的消息']
const smoke=rounds===0
let orx
try{
 orx=await startOrx({agent,outside,claude:true})
 await orx.onboard('',{harness:'claude-code'})
 const project=await orx.createProject('interactive')
 const create=async()=> (await orx.api('/api/chat/sessions',{projectId:project.id})).session.id
 const id=await create()
 const url=s=>orx.url+'/projects/'+project.id+'/tasks/'+s
 const base='/api/chat/sessions/'+id
 const seed=await browser.newPage()
 await seed.goto(url(id))
 agent.script('Start history.',[{say:'History ready.'}])
 await send(seed,'Start history.')
 await seed.getByText('History ready.',{exact:true}).waitFor()
 await seed.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
 await seed.close()
 for(let i=2;i<n;i++)await orx.api(base+'/shell',{command:i===2?'echo sample-2 > startup-check.txt':'echo sample-'+i})
 const all=await orx.api(base+'/messages')
 const tail=await orx.api(base+'/history')
 assert.equal(all.messages.length,n)
 assert.equal(tail.messages.length,64)
 assert.deepEqual(tail.messages,all.messages.slice(-64))
 const earlier=await orx.api(base+'/history?before='+encodeURIComponent(tail.messages[0].id))
 assert.deepEqual(earlier.messages,all.messages.slice(Math.max(0,n-128),n-64))
 assert(['chromium','webkit'].includes(engine))
 console.log('SOURCE',JSON.stringify({builds,engine,version:browser.version(),n,tail:hash(JSON.stringify(tail.messages))}))
 const perRound=dirs.length*locales.length
 let warmed=0
 if(rounds)report({step:1})
 for(let j=-1;j<rounds;j++){
  if(rounds&&j<=0)report({phase:j<0?'warmup':'measure',step:0,of:j<0?perRound:perRound*rounds,unit:'pairs'})
  const order=dirs.map((_,i)=>((Math.floor((j+1)/2)+i)%dirs.length))
  if((j+1)%2)order.reverse()
  if(smoke)order.reverse()
  for(const variant of order){
   console.log('BEGIN',j,variant)
   await orx.restart('SIGTERM',{binary:bins[variant]})
   assert.equal(hash(await (await fetch(url(id))).text()),builds[variant])
   assert.deepEqual((await orx.api(base+'/history')).messages,tail.messages)
   for(const lang of ((j+variant)%2 ? [1,0] : [0,1])){
    const locale=locales[lang]
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:lang?'zh-CN':'en-US'})
    try{
     const page=await context.newPage()
     const errors=[]
     page.on('pageerror',e=>{errors.push(String(e));console.log('PAGEERROR',String(e))})
     page.setDefaultTimeout(6000)
     const session=engine==='chromium'?await context.newCDPSession(page):null
     if(session)await session.send('Performance.enable')
     await page.addInitScript(capture,'sample-'+(n-1))
     const feed=page.getByRole('feed')
     const checked=new Set()
     page.on('response',response=>{
      if(response.request().resourceType()==='script' && new URL(response.url()).pathname.startsWith('/assets/')){
       if(!response.ok()||!response.headers()['cache-control']?.includes('immutable'))errors.push('script cache '+response.url())
       checked.add(response.url())
      }
     })
     const initial=cpu()
     const sample={j,variant,locale,load:loadavg()[0]}
     for(const mode of ['cold','warm']){
      const priorTask=session?await metrics(session):null
      const res=mode==='cold'?await page.goto(url(id),{waitUntil:'commit'}):await page.reload({waitUntil:'commit'})
      assert.equal(res.status(),200)
      const {end:open,found}=await mark(page)
      const rawTask=session?await metrics(session):null
      await page.waitForFunction(()=>window.composerReady>0)
      const editable=await page.evaluate(()=>window.composerReady)
      await feed.getByText('sample-'+(n-1),{exact:true}).waitFor()
      await page.getByRole('button',{name:labels[lang],exact:true}).waitFor({state:'attached'})
      assert.equal(await page.locator('html').getAttribute('lang'),locale)
      await frames(page)
      const nav=await page.evaluate(()=>{
       const rs=performance.getEntriesByType('resource')
       const scripts=rs.filter(r=>new URL(r.name).pathname.endsWith('.js'))
       const history=rs.filter(r=>/\/(history|messages)(\?|$)/.test(r.name))
       const full=history.filter(r=>/\/messages(\?|$)/.test(r.name)).length
       return {assets:scripts.length,body:scripts.reduce((s,r)=>s+r.encodedBodySize,0),transfer:scripts.reduce((s,r)=>s+r.transferSize,0),cached:scripts.filter(s=>s.transferSize===0).length,
        full,first:history[0]?.startTime,reads:history.length,firstPaint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
        files:scripts.map(s=>new URL(s.name).pathname.split('/').pop())}
      })
      assert(nav.assets>0)
      if(['locale-only','lead','panel'].includes(basename(dirs[variant]))){
       const languages=nav.files.filter(f=>/^(en|zh-CN|fa|ar|es|hi|ko|ja|pl|ru|tr|vi|te)-/.test(f))
       assert.equal(languages.length,1)
       assert(languages[0].startsWith(locale+'-'))
      }
      if(engine==='chromium')assert(nav.reads>0 && nav.first<open)
      sample[mode]={open,found,editable,rawTask,priorTask,...nav}
     }
     sample.idle=idleSince(initial)
     assert(checked.size>0)
     if(!smoke){
      assert.deepEqual([...sample.cold.files].sort(),[...sample.warm.files].sort())
      assert(sample.cold.transfer>0 && sample.cold.cached===0)
      assert.equal(sample.warm.transfer,0)
      assert.equal(sample.warm.cached,sample.warm.assets)
     }
     const thread=page.locator('.chat-thread')
     const anchor=feed.getByText('sample-'+(n-64),{exact:true})
     await thread.evaluate(el=>el.scrollTop=260)
     await anchor.waitFor({state:'attached'})
     await frames(page)
     const req=page.waitForResponse(r=>new URL(r.url()).searchParams.get('before')===tail.messages[0].id)
     const y=await anchor.evaluate(e=>{
      e.closest('.chat-thread').scrollTop=0
      return e.getBoundingClientRect().top
     })
     const reply=await req
     assert.deepEqual((await reply.json()).messages,earlier.messages)
     await feed.getByText('sample-'+(n-65),{exact:true}).waitFor()
     await frames(page)
     const y2=await anchor.evaluate(e=>e.getBoundingClientRect().top)
     sample.anchor=[y,y2]
     assert(Math.abs(y-y2)<=1,'offset '+y+' -> '+y2)
     await thread.evaluate((el,needle)=>{window.detect(needle,true);el.scrollTop-=110},'sample-'+(n-65))
     await mark(page)
     const editor=page.getByRole('textbox',{name:/^(Ask a follow-up|继续提问)/})
     await editor.click()
     await page.keyboard.insertText('test-input-17')
     await editor.getByText('test-input-17',{exact:true}).waitFor()
     await editor.fill('')
     await editor.locator('.cm-placeholder').waitFor()
     assert.equal(await editor.evaluate(el=>{
      const copy=el.cloneNode(true)
      copy.querySelector('.cm-placeholder').remove()
      return copy.textContent
     }),'')
     assert.equal(await editor.textContent(),await editor.getAttribute('aria-label'))
     const files=lang?'文件':'Files'
     const tab=page.locator('.tab').filter({hasText:files})
     assert.equal(await tab.count(),0)
     await page.getByRole('button',{name:lang?'新建标签页':'New tab',exact:true}).click()
     const item=page.getByRole('menuitem',{name:files,exact:true})
     await item.evaluate(el=>el.addEventListener('pointerdown',()=>{
      const t=performance.now()
      const check=()=>{
       const row=document.querySelector('.file-tree [data-keyboard-path="startup-check.txt"]')
       if(row){
        const r=row.getBoundingClientRect()
        if(r.height && row.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))){
         requestAnimationFrame(()=>window.panelTime=performance.now()-t)
         return
        }
       }
       if(performance.now()-t<8000)requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
     },{once:true}))
     await item.click()
     await page.waitForFunction(()=>window.panelTime>0)
     sample.filesTime=await page.evaluate(()=>window.panelTime)
     await tab.locator('.tab-close').click()
     await tab.waitFor({state:'detached'})
     await frames(page)
     if(j===-1){
      const sibling=['locale-only','lead','panel'].includes(basename(dirs[variant]))?await context.newPage():null
      if(sibling){
       sibling.on('pageerror',e=>errors.push(String(e)))
       await sibling.goto(url(id))
       await sibling.getByRole('button',{name:labels[lang],exact:true}).waitFor({state:'attached'})
      }
      await page.getByRole('button',{name:lang?'设置':'Settings',exact:true}).click()
      await page.getByRole('tab',{name:lang?'外观':'Appearance',exact:true}).click()
      await page.getByText(lang?'简体中文':'English',{exact:true}).first().click()
      await page.getByText(lang?'English':'简体中文',{exact:true}).last().click()
      await page.waitForFunction(expected=>document.documentElement.lang===expected&&localStorage.getItem('orx:locale')===expected,locales[1-lang])
      await page.getByText(lang?'Language':'语言',{exact:true}).first().waitFor()
      if(sibling){
       await sibling.getByRole('button',{name:labels[1-lang],exact:true}).waitFor({state:'attached',timeout:6000})
       await sibling.close()
      }
      await page.goto(url(id))
      await page.getByRole('button',{name:labels[1-lang],exact:true}).waitFor({state:'attached'})
      await mark(page)
      console.log('SWITCH',variant,locale,locales[1-lang])
     }
     assert.deepEqual(errors,[])
     console.log('HTTP',JSON.stringify(sample))
     if(j>=0)samples.push(sample)
     if(rounds)report({step:j<0?++warmed:samples.length})
    }finally{await context.close()}
   }
  }
 }
 if(rounds){
  assert.equal(samples.length,rounds*dirs.length*2)
  const m={}
  for(const variant of dirs.keys())for(const locale of locales)for(const mode of ['cold','warm']){
   m[mode+'_'+locale.replaceAll('-','_')+'_'+variant]=median(samples.filter(x=>x.variant===variant&&x.locale===locale).map(x=>x[mode].open))
  }
  report({step:samples.length,m})
 }
}catch(error){console.error(error);if(orx)await orx.stop('SIGKILL');throw error}finally{
 await browser.close();await orx?.close();await agent.close();await outside.close()
}
