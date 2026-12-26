import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const root=process.env.MENU_SOURCE||process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
import {cpus} from 'node:os'
const cpu=()=>cpus().reduce(([free,total],c)=>[free+c.times.idle,total+Object.values(c.times).reduce((a,b)=>a+b,0)],[0,0])
const report=o=>console.log('::orx:: '+JSON.stringify(o))
const {chromium,webkit}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='20'
process.env.ORX_E2E_BINARY=join(process.argv[2],'orx')
const {startAgentScripts}=await import(resolve(root,'e2e/src/agent.ts'))
const {startOutside}=await import(resolve(root,'e2e/src/outside.ts'))
const {startOrx}=await import(resolve(root,'e2e/src/orx.ts'))
const {send}=await import(resolve(root,'e2e/src/test.ts'))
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
const engine=process.env.ENGINE||'chromium'
const agent=await startAgentScripts(),outside=await startOutside(),browser=await ({chromium,webkit})[engine].launch()
const dirs=[process.argv[2],process.argv[3]]
const rounds=Number(process.argv[4]||9)
const median=a=>{const b=[...a].sort((x,y)=>x-y);return (b[(b.length-1)>>1]+b[b.length>>1])/2}
const hash=b=>createHash('sha256').update(b).digest('hex')
const sizes=JSON.parse(process.argv[5]||'[[4,80],[512,80]]')
let orx
let step=0
report({phase:'navigation',step,of:sizes.length*(rounds+1),unit:'pairs'})
try{
 orx=await startOrx({agent,outside,codex:true})
 await orx.onboard('',{harness:'codex'})
 const builds=dirs.map(dir=>hash(readFileSync(join(dir,'dist','index.html'))))
 assert.notEqual(builds[0],builds[1])
 console.log('BUILDS',JSON.stringify({builds,engine,browser:browser.version()}))
 for(const [count,n] of sizes){
  const project=await orx.createProject('menu-'+count+'-'+n)
  const setup=await browser.newPage({locale:'en-US'})
  await project.open(setup)
  const prompt='Readers '+count+' on '+n
  agent.script(prompt,[...Array.from({length:count},(_,i)=>({collab:['thread-'+i],agentPath:i===count-1?'Zebra':'Reader '+i,tool:'spawnAgent',report:'Result number '+i+'.',failed:i%5===2})),{say:'Ready to inspect.'}])
  await send(setup,prompt)
  await setup.getByText('Ready to inspect.').waitFor({timeout:60000})
  await setup.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
  const url=setup.url(),base='/api/chat/sessions/'+/\/tasks\/([^/?#]+)/.exec(url)[1]
  await setup.close()
  for(let i=3;i<=n;i++)await orx.api(base+'/shell',{command:i===n?'echo sample-'+n:"printf 'sample-"+i+" %06000d\\n' "+i})
  const history=await orx.api(base+'/messages')
  assert.equal(history.messages.length,n)
  console.log('HISTORY',JSON.stringify({count,n,bytes:Buffer.byteLength(JSON.stringify(history))}))
  const views=dirs.map((dir,variant)=>async(round)=>{
   await orx.restart('SIGTERM',{binary:join(dir,'orx')})
   assert.equal(hash(await (await fetch(url)).text()),builds[variant])
   assert.deepEqual((await orx.api(base+'/messages')).messages,history.messages)
   const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US',reducedMotion:'reduce'})
   try {
    page.setDefaultTimeout(15000)
    const errors=[]
    page.on('pageerror',e=>errors.push(String(e)))
    await page.addInitScript(capture,'sample-'+n)
    await page.addInitScript(()=>{
     window.addEventListener('pointerdown',()=>window.down=performance.now(),true)
     window.addEventListener('pointerover',e=>{
       if(!window.over && e.target.closest('[role="menuitem"]')?.textContent.includes('Sub-agents')){
        window.over=performance.now()
        const firstRow=()=>{
         const row=document.querySelector('[role="menu"][aria-label="Sub-agents"] [role="menuitem"]')
         if(row?.getBoundingClientRect().height>0){
          window.listTime=performance.now()-window.over
         }else if(performance.now()-window.over<6000)requestAnimationFrame(firstRow)
        }
        requestAnimationFrame(firstRow)
       }
     },true)
    })
    const nav={}
    const [idle0,total0]=cpu()
    for(const mode of ['cold','warm']){
     const res=mode==='cold'?await page.goto(url,{waitUntil:'commit'}):await page.reload({waitUntil:'commit'})
     assert.equal(res.status(),200)
     const {end:open}=await mark(page)
     await page.waitForFunction(()=>window.composerReady>0)
     await page.getByRole('button',{name:'Load earlier messages'}).waitFor()
     const timing=await page.evaluate(()=>{
      const entries=performance.getEntriesByType('resource')
      const scripts=entries.filter(e=>new URL(e.name).pathname.endsWith('.js'))
      return {editable:window.composerReady,transfer:scripts.reduce((sum,e)=>sum+e.transferSize,0),files:scripts.map(e=>e.name).sort(),history:entries.filter(e=>/\/(history|messages)(\?|$)/.test(e.name)).map(e=>[e.startTime,e.duration,e.encodedBodySize])}
     })
     assert(timing.files.length>0)
     if(mode==='cold')assert(timing.transfer>0)
     else {assert.equal(timing.transfer,0);assert.deepEqual(timing.files,nav.cold.files)}
     nav[mode]={open,...timing}
     const editor=page.getByRole('textbox',{name:/^Ask a follow-up/})
     await editor.click()
     await editor.evaluate(el=>el.addEventListener('beforeinput',()=>{
      const start=performance.now()
      const check=()=>{
       if(el.innerText.includes('test-input-17')){
        requestAnimationFrame(()=>window.echo=performance.now()-start)
       }else if(performance.now()-start<5000)requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
     },{once:true}))
     await page.keyboard.insertText('test-input-17')
     await editor.getByText('test-input-17',{exact:true}).waitFor()
     await page.waitForFunction(()=>window.echo>0)
     nav[mode].echo=await page.evaluate(()=>window.echo)
     await editor.fill('')
     await editor.locator('.cm-placeholder').waitFor()
     assert.equal(await editor.textContent(),await editor.getAttribute('aria-label'))
    }
    const [idle1,total1]=cpu()
    nav.idle=(idle1-idle0)/Math.max(1,total1-total0)
    await page.getByRole('button',{name:'Load earlier messages'}).waitFor()
    assert.equal(await page.locator('.subagent-tab-content').count(),0)
    const trigger=page.getByRole('button',{name:'New tab',exact:true})
    const item=page.getByRole('menuitem',{name:/^Sub-agents/})
    const menu=page.getByRole('menu',{name:'Sub-agents'})
    const rows=menu.getByRole('menuitem')
    const expected=Array.from({length:count},(_,i)=>i).sort((a,b)=>Number(b%5===2)-Number(a%5===2))
    const label=i=>i===count-1?'Zebra':'Reader '+i
    const text=i=>label(i)+(i%5===2?'Failed':'Finished')
    const session=engine==='chromium'?await page.context().newCDPSession(page):null
    if(session)await session.send('Performance.enable')
    const task=async()=>(await session.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value*1000
    const routes=['first','middle','last','end','search']
    const result={}
    for(let seq=0;seq<routes.length;seq++){
     const method=routes[(seq+round+routes.length)%routes.length]
     const index=method==='first'?0:method==='middle'?Math.floor(count/2):method==='search'?expected.indexOf(count-1):count-1
     const id=expected[index], wanted=text(id)
     const keyboard=method==='end'||method==='search'
     const target=rows.filter({hasText:new RegExp('^'+wanted+'$')})
     await page.evaluate(async()=>{
      window.listTime=null
      window.over=null
      window.press=null
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      window.addEventListener('pointerdown',()=>window.press=performance.now(),{capture:true,once:true})
     })
     const before=session?await task():null
     await trigger.click()
     await item.hover()
     await rows.first().waitFor()
     const shown=await menu.evaluate(async el=>{
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      const t=performance.now()
      return {entry:t-window.press,hover:t-window.over,listTime:window.listTime,initial:el.querySelectorAll('[role="menuitem"]').length,nodes:document.querySelectorAll('*').length}
     })
     assert(shown.listTime>0)
     assert(shown.hover>=0 && shown.hover<=shown.entry)
     if(!variant)assert.equal(shown.initial,count)
     else assert(shown.initial>0&&shown.initial<=40)
     assert.equal(await rows.first().textContent(),text(expected[0]))
     if(keyboard){
      await rows.first().hover()
      await page.keyboard.press(method==='search'?'z':'End')
     }else if(index>0){
      await menu.evaluate((el,index)=>{
       const h=el.querySelector('[role="menuitem"]').getBoundingClientRect().height
       el.scrollTop=Math.max(0,(index+.5)*h-el.clientHeight/2)
      },index)
     }
     await target.waitFor()
     const ready=await target.evaluate(async(el,keyboard)=>{
      const menu=el.closest('[role="menu"]')
      const t=performance.now()
      while(performance.now()-t<4000){
       await new Promise(requestAnimationFrame)
       const a=menu.getBoundingClientRect(),b=el.getBoundingClientRect()
       if(b.top>=a.top-1 && b.bottom<=a.bottom+1&&(!keyboard||document.activeElement===el)){
        return {ready:performance.now()-window.press,mounted:menu.querySelectorAll('[role="menuitem"]').length,nodesAtTarget:document.querySelectorAll('*').length}
       }
      }
      throw Error('target not reachable '+el.textContent+' focus '+document.activeElement?.textContent.slice(0,50))
     },keyboard)
     if(variant)assert(ready.mounted<=40)
     if(variant)assert.equal(await target.getAttribute('aria-posinset'),String(index+1))
     if(variant)assert.equal(await target.getAttribute('aria-setsize'),String(count))
     await page.evaluate(msg=>{
      window.finish=null
      const activate=()=>{
       const start=performance.now()
       const poll=()=>{
        const el=document.querySelector('.subagent-tab-content')
        if(el&&el.innerText.includes(msg)&&el.getBoundingClientRect().height>0){
         requestAnimationFrame(()=>{
          const t=performance.now()
          window.finish={elapsed:t-window.press,detail:t-start}
         })
        }else if(performance.now()-start<10000)requestAnimationFrame(poll)
       }
       requestAnimationFrame(poll)
      }
      window.addEventListener('click',activate,{capture:true,once:true})
     },'Result number '+id+'.')
     if(keyboard)await page.keyboard.press('Enter')
     else await target.click()
     await page.waitForFunction(()=>window.finish!==null)
     const {elapsed,detail}=await page.evaluate(()=>window.finish)
     const taskMs=session?await task()-before:null
     const digest=hash(await page.locator('.subagent-tab-content').innerText())
     result[method]={seq,id,...shown,...ready,elapsed,detail,taskMs,digest}
     const saved=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/projects/'+project.id+'/ui-state'&&r.method()==='POST'&&!r.postData()?.includes('spawnPartId'))
     await page.locator('.tab.closable.active .tab-close').click()
     await page.locator('.subagent-tab-content').waitFor({state:'hidden'})
     assert((await (await saved).response())?.ok())
    }
    assert.deepEqual(errors,[])
    return {...result,nav}
   }finally{await page.close()}
  })
  const raw=[[],[]]
  for(let j=-1;j<rounds;j++){
   const result=[]
   for(const i of j%2?[1,0]:[0,1])result[i]=await views[i](j)
   for(const m of ['first','middle','last','end','search'])assert.equal(result[0][m].digest,result[1][m].digest)
   if(j>=0)for(let i=0;i<2;i++)raw[i].push(result[i])
   console.log('PAIR '+JSON.stringify({count,n,j,result}))
   report({step:++step})
  }
  const ratios=Object.fromEntries(['first','middle','last','end','search'].map(m=>['rows'+count+'_'+m,median(raw[0].map(v=>v[m].elapsed))/median(raw[1].map(v=>v[m].elapsed))]))
  for(const mode of ['cold','warm'])ratios['rows'+count+'_'+mode]=median(raw[0].map(v=>v.nav[mode].open))/median(raw[1].map(v=>v.nav[mode].open))
  for(const key of ['listTime','detail'])ratios['rows'+count+'_'+key]=median(raw[0].map(v=>v.last[key]))/median(raw[1].map(v=>v.last[key]))
  report({step,m:ratios})
 }
}catch(e){console.error(e);throw e}finally{await browser.close();await orx?.close();await agent.close();await outside.close()}
