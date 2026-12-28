export function traceDelivery(sessionId) {
  const socket = WebSocket.prototype
  const handler = Object.getOwnPropertyDescriptor(socket, 'onmessage')
  const frames = []
  window.readDelivery = () => {
    const observations = []
    for (const [at, raw] of frames) {
      const frame = JSON.parse(raw)
      const msg = frame.data?.message
      const last = msg?.parts.at(-1)
      if (frame.data?.sessionId === sessionId && msg?.role === 'assistant' && last?.type === 'text') {
        observations.push({at, chars:last.text?.length ?? 0, completed:msg.completedAt != null})
      }
    }
    const first = observations.findIndex(o => o.chars > 0)
    if (first < 0) throw Error('No assistant text callback')
    const updates = observations.slice(first)
    return {
      received:updates[0].at, initialChars:updates[0].chars, follow:updates[1]?.at,
      lastBodyCallback:updates.findLast(o=>o.chars>0).at,
      finishedCallback:updates.find(o=>o.completed)?.at, callbacks:updates.length,
    }
  }
  Object.defineProperty(socket, 'onmessage', {
    ...handler,
    set(fn) {
      if (typeof fn !== 'function' || new URL(this.url).pathname !== '/api/events/ws') {
        return handler.set.call(this, fn)
      }
      handler.set.call(this, function(event) {
        const marks = window.measure
        if (marks && typeof event.data === 'string' && event.data.slice(0,96).includes('"chat.message')) {
          frames.push([performance.now()-marks.start, event.data])
        }
        return fn.call(this,event)
      })
    },
  })
}
