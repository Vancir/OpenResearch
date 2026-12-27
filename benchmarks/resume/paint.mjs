import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {rmSync} from 'node:fs'
import assert from 'node:assert/strict'
process.env.TEST_PARALLEL_INDEX='26'
process.env.ORX_E2E_BINARY=resolve(process.argv.includes('--smoke')?'target/debug/orx':'base/orx')
const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const {startAgentScripts}=await import(resolve('e2e/src/agent.ts'))
const {startOutside}=await import(resolve('e2e/src/outside.ts'))
const {startOrx}=await import(resolve('e2e/src/orx.ts'))
const {send}=await import(resolve('e2e/src/test.ts'))
const agent=await startAgentScripts(),outside=await startOutside(),browser=await chromium.launch()
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const hash=b=>createHash('sha256').update(b).digest('hex')
const smoke=process.argv.includes('--smoke')
const rounds=smoke?1:12
const orders=[['base','current','next'],['next','current','base'],['current','next','base'],['base','next','current'],['next','base','current'],['current','base','next']]
const fixtures=[{name:'dense',cols:512,rows:100},{name:'narrow',cols:8,rows:100},{name:'ragged',cols:256,rows:5000}]
const report=data=>console.log('::orx:: '+JSON.stringify(data))
const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return (sorted[Math.floor(values.length/2)]+sorted[Math.ceil(values.length/2)-1])/2}
let orx
async function visit(url,{name,cols,rows}){
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 page.setDefaultTimeout(20000)
 const errors=[]
 page.on('pageerror',error=>errors.push(String(error)))
 page.on('console',msg=>{if(/flushSync|Maximum update depth/i.test(msg.text()))errors.push(msg.text())})
 try{
  await page.goto(url)
  const link=page.getByRole('button',{name:new RegExp(name+'[.]csv')})
  await link.waitFor()
  await page.waitForLoadState('networkidle')
  await page.evaluate(()=>{
   window.targetCell=(col,row)=>{
    const start=performance.now()
    window.measurement=new Promise((resolve,reject)=>{
     let last=false
     function sample(){
      const box=document.querySelector('.csv-table-scroll')
      const line=box?.querySelector('[role=row][aria-rowindex="'+(row+1)+'"]')
      const cell=line?.querySelector('[role=cell][title="'+(1000*row+col)+'"]')
      let visible=false
      if(cell){
       const b=cell.getBoundingClientRect(),r=box.getBoundingClientRect()
       visible=b.height>0&&b.width>0&&b.left>=r.left+40&&b.right<=r.right+1&&b.top>=r.top+30&&b.bottom<=r.bottom+1&&cell.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))
      }
      const elapsed=performance.now()-start
      if(last&&visible)return resolve(elapsed)
      if(elapsed>12000)return reject(Error('Cell timeout '+JSON.stringify({col,row,visible,text:cell?.textContent,left:box?.scrollLeft,top:box?.scrollTop})))
      last=visible
      requestAnimationFrame(sample)
     }
     requestAnimationFrame(sample)
    })
   }
  })
  await link.evaluate(el=>el.addEventListener('click',()=>window.targetCell(1,1),{capture:true,once:true}))
  await link.click()
  const open=await page.evaluate(()=>window.measurement)
  const info=await page.locator('.csv-table-scroll').evaluate(el=>({
   headers:el.querySelectorAll('[role=columnheader]').length,cells:el.querySelectorAll('[role=cell]').length,
   rows:Number(el.querySelector('[role=table]').getAttribute('aria-rowcount'))-1,
   overflow:el.scrollWidth>el.clientWidth
  }))
  assert.equal(info.headers,cols+1)
  assert.equal(info.rows,rows)
  if(cols>8)assert(info.overflow)
  const moves=[]
  for(const [col,row] of [[cols,1],[cols,rows],[1,rows],[1,1],[cols,rows],[1,1]]){
   const ms=await page.evaluate(({col,row})=>{
    const box=document.querySelector('.csv-table-scroll')
    window.targetCell(col,row)
    box.scrollTo(col===1?0:box.scrollWidth,row===1?0:box.scrollHeight)
    return window.measurement
   },{col,row})
   moves.push(ms)
  }
  const sweep=await page.locator('.csv-table-scroll').evaluate(async(box)=>{
   const frame=()=>new Promise(done=>requestAnimationFrame(()=>done(performance.now())))
   const rect=box.getBoundingClientRect()
   const x=rect.left+(rect.width+44)/2
   const column=y=>document.elementFromPoint(x,rect.top+y)?.closest('[role=columnheader]')
   const max=box.scrollWidth-box.clientWidth
   const frames=[]
   let previous=await frame()
   for(let i=1;i<=48;i++){
    box.scrollLeft=Math.min(max,(i<=24?i:48-i)*box.clientWidth*0.9)
    const now=await frame()
    const header=column(16)
    const cell=document.elementFromPoint(x,rect.top+46)?.closest('[role=cell]')
    const expected=Number(header?.innerText?.trim().replace('col',''))
    const actual=cell?Number(cell.textContent)-1000:null
    frames.push({gap:now-previous,left:box.scrollLeft,expected,actual,match:expected===actual&&cell?.textContent===String(1000+expected)})
    previous=now
   }
   return frames
  })
  assert(sweep.every(frame=>frame.expected>0))
  const steps=sweep.filter((frame,i)=>frame.left!==(sweep[i-1]?.left??0))
  const gaps=steps.map(frame=>frame.gap).sort((a,b)=>a-b)
  assert(steps.length>0)
  const p95=gaps[Math.ceil(gaps.length*0.95)-1]
  const missed=steps.filter(frame=>!frame.match).length
  assert.deepEqual(errors,[])
  return {open,sweep,p95,missed,...info,moves,horizontal:(moves[0]+moves[2])/2,vertical:(moves[1]+moves[3])/2,diagonal:(moves[4]+moves[5])/2}
 }finally{await page.close()}
}
try{
 console.log('SCRIPT',hash(readFileSync(process.argv[1])),browser.version())
 orx=await startOrx({agent,outside})
 await orx.onboard()
 const project=await orx.createProject('tables')
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'})
 const cmd=fixtures.map(({name,cols,rows})=>"awk 'BEGIN{for(i=0;i<="+rows+";i++){n="+(name==='ragged'?'(i<=1||i=='+rows+'?'+cols+':2)':cols)+";for(j=1;j<=n;j++){printf(\"%s%s%d\",j>1?\",\":\"\",i==0?\"col\":\"\",i==0?j:i*1000+j)}print \"\"}}' > "+name+".csv").join(' && ')
 agent.script('Make the tables.',[{run:cmd},{say:fixtures.map(f=>'Open <file path="'+f.name+'.csv" />.').join('\n\n')}])
 await project.open(page)
 await send(page,'Make the tables.')
 await page.getByRole('button',{name:/ragged\.csv/}).waitFor()
 await page.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'})
 const url=page.url()
 await page.close()
 const samples={}
 let step=0
 report({phase:'tables',step,of:rounds*fixtures.length*(smoke?1:3),unit:'visits'})
 for(let j=0;j<rounds;j++){
  for(const key of smoke?['next']:orders[j%6]){
   if(!smoke){
    await orx.restart('SIGTERM',{binary:resolve(key,'orx')})
    assert.equal(hash(await (await fetch(orx.url)).text()),hash(readFileSync(resolve(key,'index.html'))))
   }
   for(const fixture of fixtures.slice(j%3).concat(fixtures.slice(0,j%3))){
    const trial={j,key,...fixture,...await visit(url,fixture)}
    console.log('CSV',JSON.stringify(trial))
    const m={}
    for(const metric of ['open','horizontal','vertical','diagonal','p95']){
     if(fixture.name==='narrow'&&metric==='p95')continue
     const id=key+'_'+fixture.name+'_'+metric
     const values=samples[id]??=[]
     values.push(trial[metric])
     m[id]=median(values)
    }
    report({step:++step,m})
   }
  }
 }
 assert.deepEqual(agent.finish(),[])
}finally{
 await browser.close()
 await orx?.close()
 if(orx && /^\/(?:private\/)?tmp\/orx-e2e-[a-zA-Z0-9]+$/.test(orx.root))rmSync(orx.root,{recursive:true})
 await outside.close()
 await agent.close()
}
