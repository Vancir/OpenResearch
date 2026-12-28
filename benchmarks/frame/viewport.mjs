export function watchReply({count, length, prefix}) {
  const marks = window.measure = {start: performance.now(), first: 0, last: 0, gaps: [], stable: null, longTasks: 0, blocked: 0, longest: 0}
  const record = entries => {
    for (const {startTime, duration} of entries) {
      if (startTime + duration < marks.start) continue
      marks.longTasks++
      marks.blocked += Math.max(0, duration - 50)
      marks.longest = Math.max(marks.longest, duration)
    }
  }
  const observer = new PerformanceObserver(list => record(list.getEntries()))
  observer.observe({type:'longtask'})
  const inView = p => {
    const end = p.lastChild
    if (!p.checkVisibility() || end?.nodeType !== Node.TEXT_NODE || !end.length) return false
    const range = document.createRange()
    range.setStart(end, end.length - 1)
    range.setEnd(end, end.length)
    const rect = range.getBoundingClientRect()
    const area = p.closest('.chat-thread').getBoundingClientRect()
    if (!rect.height || !rect.width || rect.top < Math.max(0, area.top) || rect.bottom > Math.min(innerHeight, area.bottom)
         || rect.left < Math.max(0, area.left) || rect.right > Math.min(innerWidth, area.right)) return false
    return p.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }
  marks.replacements = 0
  let previousNode, first, previousCount = 0, previousLength = 0, prior = 0, consecutive = 0
  const find = () => [...document.querySelectorAll('.chat-thread p')].findLast(node => node.textContent.startsWith(prefix))
  const mutations = new MutationObserver(() => {
    if (!(first = find())) return
    marks.committed = performance.now() - marks.start
    marks.firstParagraphs = first.closest('.md').childElementCount
    marks.firstParagraphChars = first.textContent.length
    mutations.disconnect()
  })
  mutations.observe(document.querySelector('.chat-thread'), {subtree:true, childList:true, characterData:true})
  function visibleBody(root) {
    const area = root.closest('.chat-thread').getBoundingClientRect()
    const box = root.getBoundingClientRect()
    const top = Math.max(0,area.top,box.top)
    const bottom = Math.min(innerHeight,area.bottom,box.bottom)
    const x = Math.max(0,area.left,box.left) + 12
    for (let y = top + 4; y < bottom; y += 8) {
      const el = document.elementFromPoint(x,y)
      if (!el || !root.contains(el)) continue
      const caret = document.caretPositionFromPoint(x,y)
      if (!caret || caret.offsetNode.nodeType !== Node.TEXT_NODE || !el.contains(caret.offsetNode)) continue
      const range = document.createRange()
      const i = Math.min(caret.offset,caret.offsetNode.length - 1)
      if (i < 0 || !caret.offsetNode.data[i].trim()) continue
      range.setStart(caret.offsetNode,i)
      range.setEnd(caret.offsetNode,i+1)
      const r = range.getBoundingClientRect()
      if (r.width && r.height && r.top >= top && r.bottom <= bottom && r.left >= area.left &&
          r.right <= Math.min(innerWidth,area.right) && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))) return true
    }
    return false
  }
  function tick() {
    if (!first?.isConnected) first = find()
    const root = first?.closest('.md')
    const total = root?.childElementCount
    const p = root?.lastElementChild
    if (count === 1 && p?.lastChild) {
      if (previousNode && previousNode !== p.lastChild) marks.replacements++
      previousNode = p.lastChild
    }
    const size = p?.textContent.length
    const at = performance.now() - marks.start
    if (size && (total !== previousCount || size !== previousLength)) {
      if (!marks.first) marks.first = at
      if (prior) marks.gaps.push(at - prior)
      if (previousCount > total || (previousCount === total && previousLength > size)) marks.regressed = true
      prior = at
      previousCount = total
      previousLength = size
    }
    if (total === count && size === length && !marks.last) marks.last = at
    const lastVisible = total === count && size === length && inView(p)
    if (marks.seen == null && size && (lastVisible || visibleBody(root))) marks.seen = performance.now() - marks.start
    if (lastVisible && marks.firstFull == null) marks.firstFull = performance.now() - marks.start
    const final = lastVisible && !root.hasAttribute('data-streaming')
    consecutive = final ? consecutive + 1 : 0
    if (consecutive === 2 || (marks.last && at - marks.last > 3000)) {
      const time = performance.now() - marks.start
      if (consecutive === 2 && time - marks.last <= 3000) marks.stable = time
      record(observer.takeRecords())
      observer.disconnect()
      marks.finished = true
      return
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return marks.start
}
