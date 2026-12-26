import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { WirePart } from '../../ui/src/api.gen.ts'
import { expect, send, test } from '../src/test.ts'

const CONVERSATION = '6f9d4a52-3a0e-4c1b-9a53-0c8a1d5f7e21'

test('a native sub-agent is read from the message that started it, and from the whole chat when that message is wrong', async ({ page, agent, launchOrx }) => {
  const orx = await launchOrx()
  await orx.onboard()
  const project = await orx.createProject('native-subagents')
  const chat = async (prompts: string[]) => {
    await project.open(page)
    await page.getByRole('button', { name: 'New Chat' }).click()
    for (const prompt of prompts) {
      agent.script(prompt, [{ say: `Done: ${prompt}` }])
      await send(page, prompt)
      await expect(page.getByText(`Done: ${prompt}`)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
    }
    const id = /\/tasks\/([^/?#]+)/.exec(page.url())![1]!
    const { messages } = await orx.api<{ messages: { id: string; role: string }[] }>(`/api/chat/sessions/${id}/messages`)
    return { id, replies: messages.filter(({ role }) => role === 'assistant').map((message) => message.id) }
  }

  const other = await chat(['Label the images.'])
  const main = await chat(['Survey the papers.', 'Summarize them.'])
  expect(main.id).not.toBe(other.id)
  const [spawnMessage, laterMessage] = main.replies as [string, string]

  const logs = path.join(orx.root, 'home', '.gemini', 'antigravity-cli', 'brain', CONVERSATION, '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  const report = (content: string, status: string) =>
    writeFileSync(path.join(logs, 'transcript.jsonl'), `${JSON.stringify({ type: 'PLANNER_RESPONSE', status, step_index: 1, content })}\n`)
  report('Reading twelve papers.', 'RUNNING')

  const spawn = { id: 'spawn-reader', type: 'tool', tool: 'subagent', state: { status: 'running', input: { description: 'Read the papers', nativeTranscript: { antigravityConversationId: CONVERSATION } } } }
  const db = new DatabaseSync(path.join(orx.data, 'store.db'), { timeout: 5000 })
  try {
    db.prepare("UPDATE chat_messages SET parts_json = jsonb_insert(parts_json, '$[#]', jsonb(?)) WHERE id = ?").run(JSON.stringify(spawn), spawnMessage)
  } finally {
    db.close()
  }

  const read = (chatId: string, messageId?: string) =>
    page.request.get(`${orx.url}/api/chat/sessions/${chatId}/subagent?${new URLSearchParams({ partId: spawn.id, ...(messageId && { messageId }) })}`)
  for (const messageId of [spawnMessage, undefined, laterMessage, other.replies[0], 'msg_gone']) {
    const response = await read(main.id, messageId)
    await expect(response).toBeOK()
    const part = (await response.json()) as WirePart
    expect(part.state?.status).toBe('running')
    expect(part.children?.map(({ text }) => text)).toEqual(['Reading twelve papers.'])
  }
  expect((await read(other.id, spawnMessage)).status()).toBe(404)

  const asked: (string | null)[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === `/api/chat/sessions/${main.id}/subagent`) asked.push(url.searchParams.get('messageId'))
  })
  await page.reload()
  await page.getByRole('button', { name: 'New tab' }).click()
  await page.getByRole('menuitem', { name: /^Sub-agents/ }).click()
  const row = page.getByRole('menu', { name: 'Sub-agents' }).getByRole('menuitem', { name: 'Read the papers' })
  await expect(row).toHaveText(/Running$/)
  report('Twelve papers read.', 'DONE')
  await expect(row).toHaveText(/Finished$/)
  await row.click()
  await expect(page.locator('.subagent-tab-content').getByText('Twelve papers read.')).toBeVisible()
  expect(new Set(asked)).toEqual(new Set([spawnMessage]))
})

test('a restored sub-agent tab stops showing progress after a stale first read and late connection', async ({ page, agent, launchOrx }) => {
  const orx = await launchOrx({ codex: true })
  await orx.onboard('', { harness: 'codex' })
  const project = await orx.createProject('subagent-reconnect')
  await project.open(page)
  agent.script('Start the search.', [{ say: 'Search ready.' }])
  await send(page, 'Start the search.')
  await expect(page.getByText('Search ready.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  const chat = `/api/chat/sessions/${/\/tasks\/([^/?#]+)/.exec(page.url())![1]!}`
  for (let i = 0; i < 65; i++) await orx.api(`${chat}/shell`, { command: `echo paper-${i}` })
  agent.script('Survey the literature.', [{ say: 'Spawning a reader. ' }, { subagent: 'read' }])
  await send(page, 'Survey the literature.')
  await agent.reached('read')
  await page.getByRole('button', { name: 'New tab' }).click()
  await page.getByRole('menuitem', { name: /^Sub-agents/ }).click()
  await page.getByRole('menu', { name: 'Sub-agents' }).getByRole('menuitem').filter({ hasText: /Running$/ }).click()
  const tab = page.locator('.tab.active .tab-label')
  const running = tab.locator('.tool-running-shimmer')
  await expect(running).toBeVisible()
  const captured = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const online = Promise.withResolvers<void>()
  let reads = 0
  await page.exposeFunction('holdFirstHistory', async () => {
    if (++reads !== 1) return
    captured.resolve()
    await release.promise
  })
  await page.addInitScript((path) => {
    const request = window.fetch.bind(window)
    window.fetch = async (...args) => {
      const response = await request(...args)
      if (new URL(response.url).pathname === path) await (window as typeof window & { holdFirstHistory(): Promise<void> }).holdFirstHistory()
      return response
    }
  }, `${chat}/messages`)
  await page.routeWebSocket('**/api/events/ws', async (socket) => {
    await online.promise
    socket.connectToServer()
  })
  await page.reload()
  await captured.promise
  await expect(page.getByRole('button', { name: 'Load earlier messages' })).toBeEnabled()
  agent.release('read')
  await expect.poll(async () => JSON.stringify(await orx.api(`${chat}/messages`))).toContain('The sub-agent finished reading.')
  const synced = page.waitForResponse(`**${chat}/history?from=*`)
  online.resolve()
  await synced
  release.resolve()
  await expect(page.locator('.subagent-tab-content').getByText('The sub-agent finished reading.')).toBeVisible()
  await expect(tab).toBeVisible()
  await expect(running).toHaveCount(0)
  expect(reads).toBe(2)
})

test('the sub-agent menu follows nested updates across shared thread prefixes', async ({ page, agent, project }) => {
  await project.open(page)
  agent.script('Inspect the readers.', [{ say: 'Readers ready.' }])
  await send(page, 'Inspect the readers.')
  await expect(page.getByText('Readers ready.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  const spawn = (description: string, agentThreadIds: string[]): WirePart => ({
    id: description, type: 'tool', tool: 'subagent',
    state: { status: 'completed', input: { description, agentThreadIds, tool: 'spawnAgent' } },
  })
  const parts: WirePart[] = [
    spawn('Outer reader', ['team', 'other']),
    { id: 'nested', type: 'tool', tool: 'wrapper', children: [spawn('Inner reader', ['team:one'])] },
    { id: 'report', type: 'tool', tool: 'result', state: { status: 'error' },
      children: [{ id: 'team:one:report', type: 'text', text: 'Partial result.' }] },
    { id: 'finish', type: 'tool', tool: 'subagent', state: { status: 'completed', input: { agentThreadIds: ['other'], tool: 'wait' } },
      children: [{ id: 'other:report', type: 'text', text: 'Final result.' }] },
  ]
  await page.route('**/api/chat/sessions/*/messages', async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    await route.fulfill({ response, json: { ...data, messages: [...data.messages, { id: 'readers', role: 'assistant', createdAt: 1, parts }] } })
  })
  await page.getByRole('button', { name: 'New tab' }).click()
  await page.getByRole('menuitem', { name: /^Sub-agents/ }).click()
  const rows = page.getByRole('menu', { name: 'Sub-agents' }).getByRole('menuitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'Inner reader' })).toHaveText(/Failed$/)
  const outer = rows.filter({ hasText: 'Outer reader' })
  await expect(outer).toHaveText(/Finished$/)
  await outer.click()
  const tab = page.locator('.subagent-tab-content')
  await expect(tab.getByText('Partial result.')).toBeVisible()
  await expect(tab.getByText('Final result.')).toBeVisible()
})
