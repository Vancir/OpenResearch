import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import type { WireMessage } from '../../ui/src/api.gen.ts'
import type { Agent } from '../src/agent.ts'
import { SPEEDUP, type Orx } from '../src/orx.ts'
import { expect, send, test } from '../src/test.ts'

const leaseExpiry = { timeout: (2 * 61_000) / SPEEDUP + 10_000 }

async function midTurn(orx: Orx, page: Page, agent: Agent) {
  await orx.onboard()
  const project = await orx.createProject('restart')
  agent.script('Summarize the baseline.', [{ say: 'The baseline trains in four minutes.' }])
  agent.script('Profile the data loader.', [{ say: 'Profiling the loader. ' }, { hold: 'profiling' }, { say: 'Never sent.' }])
  await project.open(page)
  await send(page, 'Summarize the baseline.')
  await expect(page.getByText('The baseline trains in four minutes.')).toBeVisible()
  await send(page, 'Profile the data loader.')
  await agent.reached('profiling')
  await expect(page.getByText('Profiling the loader.')).toBeVisible()
}

test('a turn and queued message survive orx up quitting and finish in order', async ({ page, agent, launchOrx }) => {
  const orx = await launchOrx()
  await midTurn(orx, page, agent)
  agent.script('Then try pinned memory.', [{ say: 'Pinned memory saves a second per epoch.' }])
  await send(page, 'Then try pinned memory.')
  await expect(page.getByText('Queued', { exact: true })).toBeVisible()

  agent.script('Profile the data loader.', [{ say: 'The loader spends most of its time decoding JPEGs.' }])
  await orx.restart('SIGTERM')
  await page.reload()
  await expect(page.getByText('The baseline trains in four minutes.')).toBeVisible()
  await expect(page.getByText('Profiling the loader.')).toBeVisible()
  await expect(page.getByText('Then try pinned memory.')).toBeVisible()
  await expect(page.getByText('The loader spends most of its time decoding JPEGs.')).toBeVisible()
  await expect(page.getByText('Pinned memory saves a second per epoch.')).toBeVisible(leaseExpiry)
  await expect(page.getByText('Queued', { exact: true })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeHidden()
  await expect(page.getByText('Never sent.')).toBeHidden()
})

test('a turn a crash kept from reaching the agent is sent on its own at the next start', async ({ page, agent, launchOrx }) => {
  const orx = await launchOrx()
  await orx.onboard()
  const project = await orx.createProject('restart')
  agent.holdStart('starting')
  agent.script('Profile the data loader.', [{ say: 'The loader spends most of its time decoding JPEGs.' }])
  await project.open(page)
  await send(page, 'Profile the data loader.')
  await agent.reached('starting')

  await orx.restart('SIGKILL')
  await page.reload()
  await expect(page.getByText('The loader spends most of its time decoding JPEGs.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeHidden()
  await expect(page.getByText(/before this turn finished/)).toBeHidden()
})

test('a crashed ACP turn finishes the same reply without another prompt', async ({ page, agent, launchOrx }) => {
  const orx = await launchOrx()
  await midTurn(orx, page, agent)
  const message = page.locator('[data-message-id]').filter({ has: page.getByText('Profiling the loader.', { exact: true }) })
  const messageId = await message.getAttribute('data-message-id')
  expect(messageId).toBeTruthy()
  await orx.restart('SIGKILL')
  await page.reload()
  agent.release('profiling')
  await expect(page.getByText('Profiling the loader. Never sent.', { exact: true })).toBeVisible()
  await expect(page.getByText(/before this turn finished/)).toBeHidden()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  await expect(page.locator(`[data-message-id="${messageId}"]`).getByText('Profiling the loader. Never sent.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('Profiling the loader. Never sent.', { exact: true })).toHaveCount(1)
})

test('an ACP permission card and running command survive a crash on the adopted connection', async ({ page, agent, launchOrx }) => {
  const orx = await launchOrx()
  await orx.onboard()
  const project = await orx.createProject('restart-adopted')
  agent.script('Inspect the data.', [{ permission: 'Read the training data' }, { say: 'Data inspection finished.' }])
  await project.open(page)
  await send(page, 'Inspect the data.')
  await expect(page.getByRole('button', { name: 'Allow this action', exact: true })).toBeVisible()
  await orx.restart('SIGKILL')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Allow this action', exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Allow this action', exact: true }).click()
  await expect(page.getByText('Data inspection finished.', { exact: true })).toBeVisible()
  await expect(page.getByText(/before this turn finished/)).toBeHidden()

  agent.script('Run the analysis.', [
    { say: 'Analysis started. ' },
    { run: `curl --fail --silent --request POST '${agent.url}/hold/command' && printf COMMAND_FINISHED` },
    { say: 'Analysis finished.' },
  ])
  await send(page, 'Run the analysis.')
  await agent.reached('command')
  await orx.restart('SIGKILL')
  await page.reload()
  agent.release('command')
  await expect(page.getByText('Analysis finished.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  await expect(page.getByText(/before this turn finished/)).toBeHidden()
  expect(readFileSync(orx.agentLog, 'utf8')).toContain('COMMAND_FINISHED')
})

test('buffered ACP text survives a crash and respects thought and tool boundaries', async ({ agent, launchOrx }) => {
  const orx = await launchOrx()
  await orx.onboard()
  const project = await orx.createProject('restart-stream')
  const { session } = await orx.api<{ session: { id: string } }>('/api/chat/sessions', { projectId: project.id })
  const url = '/api/chat/sessions/' + session.id
  const replies = async () => (await orx.api<{ messages: WireMessage[] }>(url + '/history')).messages.filter(m => m.role === 'assistant')
  const before = Array.from({ length: 96 }, (_, i) => '前🌱' + i + ' ')
  const during = Array.from({ length: 160 }, (_, i) => '中🌿' + i + ' ')
  const after = Array.from({ length: 96 }, (_, i) => '后🌳' + i + ' ')
  const prompt = 'Stream the results.'
  agent.script(prompt, [
    ...before.map(say => ({ say })), { hold: 'before-crash' },
    ...during.map(say => ({ say })), { think: 'Check the numbers' },
    { say: 'Checked' }, { say: ' twice' }, { hold: 'running-tool', tool: true },
    ...after.map(say => ({ say })),
  ])
  await orx.api(url + '/message', { text: prompt })
  await agent.reached('before-crash')
  await expect.poll(async () => (await replies())[0]?.parts[0]?.text).toBe(before.join(''))
  const id = (await replies())[0]!.id
  await orx.restart('SIGKILL', { meanwhile: async () => {
    agent.release('before-crash')
    await agent.reached('running-tool')
  } })
  try {
    await expect.poll(async () => (await replies())[0]?.parts.map(p => p.type)).toEqual(['text', 'reasoning', 'text', 'tool'])
  } finally {
    agent.release('running-tool')
  }
  await expect.poll(async () => (await replies())[0]?.completedAt != null).toBe(true)
  const stored = await replies()
  expect(stored.map(m => m.id)).toEqual([id])
  expect(stored[0]!.parts.map(p => p.type)).toEqual(['text', 'reasoning', 'text', 'tool', 'text'])
  expect(stored[0]!.parts.filter(p => p.type !== 'tool').map(p => p.text)).toEqual([
    before.join('') + during.join(''), 'Check the numbers', 'Checked twice', after.join(''),
  ])
})
