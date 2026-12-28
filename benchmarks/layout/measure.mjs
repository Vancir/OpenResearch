import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {fixture} from '../frame/fixtures.mjs'

const {chromium}=createRequire(resolve('e2e/package.json'))('@playwright/test')
const smoke=process.env.P4_SMOKE==='1'
const variants=['base','breakWord','auto','speed','nodes','spans','normal','replace','appendData','appendNode']
const sizes=smoke?[4]:[4,20,65]
const rounds=smoke?1:2
const report=row=>console.log('::orx:: '+JSON.stringify(row))
const font=readFileSync('ui/src/theme.css','utf8').match(/--sans: ([^;]+);/)[1]
const browser=await chromium.launch()

function measure({text,mode}){
  const p=document.querySelector('p')
  p.replaceChildren()
  p.style.overflowWrap=mode==='breakWord'?'break-word':mode==='normal'?'normal':'anywhere'
  p.style.textRendering=mode==='auto'?'auto':mode==='speed'?'optimizeSpeed':'optimizeLegibility'
  if(p.offsetHeight!==0)throw Error('paragraph not cleared')
  const incremental=['replace','appendData','appendNode'].includes(mode)
  const tail=text.slice(-16384)
  if(incremental){
    p.textContent=text.slice(0,-16384)
    if(!p.offsetHeight)throw Error('prefix not laid out')
  }
  const start=performance.now()
  if(mode==='appendData'){
    p.firstChild.appendData(tail)
  }else if(mode==='appendNode'){
    p.append(document.createTextNode(tail))
  }else if(mode==='replace'){
    p.firstChild.data=text
  }else if(mode==='nodes'||mode==='spans'){
    let offset=0
    while(offset<text.length){
      const split=text.indexOf(' ',offset+4096)
      const end=split===-1?text.length:split+1
      const node=mode==='nodes'?document.createTextNode(''):document.createElement('span')
      node.textContent=text.slice(offset,end)
      p.append(node)
      offset=end
    }
  }else{
    p.textContent=text
  }
  const inserted=performance.now()
  const height=p.offsetHeight
  const done=performance.now()
  if(p.textContent!==text)throw Error('text changed')
  const nodes=[]
  const walk=document.createTreeWalker(p,NodeFilter.SHOW_TEXT)
  while(walk.nextNode())nodes.push(walk.currentNode)
  const range=document.createRange()
  const points=[]
  let index=0,offset=0
  for(let j=0;j<=16;j++){
    const pos=Math.floor(j*(text.length-1)/16)
    while(pos>=offset+nodes[index].length)offset+=nodes[index++].length
    range.setStart(nodes[index],pos-offset)
    range.setEnd(nodes[index],pos-offset+1)
    const rect=range.getBoundingClientRect()
    points.push([rect.x,rect.y,rect.width,rect.height])
  }
  return {height,points,width:p.scrollWidth,buildMs:inserted-start,layoutMs:done-inserted,totalMs:done-start}
}

try{
  const page=await browser.newPage()
  await page.setContent('<!doctype html><meta charset="utf-8"><body style="margin:0"><p dir="auto" style="width:760px;margin:0;font-size:16px;line-height:1.625"></p></body>')
  await page.evaluate(async font=>{
    document.body.style.fontFamily=font
    await document.fonts.ready
  },font)
  console.log('BROWSER',browser.version(),font)
  for(const mode of variants)await page.evaluate(measure,{mode,text:'warm up '.repeat(4096)})
  report({phase:'setup',step:1})
  report({phase:'measure',step:0,of:sizes.length*variants.length*rounds,unit:'layouts'})
  let verified=0
  for(const n of sizes){
    const text=fixture('boundary',n,16384).chunks.join('')
    let reference
    for(let round=0;round<rounds;round++){
      for(const mode of round===0?variants:[...variants].reverse()){
        const {points,height,width,...costs}=await page.evaluate(measure,{text,mode})
        const geometry=JSON.stringify({points,height,width})
        if(!reference)reference=geometry
        if(mode==='base')assert.equal(reference,geometry)
        const same=Number(geometry===reference)
        const row={mode,round,kib:n*16,same,height,width,...costs}
        if(!same||mode==='base')console.log('GEOMETRY',n,round,mode,geometry)
        report({row:'layout',m:row})
        report({step:++verified,m:{verified}})
      }
    }
  }
}finally{
  await browser.close()
}
