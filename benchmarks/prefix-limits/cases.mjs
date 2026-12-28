import assert from 'node:assert/strict'

export const cases = [
  ['legacy',1,8,16384,false],
  ['at-limit',1,64,16384,true],
  ['over-limit',1,65,16384,true],
  ['double',1,128,16384,true],
  ['eight',8,32,2048,true],
  ['nine',9,32,2048,true],
  ['shared',2,33,16384,true],
  ['four',4,80,4096,true],
  ['spill-limit',1,13,262144,true],
  ['compete',3,5,262144,true],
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
