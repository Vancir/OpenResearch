export function measureMounted({ready,mode,text}){
  const original=[...document.querySelectorAll('.chat-thread .md p')].find(el=>el.textContent===ready)
  if(!original)throw Error('Missing warm-up text')
  const p=mode==='body'?original.cloneNode(true):original
  const md=original.closest('.md')
  const previousStyle=p.getAttribute('style')
  const previousLang=p.getAttribute('lang')
  if(mode==='body'){
    const styles=getComputedStyle(original)
    Object.assign(p.style,{position:'absolute',top:'0',left:'0',margin:'0',font:styles.font,width:styles.width,overflowWrap:styles.overflowWrap})
    document.body.append(p)
  }
  if(p.childNodes.length!==1 || p.firstChild.nodeType!==Node.TEXT_NODE)throw Error('Unexpected paragraph')
  const node=p.firstChild
  const before=md.getAttribute('style')
  const direction=md.getAttribute('dir')
  const props=['display','width','minWidth','maxWidth','height','font','overflowWrap','wordBreak','whiteSpace','textWrap','textRendering','contain','position','direction','userSelect','fontKerning','hyphens','letterSpacing','wordSpacing','fontVariantLigatures','webkitFontSmoothing','textAlign','textAutospace','textSpacingTrim']
  const ancestry=[]
  for(let el=p;el;el=el.parentElement){
    const style=getComputedStyle(el)
    ancestry.push({tag:el.tagName,...Object.fromEntries(props.map(k=>[k,style[k]]))})
  }
  try{
    if(mode.includes('contain'))md.style.contain='inline-size'
    if(mode.includes('fixed'))md.style.width=getComputedStyle(md).width
    if(mode==='isolate')md.style.contain='layout paint'
    if(mode==='ltr')md.dir='ltr'
    if(mode==='wrap')md.style.overflowWrap='break-word'
    const prefix=text.slice(0,-16384)
    const tail=text.slice(-16384)
    const t=performance.now()
    node.data=prefix
    const prefixHeight=p.offsetHeight
    const start=performance.now()
    if(mode.includes('append'))node.appendData(tail)
    else node.data=text
    const height=p.offsetHeight
    const end=performance.now()
    const width=p.getBoundingClientRect().width
    if(node.data!==text || p.textContent!==text || height<prefixHeight)throw Error('Content or height mismatch')
    const points=[]
    const range=document.createRange()
    const rect=p.getBoundingClientRect()
    for(let j=0;j<=16;j++){
      const i=Math.floor(j*(text.length-1)/16)
      range.setStart(node,i)
      range.setEnd(node,i+1)
      const box=range.getBoundingClientRect()
      points.push([box.x-rect.x,box.y-rect.y,box.width,box.height])
    }
    return {ancestry,geometry:{prefixHeight,height,width,points},prefixMs:start-t,updateMs:end-start,readMs:performance.now()-end}
  }finally{
    node.data=ready
    if(previousStyle===null)p.removeAttribute('style')
    else p.setAttribute('style',previousStyle)
    if(previousLang===null)p.removeAttribute('lang')
    else p.setAttribute('lang',previousLang)
    if(mode==='body')p.remove()
    if(direction===null)md.removeAttribute('dir')
    else md.setAttribute('dir',direction)
    if(before===null)md.removeAttribute('style')
    else md.setAttribute('style',before)
    if(!original.offsetHeight||original.textContent!==ready)throw Error('Restore failed')
  }
}
