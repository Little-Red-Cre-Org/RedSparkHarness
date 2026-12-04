import { afterEach, expect, it } from 'vitest'
import { Session, SessionId, SessionSeq } from '@redspark/rsh-session/native'
import { activeSessionInvariantFixture } from '../../../../../Engine/core/native-session-execution/tests/fixtures/active-session-invariants.ts'
import { CommandId } from '../src/brand.ts'
import { registerInvariant } from '../src/invariant.ts'

let teardown: (() => Promise<void>) | undefined
afterEach(async () => {
  await teardown?.()
  teardown = undefined
})

async function fixture() {
  const installed = await activeSessionInvariantFixture(registerInvariant)
  teardown = installed.close
  return installed
}

const run = { commandId: CommandId('command-one'), name: 'goal', source: { kind: 'user' } } as const

it('accepts an interrupted earlier command and validates later completion pairing', async () => {
  const { create, install } = await fixture()
  const session = await create('native-command-history')
  session.append('command/run', run)
  await install()
  expect(() => session.append('command/run', run)).toThrow(/repeats commandId/)
  expect(() => session.append('command/done', { commandId: CommandId('different'), kind: 'success' }))
    .toThrow(/no pending command\/run/)
  expect(() => session.append('command/done', { commandId: run.commandId, kind: 'success', sourceEventSeq: SessionSeq(0) }))
    .toThrow(/invalid sourceEventSeq/)
  expect(session.seq).toBe(1)
  session.append('command/done', { commandId: run.commandId, kind: 'success' })
  expect(() => session.append('command/done', { commandId: run.commandId, kind: 'success' }))
    .toThrow(/no pending command\/run/)
})

it('checks a loaded Session before admitting its append observer', async () => {
  const { attach, install } = await fixture()
  await install()
  const invalid = Session.create(SessionId('malformed-command-history'))
  invalid.append('command/done', { commandId: CommandId('unmatched-command'), kind: 'error' })
  await expect(attach(invalid)).rejects.toMatchObject({
    errors: [expect.objectContaining({ code: 'INVARIANT', message: expect.stringContaining('no pending command/run') as unknown }) as unknown],
  })
})

it('checks an ordered append batch before publishing any of its records', async () => {
  const { create, install } = await fixture()
  await install()
  const session = await create('atomic-command-batch')
  expect(() => session.appendBatch([
    { type: 'command/run', data: run },
    { type: 'command/done', data: { commandId: run.commandId, kind: 'error', text: 'interrupted' } },
    { type: 'command/done', data: { commandId: run.commandId, kind: 'success' } },
  ])).toThrow(/no pending command\/run/)
  expect(session.seq).toBe(0)
  const events = session.appendBatch([
    { type: 'command/run', data: run },
    { type: 'command/done', data: { commandId: run.commandId, kind: 'success' } },
  ])
  expect(events.map(event => event.type)).toEqual(['command/run', 'command/done'])
})
