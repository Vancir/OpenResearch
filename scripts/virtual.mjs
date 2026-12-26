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
  agent.script(prompt,[...Array.from({length:count},(_,i)=>({collab:['thread-'+i],agentPath:'Reader '+i,tool:'spawnAgent',report:'Result number '+i+'.',failed:i%5===2})),{say:'Ready to inspect.'}])
  await send(setup,prompt)
  await setup.getByText('Ready to inspect.').waitFor({timeout:60000})
  await setup.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
  const url=setup.url(),base='/api/chat/sessions/'+/\/tasks\/([^/?#]+)/.exec(url)[1]
  await setup.close()
  for(let i=3;i<=n;i++)await orx.api(base+'/shell',{command:"printf 'sample-"+i+" %06000d\\n' "+i})
  const history=await orx.api(base+'/messages')
  assert.equal(history.messages.length,n)
  console.log('HISTORY',JSON.stringify({count,n,bytes:Buffer.byteLength(JSON.stringify(history))}))
  const views=dirs.map((dir,variant)=>async(checkAll)=>{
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
    const times=[]
    const trigger=page.getByRole('button',{name:'New tab',exact:true})
    const item=page.getByRole('menuitem',{name:/^Sub-agents/})
    await page.evaluate(base=>{
     const read=window.fetch.bind(window)
     window.stats=[]
     window.fetch=async (...args)=>{
      const url=new URL(args[0]?.url??args[0],location.href)
      if(![base+'/messages',base+'/subagent'].includes(url.pathname))return read(...args)
      const t=performance.now()
      const res=await read(...args)
      const firstByte=performance.now()-t
      window.stats.push(res.clone().arrayBuffer().then(b=>({path:url.pathname.split('/').at(-1),bytes:b.byteLength,ms:performance.now()-t,firstByte}),e=>({path:url.pathname.split('/').at(-1),error:e.message})))
      return res
     }
    },base)
    const session=await page.context().newCDPSession(page)
    await session.send('Performance.enable')
    const task=async()=>(await session.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value*1000
    const frame=async (stage)=>page.evaluate(async ({stage,count})=>{
     const start=stage===1?window.over:window.down
     if(!Number.isFinite(start))throw Error("missing start "+stage)
     while(performance.now()-start<15000){
      await new Promise(requestAnimationFrame)
      const row=stage===0?[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.includes('Sub-agents')&&e.textContent.endsWith(String(count))):
       stage===1?document.querySelector('[role="menu"][aria-label="Sub-agents"] [role="menuitem"]'):
       [...document.querySelectorAll('.subagent-tab-content')].find(e=>e.textContent.includes('Result number '))
      if(row&&row.getBoundingClientRect().height>0){await new Promise(requestAnimationFrame);return performance.now()-start}
     }
     throw Error('missing stage '+stage+' '+document.body.innerText.slice(-200))
    },{stage,count})
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))))
    await trigger.click()
    times.push(await frame(0))
    const startTask=await task()
    await item.hover()
    times.push(await frame(1))
    const rows=page.getByRole('menu',{name:'Sub-agents'}).getByRole('menuitem')
    const listTask=await task()-startTask
    const nodes=await page.evaluate(()=>document.querySelectorAll('*').length)
    const all=await rows.allTextContents()
    const expected=Array.from({length:count},(_,i)=>i).sort((a,b)=>Number(b%5===2)-Number(a%5===2))
    function validate(t,i){
      const n=expected[i]
      assert.equal(t,'Reader '+n+(n%5===2?'Failed':'Finished'))
    }
    assert(all.length>0)
    if(variant&&count>=128)assert(all.length<=32)
    else assert.equal(all.length,count)
    all.forEach(validate)
    if(checkAll&&variant&&count>=128){
      const menu=page.getByRole('menu',{name:'Sub-agents'})
      const visited=await menu.evaluate(async (el,count)=>{
        const found=new Map()
        for(let top=0;top<el.scrollHeight+el.clientHeight;top+=Math.max(32,el.clientHeight*.6)){
          el.scrollTop=top
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
          for(const row of el.querySelectorAll('[role="menuitem"]')){
            if(Number(row.getAttribute('aria-setsize'))!==count)throw Error('wrong set size')
            found.set(Number(row.getAttribute('aria-posinset'))-1,row.textContent)
          }
        }
        el.scrollTop=0
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        return [...found]
      },count)
      assert.equal(visited.length,count)
      visited.forEach(([i,t])=>validate(t,i))
    }
    const beforeDetail=await task()
    await rows.first().click()
    times.push(await frame(2))
    const detailTask=await task()-beforeDetail
    const details=await page.locator('.subagent-tab-content').innerText()
    const resources=await page.evaluate(()=>Promise.all(window.stats))
    console.log('READS',JSON.stringify(resources))
    assert(resources.some(r=>r.path==='messages'&&r.bytes>0))
    const saved=page.waitForResponse(r=>r.url().endsWith('/ui-state')&&r.request().method()==='POST'&&r.url().includes('/projects/')&&!r.request().postData()?.includes('spawnPartId')&&r.ok())
    await page.locator('.tab.closable.active .tab-close').click()
    await page.locator('.subagent-tab-content').waitFor({state:'hidden'})
    await saved
    assert(details.includes('Result number '+expected[0]+'.'))
    return {times,resources,listTask,detailTask,nodes,mounted:all.length,digest:hash(JSON.stringify([all[0],details]))}
   } finally{await page.close()}
  })
  const raw=[[],[]]
  for(let j=-1;j<rounds;j++){
   const result=[]
   for(const i of j%2?[1,0]:[0,1])result[i]=await views[i](j===-1)
   assert.equal(result[0].digest,result[1].digest)
   if(j>=0)for(let i=0;i<2;i++)raw[i].push(result[i])
  }
  const med=raw.map(a=>[0,1,2].map(i=>median(a.map(t=>t.times[i]))))
  console.log('REAL '+JSON.stringify({count,n,med,raw}))
  console.log('::orx:: '+JSON.stringify({step:sizes.findIndex(([c,m])=>c===count&&m===n)+1,of:sizes.length,m:{entry:med[0][0]/med[1][0],menu:med[0][1]/med[1][1],detail:med[0][2]/med[1][2]}}))
 }
}catch(e){console.error(e);throw e}finally{await browser.close();await orx?.close();await agent.close();await outside.close()}
