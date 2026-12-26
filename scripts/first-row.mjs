import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {readFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const root=process.env.MENU_SOURCE||process.cwd()
const cli=createRequire(resolve(root,'e2e/package.json'))
const {chromium}=cli('@playwright/test')
process.env.TEST_PARALLEL_INDEX='20'
process.env.ORX_E2E_BINARY ||= resolve(root,'target/debug/orx')
const {startAgentScripts}=await import(resolve(root,'e2e/src/agent.ts'))
const {startOutside}=await import(resolve(root,'e2e/src/outside.ts'))
const {startOrx}=await import(resolve(root,'e2e/src/orx.ts'))
const {send}=await import(resolve(root,'e2e/src/test.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
const dirs=[process.argv[2],process.argv[3]]
const rounds=Number(process.argv[4]||9)
const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)]
const hash=b=>createHash('sha256').update(b).digest('hex')
let orx
try{
 orx=await startOrx({agent,outside,codex:true})
 await orx.onboard('',{harness:'codex'})
 const builds=dirs.map(dir=>hash(readFileSync(join(dir,'index.html'))))
 assert.notEqual(builds[0],builds[1])
 console.log('BUILDS',JSON.stringify({builds,browser:browser.version()}))
 const sizes=JSON.parse(process.argv[5]||'[[512,80]]')
 for(const [count,n] of sizes){
  assert.equal(count,512)
  const project=await orx.createProject('menu-'+count+'-'+n)
  const setup=await browser.newPage({locale:'en-US'})
  await project.open(setup)
  const prompt='Readers '+count+' on '+n
  agent.script(prompt,[...Array.from({length:count},(_,i)=>({collab:['thread-'+i],agentPath:i===count-1?'Zebra':'Reader '+i,tool:'spawnAgent',report:'Result number '+i+'.',failed:i%5===2})),{say:'Ready to inspect.'}])
  await send(setup,prompt)
  console.log('SETUP',count,performance.now())
  const setupCheck=setInterval(async()=>{
   const state=await setup.evaluate(()=>[document.querySelectorAll('[role="feed"] *').length,document.body.innerText.includes('Setting up the worktree'),document.body.innerText.includes('Retry')]).catch(()=>[])
   console.log('SEED',state)
  },15000)
  setupCheck.unref()
  await setup.getByText('Ready to inspect.').waitFor({timeout:60000})
  await setup.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
  clearInterval(setupCheck)
  const url=setup.url(),base='/api/chat/sessions/'+/\/tasks\/([^/?#]+)/.exec(url)[1]
  await setup.close()
  for(let i=3;i<=n;i++)await orx.api(base+'/shell',{command:"printf 'sample-"+i+" %06000d\\n' "+i})
  const history=await orx.api(base+'/messages')
  assert.equal(history.messages.length,n)
  console.log('HISTORY',JSON.stringify({count,n,bytes:Buffer.byteLength(JSON.stringify(history))}))
  const views=dirs.map((dir,variant)=>async(round)=>{
   const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US',reducedMotion:'reduce'})
   try {
    page.setDefaultTimeout(15000)
    await page.route('**/*',route=>{
     const req=route.request(),u=new URL(req.url())
     if(u.origin===orx.url){
      if(req.isNavigationRequest())return route.fulfill({path:join(dir,'index.html')})
      if(u.pathname.startsWith('/assets/')&&existsSync(join(dir,u.pathname)))return route.fulfill({path:join(dir,u.pathname)})
     }
     return route.continue()
    })
    await page.addInitScript(()=>{
     window.addEventListener('pointerdown',()=>window.down=performance.now(),true)
     window.addEventListener('pointerover',e=>{
       if(!window.over && e.target.closest('[role="menuitem"]')?.textContent.includes('Sub-agents'))window.over=performance.now()
     },true)
    })
    await page.goto(url,{waitUntil:'domcontentloaded'})
    await page.getByRole('button',{name:'Load earlier messages'}).waitFor()
    assert.equal(await page.locator('.subagent-tab-content').count(),0)
    const trigger=page.getByRole('button',{name:'New tab',exact:true})
    const item=page.getByRole('menuitem',{name:/^Sub-agents/})
    const menu=page.getByRole('menu',{name:'Sub-agents'})
    const rows=menu.getByRole('menuitem')
    const expected=Array.from({length:count},(_,i)=>i).sort((a,b)=>Number(b%5===2)-Number(a%5===2))
    const label=i=>i===count-1?'Zebra':'Reader '+i
    const text=i=>label(i)+(i%5===2?'Failed':'Finished')
    const session=await page.context().newCDPSession(page)
    await session.send('Performance.enable')
    const task=async()=>(await session.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value*1000
    const routes=['cold','warm']
    const result={}
    for(let seq=0;seq<routes.length;seq++){
     const method=routes[seq]
     const id=expected[0], wanted=text(id)
     const target=rows.filter({hasText:new RegExp('^'+wanted+'$')})
     await page.evaluate(async()=>{
      window.over=null
      window.press=null
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      window.addEventListener('pointerdown',()=>window.press=performance.now(),{capture:true,once:true})
     })
     const before=await task()
     await trigger.click()
     await item.hover()
     await rows.first().waitFor()
     const shown=await menu.evaluate(async el=>{
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      const t=performance.now()
      return {entry:t-window.press,hover:t-window.over,initial:el.querySelectorAll('[role="menuitem"]').length,nodes:document.querySelectorAll('*').length}
     })
     assert(shown.hover>=0 && shown.hover<=shown.entry)
     if(!variant)assert.equal(shown.initial,Math.min(count,24))
     else assert(shown.initial>0&&shown.initial<=40)
     assert.equal(await rows.first().textContent(),text(expected[0]))
     const ready=await target.evaluate(async el=>{
      await new Promise(requestAnimationFrame)
      const r=el.getBoundingClientRect()
      if(!r.height || !el.matches('[aria-posinset="1"]') || !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))throw Error('first row not clickable')
      window.clicked=undefined
      window.painted=undefined
      el.addEventListener('click',()=>{
       window.clicked=performance.now()
       const frame=()=>{
        const detail=document.querySelector('.subagent-tab-content')
        if(detail?.innerText.includes('Result number 2.') && detail.getBoundingClientRect().height>0)requestAnimationFrame(()=>window.painted=performance.now())
        else requestAnimationFrame(frame)
       }
       requestAnimationFrame(frame)
      },{once:true,capture:true})
      return performance.now()-window.press
     })
     assert.equal(await target.getAttribute('aria-setsize'),String(count))
     await target.click()
     await page.waitForFunction(()=>window.painted!==undefined)
     const times=await page.evaluate(()=>({down:window.down-window.press,click:window.clicked-window.press,detail:window.painted-window.clicked,elapsed:window.painted-window.press}))
     assert(times.down>=ready && times.click>=times.down && times.detail>0)
     const delay=times.down-ready
     const cpu=await task()-before
     const digest=hash(await page.locator('.subagent-tab-content').innerText())
     result[method]={seq,id,...shown,ready,delay,...times,cpu,digest}
     const saved=page.waitForResponse(r=>r.url().endsWith('/ui-state')&&r.request().method()==='POST'&&r.url().includes('/projects/')&&!r.request().postData()?.includes('spawnPartId')&&r.ok())
     await page.locator('.tab.closable.active .tab-close').click()
     await page.locator('.subagent-tab-content').waitFor({state:'hidden'})
     await saved
    }
    return result
   }finally{await page.close()}
  })
  const raw=[[],[]]
  for(let j=-1;j<rounds;j++){
   const result=[]
   for(const i of j%2?[1,0]:[0,1])result[i]=await views[i](j)
   for(const m of Object.keys(result[0]))assert.equal(result[0][m].digest,result[1][m].digest)
   if(j>=0)for(let i=0;i<2;i++)raw[i].push(result[i])
   console.log('PAIR '+JSON.stringify({count,n,j,result}))
  }
  const ratios=Object.fromEntries(Object.keys(raw[0][0]).map(m=>[m,median(raw[0].map(v=>v[m].elapsed))/median(raw[1].map(v=>v[m].elapsed))]))
  console.log('::orx:: '+JSON.stringify({step:sizes.findIndex(([c,m])=>c===count&&m===n)+1,of:sizes.length,m:ratios}))
 }
}catch(e){console.error(e);throw e}finally{await browser.close();await orx?.close();await agent.close();await outside.close()}
