export function observeExpansion(toggle, count) {
  const start = event => {
    const origin = event.timeStamp
    const elapsed = () => performance.now() - origin
    const result = window.worklog = {clickDispatch:elapsed()}
    const observer = new MutationObserver(() => {
      const cards = document.querySelectorAll('.report-card')
      if (cards.length !== count) return
      result.attached = elapsed()
      observer.disconnect()
      const disclosure = cards[0].closest('.tool-group-disclosure')
      const visible = new Set()
      const intersections = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRect.height > 0) visible.add(entry.target)
          else visible.delete(entry.target)
        }
      })
      for (const card of cards) intersections.observe(card)
      let consecutive = 0
      function frame() {
        const hit = [...visible].some(card => {
          const r = card.getBoundingClientRect()
          const target = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2)
          return target && card.contains(target)
        })
        const settled = disclosure.getAnimations().length === 0 && toggle.ariaExpanded === 'true'
        if (hit) result.firstHit ??= elapsed()
        consecutive = hit && settled ? consecutive + 1 : 0
        if (consecutive === 2) {
          result.stable = elapsed()
          intersections.disconnect()
        } else if (elapsed() < 5000) requestAnimationFrame(frame)
        else {
          result.timeout = true
          intersections.disconnect()
        }
      }
      requestAnimationFrame(frame)
    })
    observer.observe(document.querySelector('.chat-thread'), {childList:true, subtree:true})
  }
  toggle.addEventListener('click', start, {once:true, capture:true})
}

export function inspectCards() {
  return [...document.querySelectorAll('.report-card')].map(card => ({
    title:card.querySelector('span[dir=auto]')?.textContent,
    anchors:[...card.querySelectorAll('[data-part-id]')].map(node=>node.dataset.partId),
    meta:card.querySelector('span[dir=auto]')?.nextElementSibling?.textContent,
  }))
}
