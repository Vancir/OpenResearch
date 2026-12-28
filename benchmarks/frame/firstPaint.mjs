export function traceDelivery({sessionId, yieldFrame}) {
  const socket = WebSocket.prototype
  const handler = Object.getOwnPropertyDescriptor(socket, 'onmessage')
  Object.defineProperty(socket, 'onmessage', {
    ...handler,
    set(fn) {
      if (typeof fn !== 'function' || new URL(this.url).pathname !== '/api/events/ws') {
        return handler.set.call(this, fn)
      }
      let pending
      handler.set.call(this, function(event) {
        const marks = window.measure
        if (!marks || marks.finished) return fn.call(this,event)
        const now = performance.now() - marks.start
        if (pending) {
          pending.push(event)
          marks.queued++
          return
        }
        const data = event.data
        if (marks.follow == null && typeof data === 'string' && data.includes('"chat.message')) {
          const frame = JSON.parse(data)
          const msg = frame.data?.message
          const last = msg?.parts.at(-1)
          if (frame.type === 'event' && frame.data?.sessionId === sessionId && msg?.role === 'assistant' &&
              last?.type === 'text' && last.text) {
            if (marks.received == null) {
              marks.received = now
              marks.initialChars = last.text.length
            } else {
              marks.follow = now
              if (yieldFrame && marks.seen == null && last.text.length >= 16384) {
                pending = [event]
                marks.queued = 1
                const flush = () => {
                  if (!pending) return
                  const events = pending
                  pending = undefined
                  marks.heldMs = performance.now() - marks.start - now
                  for (const item of events) fn.call(this,item)
                }
                const limit = setTimeout(flush, 32)
                requestAnimationFrame(() => setTimeout(() => {
                  clearTimeout(limit)
                  flush()
                },0))
                return
              }
            }
          }
        }
        return fn.call(this,event)
      })
    },
  })
}
