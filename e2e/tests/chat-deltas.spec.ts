import type { Page } from '@playwright/test'
import type { ChatDelta, ClientFrame, ServerFrame, WireMessage } from '../../ui/src/api.gen.ts'
import type { StreamPiece } from '../src/agent.ts'
import { NodeWebSocket } from '../src/terminal.ts'
import { expect, send, test } from '../src/test.ts'

type Subscribe = Extract<ClientFrame, { type: 'subscribe' }>
type ChatFrame = { bytes: number } & ({ event: 'chat.delta'; data: ChatDelta } | { event: 'chat.message'; data: { sessionId: string; message: WireMessage } })

const BODY = Array.from({ length: 300 }, (_, i) => `第 ${i + 1} 轮：验证集损失稳定下降，学习率保持不变 🧪。`).join('\n\n')
const TAIL = ['结论：', '👩', '\u200d🔬', '确认，', '👍', '🏽', '召回率', '提升了', '三个', '百分点', '，可以', '发布 🎉。']

function rebuild(frames: ChatFrame[]) {
  const held = new Map<string, { revision?: number; message: WireMessage }>()
  for (const { event, data } of frames) {
    const { message } = data
    if (event === 'chat.message') {
      held.set(message.id, { message })
      continue
    }
    const { revision, base, keep, append } = data
    if (base == null) {
      expect(keep, 'a complete start keeps nothing').toBe(0)
      expect(append ?? null, 'a complete start appends nothing').toBeNull()
      held.set(message.id, { revision, message })
      continue
    }
    const previous = held.get(message.id)
    expect(previous?.revision, 'a delta follows the revision the subscriber holds').toBe(base)
    const parts = previous!.message.parts.slice(0, keep)
    expect(parts).toHaveLength(keep)
    if (append) {
      const last = parts.at(-1)
      expect(last, 'an append has a kept part to extend').toBeDefined()
      parts[keep - 1] = { ...last!, text: (last!.text ?? '') + append }
    }
    held.set(message.id, { revision, message: { ...message, parts: [...parts, ...message.parts] } })
  }
  return [...held.values()].map(({ message }) => message).findLast(({ role }) => role === 'assistant')
}

function feed(sessionId: string) {
  const subscriptions: Subscribe[] = []
  const frames: ChatFrame[] = []
  const ready: number[] = []
  const reply = () => rebuild(frames)
  return {
    subscriptions,
    frames,
    reply,
    ready: () => ready.length,
    text: () => reply()?.parts.findLast(({ type }) => type === 'text')?.text,
    bytes: () => frames.reduce((sum, frame) => sum + frame.bytes, 0),
    deltas: () => frames.flatMap(({ event, data }) => (event === 'chat.delta' ? [data] : [])),
    receive(payload: string) {
      const frame = JSON.parse(payload) as ServerFrame
      if (!('id' in frame) || !subscriptions.some(({ id }) => id === frame.id)) return
      if (frame.type === 'ready') ready.push(frame.id)
      if (frame.type !== 'event' || !/^chat\.(message|delta)$/.test(frame.event)) return
      const { event, data } = frame as unknown as ChatFrame
      if (data.sessionId === sessionId) frames.push({ event, data, bytes: Buffer.byteLength(payload) } as ChatFrame)
    },
  }
}

function watchPage(page: Page, machine: string, sessionId: string) {
  const watched = feed(sessionId)
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/events/ws') return
    socket.on('framesent', ({ payload }) => {
      const frame = JSON.parse(payload.toString()) as ClientFrame
      if (frame.type === 'subscribe' && frame.machine === machine) watched.subscriptions.push(frame)
    })
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') watched.receive(payload)
    })
  })
  return watched
}

async function openFeed(url: string, machine: string, sessionId: string, deltas?: true) {
  const opened = feed(sessionId)
  const socket = new NodeWebSocket(new URL('/api/events/ws', url.replace('http', 'ws')), { headers: { origin: url } })
  socket.onmessage = ({ data }) => {
    if (typeof data === 'string') opened.receive(data)
  }
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error(`${url} refused an event socket`))
  })
  const subscribe: Subscribe = { type: 'subscribe', id: 1, machine, ...(deltas && { deltas }) }
  opened.subscriptions.push(subscribe)
  socket.send(JSON.stringify({ type: 'hello' }))
  socket.send(JSON.stringify(subscribe))
  await expect.poll(opened.ready, { message: 'the subscription is ready', timeout: 30_000 }).toBe(1)
  return { ...opened, close: () => socket.close() }
}

for (const where of ['this computer', 'an SSH machine'] as const) {
  test(`a long reply on ${where} streams as deltas, and older subscribers still get whole messages`, async ({ page, agent, launchOrx }) => {
    const remote = where === 'an SSH machine'
    test.skip(remote && process.platform === 'win32', 'a persistent remote host needs a Unix socket')
    test.setTimeout(120_000)
    const orx = await launchOrx({ claude: true })
    await orx.onboard('', { harness: 'claude-code' })
    let machine = 'local'
    let prefix = ''
    let home = `${orx.root}/home`
    if (remote) {
      home = orx.addRemote('gpu-deltas')
      const connection = await orx.connect('gpu-deltas')
      await expect.poll(async () => (await connection.status()).status, { message: 'the machine connects', timeout: 60_000 }).toBe('connected')
      machine = connection.id
      prefix = `/_orx/workspaces/${machine}`
      await orx.onboard(prefix)
    }
    const { project } = await orx.api<{ project: { id: string } }>(`${prefix}/api/projects`, { name: 'Deltas', path: `${home}/projects/deltas`, createFolder: true, requireNewFolder: true, initializeGit: true })
    const { session } = await orx.api<{ session: { id: string } }>(`${prefix}/api/chat/sessions`, { projectId: project.id })

    const shown = watchPage(page, machine, session.id)
    await page.goto(`${orx.url}/projects/${project.id}/tasks/${session.id}${remote ? `?machine=${machine}` : ''}`)
    await expect.poll(shown.ready, { message: 'the page is subscribed', timeout: 30_000 }).toBe(1)
    expect(shown.subscriptions.map(({ deltas }) => deltas)).toEqual([true])
    const old = await openFeed(orx.url, machine, session.id)

    const pieces: StreamPiece[] = [`${BODY}\n\n`, { hold: 'body' }, ...TAIL.flatMap((piece, i) => [piece, { hold: `tail-${i}` }])]
    agent.script('总结训练结果', [
      { think: '先核对日志。' },
      ...(remote ? pieces.map((piece) => (typeof piece === 'string' ? { say: piece } : piece)) : [{ stream: pieces }]),
    ])
    await send(page, '总结训练结果')
    await agent.reached('body')
    const caughtUp = async (text: string) => {
      await expect.poll(old.text).toBe(text)
      await expect.poll(shown.reply).toEqual(old.reply())
    }
    await caughtUp(`${BODY}\n\n`)
    agent.release('body')

    let late: Awaited<ReturnType<typeof openFeed>> | undefined
    let line = ''
    for (const [i, piece] of TAIL.entries()) {
      line += piece
      await agent.reached(`tail-${i}`)
      await caughtUp(`${BODY}\n\n${line}`)
      await expect(page.getByText(line, { exact: true })).toBeVisible()
      if (late) await expect.poll(late.reply).toEqual(old.reply())
      if (i === 4) late = await openFeed(orx.url, machine, session.id, true)
      agent.release(`tail-${i}`)
    }

    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
    const { messages } = await orx.api<{ messages: WireMessage[] }>(`${prefix}/api/chat/sessions/${session.id}/messages`)
    const stored = messages.findLast(({ role }) => role === 'assistant')!
    expect(stored.completedAt).toBeTruthy()
    expect(stored.parts.findLast(({ type }) => type === 'text')?.text).toBe(`${BODY}\n\n${line}`)
    for (const subscriber of [shown, old, late!]) {
      await expect.poll(subscriber.reply).toEqual(stored)
      expect(subscriber.frames.findLast(({ data }) => data.message.id === stored.id)?.event).toBe('chat.message')
    }

    expect(old.deltas()).toEqual([])
    for (const subscriber of [shown, late!]) {
      const deltas = subscriber.deltas().filter(({ message }) => message.id === stored.id)
      expect(deltas[0]?.base ?? null, 'the first delta a subscriber gets is complete').toBeNull()
      expect(deltas.some(({ base, append }) => base != null && append)).toBe(true)
    }
    expect(shown.bytes()).toBeLessThan(old.bytes() / 2)

    await page.reload()
    await expect(page.getByText(line, { exact: true })).toBeVisible()
    old.close()
    late!.close()
  })
}

test('an oversized stream falls back to full messages and the next reply can use deltas again', async ({ agent, launchOrx }) => {
  const orx = await launchOrx({ claude: true })
  await orx.onboard('', { harness: 'claude-code' })
  const project = await orx.createProject('large')
  const { session } = await orx.api<{ session: { id: string } }>('/api/chat/sessions', { projectId: project.id })
  const path = `/api/chat/sessions/${session.id}`
  const client = await openFeed(orx.url, 'local', session.id, true)
  try {
    const body = 'x'.repeat(520 * 1024)
    agent.script('Large reply', [{ stream: [body, { hold: 'large' }, ' tail', { hold: 'tail' }, ' end'] }])
    await orx.api(`${path}/message`, { text: 'Large reply' })
    for (const [hold, text] of [['large', body], ['tail', body + ' tail']] as const) {
      await agent.reached(hold)
      await expect.poll(() => client.text() === text).toBe(true)
      expect(client.frames.at(-1)?.event).toBe('chat.message')
      agent.release(hold)
    }
    await expect.poll(() => client.reply()?.completedAt).toBeTruthy()
    expect(client.text() === body + ' tail end').toBe(true)
    agent.script('Short reply', [{ stream: ['small', { hold: 'small' }, ' result', { hold: 'result' }] }])
    await orx.api(`${path}/message`, { text: 'Short reply' })
    await agent.reached('small')
    await expect.poll(client.text).toBe('small')
    agent.release('small')
    await agent.reached('result')
    await expect.poll(client.text).toBe('small result')
    expect(client.deltas().at(-1)?.append).toBe(' result')
    agent.release('result')
    await expect.poll(() => client.reply()?.completedAt).toBeTruthy()
  } finally {
    client.close()
  }
})
