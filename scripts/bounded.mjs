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
 const sizes=JSON.parse(process.argv[5]||'[[4,128],[32,128],[128,128],[512,128],[4,704]]')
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
    const routes=['first','middle','last','end','search']
    const result={}
    for(let seq=0;seq<routes.length;seq++){
     const method=routes[(seq+round+routes.length)%routes.length]
     const index=method==='first'?0:method==='middle'?Math.floor(count/2):method==='search'?expected.indexOf(count-1):count-1
     const id=expected[index], wanted=text(id)
     const keyboard=method==='end'||method==='search'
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
     assert.equal(await target.getAttribute('aria-posinset'),String(index+1))
     assert.equal(await target.getAttribute('aria-setsize'),String(count))
     if(keyboard)await page.keyboard.press('Enter')
     else await target.click()
     const elapsed=await page.evaluate(async msg=>{
      const t=performance.now()
      while(performance.now()-t<10000){
       await new Promise(requestAnimationFrame)
       const el=document.querySelector('.subagent-tab-content')
       if(el&&el.innerText.includes(msg)&&el.getBoundingClientRect().height>0){
        await new Promise(requestAnimationFrame)
        return performance.now()-window.press
       }
      }
      throw Error('missing '+msg)
     },'Result number '+id+'.')
     const cpu=await task()-before
     const digest=hash(await page.locator('.subagent-tab-content').innerText())
     result[method]={seq,id,...shown,...ready,elapsed,cpu,digest}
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
