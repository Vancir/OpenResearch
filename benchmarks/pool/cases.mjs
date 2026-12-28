import assert from 'node:assert/strict'

export const cases = [
  ["legacy", 1, 4, 2048, false],
  ["short", 1, 4, 2048, true],
  ["two", 2, 52, 65536, true],
  ["twoFull", 2, 16, 262144, true],
  ["three", 3, 14, 262144, true],
  ["six", 2, 24, 262144, true],
  ["medium", 4, 8, 262144, true],
  ["edge", 1, 33, 262144, true],
  ["pressure", 2, 25, 262144, true],
]

export function chunk(stream, index, size) {
  const head = 's'+stream+' '+String(index).padStart(3,'0')+' 研究🌱 '
  const room = size - Buffer.byteLength(head)
  const body = head + '中'.repeat(Math.floor(room/3)) + 'x'.repeat(room%3)
  assert.equal(Buffer.byteLength(body),size)
  return body
}

export function consume(stream, frame, bytes, index, done) {
  const {message,sessionId} = frame.data
  assert.equal(sessionId,stream.id,'session order')
  assert.equal(message.completedAt!=null,done,'completion order')
  assert.equal(message.parts.length,1)
  const [part] = message.parts
  assert.equal(part.type,'text')
  assert.equal(typeof part.text,'string')
  assert(message.id && part.id)
  if (stream.messageId) {
    assert.equal(message.id,stream.messageId)
    assert.equal(part.id,stream.partId)
  }
  stream.messageId = message.id
  stream.partId = part.id
  const append = frame.event==='chat.message.append'
  if (append) assert(stream.prefixes && index>0,'append without prior text or negotiation')
  else assert.equal(frame.event,'chat.message')
  const expected = stream.source.slice(0,done ? stream.source.length : (index+1)*stream.width)
  const text = (append ? stream.text : '') + part.text
  assert(text===expected,'incorrect reconstructed text')
  stream.text = text
  stream.stats.frames++
  stream.stats.wire += bytes
  stream.stats.body += Buffer.byteLength(part.text)
  if (append) stream.stats.appends++
  else {
    stream.stats.full++
    if (index>0 && !stream.stats.firstRepeat) stream.stats.firstRepeat = index+1
  }
  if (done) stream.stats.completion += Buffer.byteLength(part.text)
}
