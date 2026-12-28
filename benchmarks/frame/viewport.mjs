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
    if (end?.nodeType !== Node.TEXT_NODE || !end.length) return false
    const range = document.createRange()
    range.setStart(end, end.length - 1)
    range.setEnd(end, end.length)
    const rect = range.getBoundingClientRect()
    const thread = p.closest('.chat-thread')
    const area = thread.getBoundingClientRect()
    marks.geometry = {
      gap: thread.scrollHeight - thread.scrollTop - thread.clientHeight,
      below: rect.bottom - Math.min(innerHeight, area.bottom),
      left: rect.left, top: rect.top, height: rect.height, width: rect.width,
    }
    if (!p.checkVisibility() || !rect.height || !rect.width || rect.top < Math.max(0, area.top) || rect.bottom > Math.min(innerHeight, area.bottom)
         || rect.left < Math.max(0, area.left) || rect.right > Math.min(innerWidth, area.right)) return false
    return p.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }
  window.inspectEnd = () => {
    const p = [...document.querySelectorAll('.chat-thread p')].findLast(node => node.textContent.startsWith(prefix))
    if (!p || p.textContent.length !== length) throw Error('Complete paragraph unavailable')
    const visible = inView(p)
    return {visible, geometry:marks.geometry}
  }
  let first, previousCount = 0, previousLength = 0, prior = 0, consecutive = 0
  function tick() {
    if (!first?.isConnected) first = [...document.querySelectorAll('.chat-thread p')].findLast(node => node.textContent.startsWith(prefix))
    const root = first?.closest('.md')
    const total = root?.childElementCount
    const p = root?.lastElementChild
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
    consecutive = total === count && size === length && inView(p) ? consecutive + 1 : 0
    if (consecutive === 2 || (marks.last && at - marks.last > 3000)) {
      const elapsed = performance.now() - marks.start
      if (consecutive === 2 && elapsed - marks.last <= 3000) marks.stable = elapsed
      marks.endDelay = elapsed - marks.last
      marks.consecutive = consecutive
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
