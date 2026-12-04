import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SessionId } from '@redspark/rsh-session/native'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl'
import { appendMessageFixture, setupHarness } from './helpers.ts'

let root: string | undefined
const backends: JsonlSessionBackend[] = []
const harnesses: Array<{ dispose(): Promise<void> }> = []

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose()
  for (const backend of backends.splice(0)) await backend.close()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

it('persists Native feedback across live operations and a cold JSONL restart', async () => {
  root = await mkdtemp(join(tmpdir(), 'rsh-native-message-feedback-'))
  const storage = new JsonlSessionBackend({ root, compression: 'none' })
  backends.push(storage)
  const first = await setupHarness(32, storage)
  harnesses.push(first)
  const session = first.ctx.sessions.create(SessionId('loader-feedback'), {
    meta: { cwd: root },
  })
  const writeHandle = await first.persistence.create(session.header)
  let persistedCount = 0
  first.ctx.onFlush(async (owner) => {
    // oxlint-disable-next-line typescript/no-deprecated -- Test authority supplies the exact accepted prefix.
    const events = owner.snapshotEvents()
    await writeHandle.append(events.slice(persistedCount))
    await writeHandle.flush()
    persistedCount = events.length
  })
  const fixture = appendMessageFixture(session)
  const put = await first.ctx.messageFeedback.put({
    sessionId: session.id,
    messageId: fixture.assistantMessageIds[0],
    rating: 'positive',
    note: 'survives restart',
    ifVersion: null,
  })
  if (!put.ok) throw new Error(`expected put success, got ${put.error.code}`)
  const readHandle = await first.persistence.open(session.id, 'read')
  const { events: durableEvents } = await readHandle.read()
  await readHandle.close()
  expect(durableEvents.some(event =>
    event.type === 'assistant/message'
      && event.data.message.id === fixture.assistantMessageIds[0])).toBe(true)

  await writeHandle.close()
  await first.dispose()
  await storage.close()

  const replay = new JsonlSessionBackend({ root, compression: 'none' })
  backends.push(replay)
  const second = await setupHarness(32, replay)
  harnesses.push(second)
  await expect(second.ctx.messageFeedback.list({ sessionId: session.id })).resolves.toEqual({
    ok: true,
    value: { items: [put.value] },
  })
  const edited = await second.ctx.messageFeedback.put({
    sessionId: session.id,
    messageId: fixture.assistantMessageIds[0],
    rating: 'negative',
    note: 'cold edit',
    ifVersion: put.value.version,
  })
  if (!edited.ok) throw new Error(edited.error.code)
  await second.ctx.messageFeedback.delete({ sessionId: session.id, messageId: edited.value.messageId, ifVersion: edited.value.version })
  const coldHandle = await second.persistence.open(session.id, 'read')
  try {
    const { events: coldEvents } = await coldHandle.read()
    expect(coldEvents.slice(0, durableEvents.length)).toEqual(durableEvents)
    expect(coldEvents.slice(durableEvents.length).map(event => event.type)).toEqual(['feedback/message-put', 'feedback/message-delete'])
  } finally {
    await coldHandle.close()
  }
  expect(second.ctx.sessions.get(session.id)).toBeUndefined()
})
