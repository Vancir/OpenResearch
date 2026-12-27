import type { Page, WebSocketRoute } from '@playwright/test'
import { chatState, expect, send, test } from '../src/test.ts'

function countReads(page: Page, matches: (url: URL) => boolean) {
  const reads = { started: 0, answered: 0 }
  page.on('request', (request) => {
    if (request.method() === 'GET' && matches(new URL(request.url()))) reads.started++
  })
  page.on('response', (response) => {
    if (response.request().method() === 'GET' && matches(new URL(response.url()))) reads.answered++
  })
  return reads
}

test('live updates connected before startup need only one sidebar read and keep it current', async ({ page, project, orx }) => {
  const { session } = await orx.api<{ session: { id: string } }>('/api/chat/sessions', { projectId: project.id })
  const path = `/api/chat/sessions/${session.id}`
  await orx.api(path, { title: 'Initial survey' }, 'PATCH')
  await page.addInitScript(() => localStorage.setItem('sidebar-grouping', 'inbox'))
  const ready = Promise.withResolvers<void>()
  page.on('websocket', (socket) => {
    if (!socket.url().endsWith('/api/events/ws')) return
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && JSON.parse(payload).type === 'ready') ready.resolve()
    })
  })
  await page.route('**/assets/AppRoot-*.js', async (route) => {
    await ready.promise
    await route.continue()
  })
  const sidebar = countReads(page, ({ pathname, searchParams }) => pathname === '/api/chat/sessions' && searchParams.get('scope') === 'sidebar')
  await project.open(page)
  const rows = page.getByRole('complementary')
  await expect(rows.getByRole('button', { name: /^Initial survey/ })).toBeVisible()
  expect(sidebar.started).toBe(1)
  await orx.api(path, { title: 'Survey complete' }, 'PATCH')
  await expect(rows.getByRole('button', { name: /^Survey complete/ })).toBeVisible()
})

test('live updates that connect late or drop bring in what the chat missed with one more read of it', async ({ page, project, agent }) => {
  agent.script('Report the loss.', [{ say: 'The loss is 0.4. ' }, { hold: 'before the stream' }, { say: 'It fell to 0.2. ' }, { hold: 'before the drop' }, { say: 'It ended at 0.1.' }])
  await project.open(page)
  await send(page, 'Report the loss.')
  await agent.reached('before the stream')
  await expect(page.getByText('The loss is 0.4.')).toBeVisible()

  let stream = Promise.withResolvers<void>()
  let connected: WebSocketRoute | undefined
  const slowRead = Promise.withResolvers<void>()
  await page.routeWebSocket('**/api/events/ws', async (socket) => {
    await stream.promise
    socket.connectToServer()
    connected = socket
  })
  await page.route('**/api/usage*', async (route) => {
    await slowRead.promise
    await route.continue()
  })
  const messages = countReads(page, ({ pathname }) => /^\/api\/chat\/sessions\/[^/]+\/(history|messages)$/.test(pathname))
  const usage = countReads(page, ({ pathname }) => pathname === '/api/usage')
  const slowReadStarted = page.waitForRequest('**/api/usage*')
  await page.reload()
  await slowReadStarted
  await expect(page.getByText('The loss is 0.4.')).toBeVisible()
  expect(messages.answered).toBe(1)

  agent.release('before the stream')
  await expect.poll(async () => JSON.stringify(await chatState(page))).toContain('It fell to 0.2.')
  await expect(page.getByText('It fell to 0.2.')).toBeHidden()

  stream.resolve()
  await expect(page.getByText('It fell to 0.2.')).toBeVisible()
  expect(messages.answered).toBe(2)

  slowRead.resolve()
  await expect.poll(() => usage.answered).toBeGreaterThanOrEqual(2)
  expect(messages.answered).toBe(2)

  await agent.reached('before the drop')
  stream = Promise.withResolvers<void>()
  await connected!.close()
  agent.release('before the drop')
  await expect.poll(async () => JSON.stringify(await chatState(page))).toContain('It ended at 0.1.')
  await expect(page.getByText('It ended at 0.1.')).toBeHidden()
  stream.resolve()
  await expect(page.getByText('It ended at 0.1.')).toBeVisible()
  expect(messages.answered).toBe(3)
})

test("a chat's updates read only its own project's chats again", async ({ page, project, agent, orx }) => {
  const other = await orx.createProject(`other-${test.info().testId.slice(-8)}-${test.info().repeatEachIndex}`)
  await page.addInitScript(() => localStorage.setItem('sidebar-grouping', 'projects'))
  const listed = (id: string) => countReads(page, ({ pathname, searchParams }) => pathname === '/api/chat/sessions' && searchParams.get('projectId') === id)
  const own = listed(project.id)
  const others = listed(other.id)

  agent.script('Warm up.', [{ say: 'Warm.' }])
  await project.open(page)
  await send(page, 'Warm up.')
  await expect(page.getByText('Warm.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden()
  await expect.poll(() => others.answered).toBeGreaterThan(0)

  agent.script('Start the sweep.', [{ hold: 'sweeping' }, { say: 'Sweep done.' }])
  await send(page, 'Start the sweep.')
  await agent.reached('sweeping')
  const before = { own: own.answered, others: others.started }
  const { sessions } = await orx.api<{ sessions: { id: string }[] }>(`/api/chat/sessions?projectId=${project.id}`)
  await orx.api(`/api/chat/sessions/${sessions[0].id}`, { title: 'Learning rate sweep' }, 'PATCH')
  await expect(page.getByRole('complementary').getByRole('button', { name: /^Learning rate sweep/ })).toBeVisible()
  await expect.poll(() => own.answered).toBeGreaterThan(before.own)
  agent.release('sweeping')
  await expect(page.getByText('Sweep done.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  const refreshed = page.waitForResponse(async (response) => {
    const url = new URL(response.url())
    if (response.request().method() !== 'GET' || url.pathname !== '/api/chat/sessions' || url.searchParams.get('projectId') !== project.id) return false
    const { sessions: rows } = await response.json() as { sessions: { id: string; title: string }[] }
    return rows.some((row) => row.id === sessions[0].id && row.title === 'Sweep complete')
  })
  await orx.api(`/api/chat/sessions/${sessions[0].id}`, { title: 'Sweep complete' }, 'PATCH')
  await refreshed
  expect(others.started).toBe(before.others)
})
