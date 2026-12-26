import { chatState, expect, send, test } from '../src/test.ts'
import type { ChatDelta, ServerFrame } from '../../ui/src/api.gen.ts'

test('a duplicate text delta is harmless and a missing delta recovers before the turn finishes', async ({ page, launchOrx, agent }) => {
  const orx = await launchOrx({ claude: true })
  await orx.onboard('', { harness: 'claude-code' })
  const project = await orx.createProject('recover')
  let duplicated = false
  let dropped = false
  let ready = 0
  await page.routeWebSocket('**/api/events/ws', (socket) => {
    socket.connectToServer().onMessage((raw) => {
      if (typeof raw === 'string') {
        const frame = JSON.parse(raw) as ServerFrame
        if (frame.type === 'ready') ready++
        if (frame.type === 'event' && frame.event === 'chat.delta') {
          const { append } = frame.data as ChatDelta
          if (append === ' two' && !duplicated) {
            duplicated = true
            socket.send(raw)
          }
          if (append === ' three' && !dropped) {
            dropped = true
            return
          }
        }
      }
      socket.send(raw)
    })
  })
  await project.open(page)
  agent.script('Count slowly.', [{ stream: ['one', { hold: 'first' }, ' two', { hold: 'second' }, ' three', { hold: 'third' }, ' four', { hold: 'fourth' }, ' five'] }])
  await send(page, 'Count slowly.')
  const feed = page.getByRole('feed')
  await agent.reached('first')
  await expect(feed.getByText('one', { exact: true })).toBeVisible()
  agent.release('first')
  await agent.reached('second')
  await expect.poll(() => duplicated).toBe(true)
  await expect(feed.getByText('one two', { exact: true })).toBeVisible()
  agent.release('second')
  await agent.reached('third')
  await expect.poll(() => dropped).toBe(true)
  const subscriptions = ready
  agent.release('third')
  await agent.reached('fourth')
  await expect.poll(() => ready).toBe(subscriptions + 1)
  await expect(feed.getByText('one two three four', { exact: true })).toBeVisible()
  agent.release('fourth')
  const final = 'one two three four five'
  await expect(feed.getByText(final, { exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  const history = await chatState(page)
  expect(history.messages.flatMap((message) => message.parts).filter((part) => part.text === final)).toHaveLength(1)
})
