import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {fixture} from '../frame/fixtures.mjs'

const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const smoke=process.env.P4_SMOKE==='1'
const variants=['plaintext','isolate','append']
const sizes=smoke?[4]:[4,20,65]
const rounds=smoke?1:2
const report=row=>console.log('::orx:: '+JSON.stringify(row))
const font=readFileSync('ui/src/theme.css','utf8').match(/--sans: ([^;]+);/)[1]
const css=readFileSync('ui/src/app.css','utf8')
assert(css.includes('.md :where(p, h1, h2, h3, h4, li, th, td, blockquote)'))
assert(css.includes('unicode-bidi: plaintext;'))
const browser=await chromium.launch()

function measure({text,mode,dir='ltr',short=false}){
  document.documentElement.dir=dir
  const p=document.querySelector('.md p')
  p.replaceChildren()
  p.style.unicodeBidi=mode==='plaintext'?'plaintext':'isolate'
  if(mode==='plaintext')p.removeAttribute('dir')
  else p.dir='auto'
  if(p.offsetHeight!==0)throw Error('paragraph not cleared')
  const prefix=short?text.slice(0,1):text.slice(0,-16384)
  const tail=text.slice(prefix.length)
  const t=performance.now()
  p.textContent=prefix
  const prefixHeight=p.offsetHeight
  const start=performance.now()
  if(mode==='append')p.firstChild.appendData(tail)
  else p.firstChild.data=text
  const height=p.offsetHeight
  const end=performance.now()
  if(p.textContent!==text||p.childNodes.length!==1)throw Error('Text mismatch')
  const range=document.createRange()
  const points=[]
  const rect=p.getBoundingClientRect()
  const count=short?text.length:33
  for(let j=0;j<count;j++){
    const pos=short?j:Math.floor(j*(text.length-1)/(count-1))
    range.setStart(p.firstChild,pos)
    range.setEnd(p.firstChild,pos+1)
    const box=range.getBoundingClientRect()
    points.push([box.left-rect.left,box.top-rect.top,box.width,box.height])
  }
  return {height,prefixHeight,points,width:p.scrollWidth,direction:getComputedStyle(p).direction,prefixMs:start-t,updateMs:end-start}
}

try{
  const page=await browser.newPage()
  await page.setContent('<!doctype html><html lang="en"><body style="margin:0;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased"><div class="md" dir="auto" style="width:808px;overflow-wrap:anywhere"><p style="margin:0;font-size:16px;line-height:1.625"></p></div></body></html>')
  await page.evaluate(async font=>{
    document.body.style.fontFamily=font
    await document.fonts.ready
  },font)
  console.log('BROWSER',browser.version(),font)
  const cases=[
    'Plain English in the chat. '.repeat(10),'本轮的测试包含中文和 English。'.repeat(10),
    '0123456789 ... !','...','中文 123 العربية 456 עברית','مرحبا بالعالم! '.repeat(20),
    'שלום עולם 012 '.repeat(20),'1234 مرحبا שלום','? Hello! أهلا بالعالم',
    'e\u0301cole cafe\u0301'.repeat(16),'一个非常长的段落。'.repeat(30),'A'.repeat(512),
    '1234 שלום 5678 OpenResearch '.repeat(10),'مرحبا 1234 OpenResearch '.repeat(10),
  ]
  report({phase:'setup',step:1})
  report({phase:'directions',step:0,of:cases.length*2,unit:'texts'})
  let checks=0,mismatches=0
  function geometry({points,height,width,prefixHeight}){
    return JSON.stringify({points,height,width,prefixHeight})
  }
  for(const dir of ['ltr','rtl']){
    for(const [index,text] of cases.entries()){
      let reference
      for(const mode of variants){
        const row=await page.evaluate(measure,{text,dir,mode,short:true})
        if(!reference)reference=row
        if(geometry(reference)!==geometry(row)||reference.direction!==row.direction){
          console.log('DIFFERENCE',dir,index,mode,reference.direction,row.direction,
            reference.points.findIndex((point,i)=>JSON.stringify(point)!==JSON.stringify(row.points[i])))
          mismatches++
        }
      }
      report({step:++checks,m:{checks,mismatches}})
    }
  }
  report({phase:'measure',step:0,of:sizes.length*variants.length*rounds,unit:'updates'})
  let verified=0
  for(const n of sizes){
    const text=fixture('boundary',n,16384).chunks.join('')
    let reference
    for(let round=0;round<rounds;round++){
      for(const mode of round===0?variants:[...variants].reverse()){
        const result=await page.evaluate(measure,{text,mode})
        if(!reference)reference=result
        const same=Number(geometry(result)===geometry(reference)&&result.direction===reference.direction)
        assert.equal(same,1,'ASCII geometry changed')
        const {height,prefixMs,updateMs}=result
        report({row:'layout',m:{mode,round,kib:n*16,same,height,prefixMs,updateMs}})
        report({step:++verified,m:{verified}})
      }
    }
  }
}finally{
  await browser.close()
}
