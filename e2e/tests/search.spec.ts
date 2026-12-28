import type { SearchPage } from '../../ui/src/api.gen.ts'
import { chatState, expect, send, test } from '../src/test.ts'

test('chat search keeps the rare match in context during and after a reply', async ({ page, project, agent, orx }) => {
  const prompt = 'Find the sample.'
  const prefix = 'İ🧪常'.repeat(40)
  const body = prefix + 'NeEdLe' + 'Z'.repeat(260)
  agent.script(prompt, [{ say: body }, { hold: 'search' }, { say: ' Finished.' }])
  await project.open(page)
  await send(page, prompt)
  await agent.reached('search')
  await expect(page.getByText(body)).toBeVisible()
  const sessionId = /\/tasks\/([^/?#]+)/.exec(page.url())![1]!
  const search = (q: string) => orx.api<SearchPage>(`/api/search?${new URLSearchParams({ q, scope: 'chat', sessionId })}`)
  const part = (await chatState(page)).messages.find(message => message.role === 'assistant')!.parts.find(part => part.type === 'text')!
  const hit = { partId: part.id, onActiveBranch: true, snippet: '…' + 'İ🧪常'.repeat(20) + 'NeEdLe' + 'Z'.repeat(174) + '…' }
  expect((await search('zzz needle')).hits).toMatchObject([hit])
  agent.release('search')
  await expect(page.getByText('Finished.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden()
  expect((await search('zzz needle')).hits).toMatchObject([hit])
  expect((await search('z needle')).hits).toMatchObject([hit])
  expect((await search('常')).hits).toMatchObject([{ snippet: prefix + 'NeEdLe' + 'Z'.repeat(114) + '…' }])
  expect((await search('finished needle')).hits).toMatchObject([{ snippet: '…' + 'Z'.repeat(59) + ' Finished.' }])
})

test('project search preserves branch membership across pages and branch changes', async ({ project, agent, orx }) => {
  const create = async () => (await orx.api<{ session: { id: string } }>('/api/chat/sessions', { projectId: project.id })).session.id
  const turn = async (id: string, text: string, messageId?: string) => {
    const chat = `/api/chat/sessions/${id}`
    agent.script(text, [{ say: `Saffron result for ${text}` }])
    await orx.api(`${chat}/${messageId ? 'fork' : 'message'}`, { text, messageId })
    await expect.poll(() => orx.api(chat)).toMatchObject({ session: { busy: false } })
    const { messages } = await orx.api<{ messages: { id: string }[] }>(`${chat}/messages`)
    return { prompt: messages.at(-2)!.id, messageId: messages.at(-1)!.id }
  }
  const id = await create()
  const root = await turn(id, 'Start')
  const first = await turn(id, 'Original')
  const second = await turn(id, 'Alternative', first.prompt)
  const other = await turn(await create(), 'Independent')
  const search = (cursor?: string) => orx.api<SearchPage>(`/api/search?${new URLSearchParams({
    q: 'saffron', scope: 'project', projectId: project.id, limit: '2', ...(cursor && { cursor }),
  })}`)
  const check = async (active: string) => {
    const latest = await search()
    expect(latest.cursor).toBeTruthy()
    const earlier = await search(latest.cursor!)
    expect(earlier.cursor).toBeFalsy()
    const expected = [other, second, first, root].map(({ messageId }) => ({
      messageId, onActiveBranch: [other.messageId, active, root.messageId].includes(messageId),
    }))
    expect([...latest.hits, ...earlier.hits]).toMatchObject(expected)
  }
  await check(second.messageId)
  await orx.api(`/api/chat/sessions/${id}/branch`, { leafId: first.messageId })
  await check(first.messageId)
})
