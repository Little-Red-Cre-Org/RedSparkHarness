/** Native invariants on the durable relation from a title to its human input. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SessionSeq } from '@redspark/rsh-session/native'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { activeSessionInvariantFixture } from '../../../core/native-session-execution/tests/fixtures/active-session-invariants.ts'
import { registerInvariant } from '../src/invariant.ts'

let fixture: Awaited<ReturnType<typeof activeSessionInvariantFixture>>

beforeEach(async () => {
  fixture = await activeSessionInvariantFixture(registerInvariant)
  await fixture.install()
})
afterEach(async () => { await fixture.close() })

describe('session-title source invariant', () => {
  it('accepts cited automatic titles and citation-free user renames', async () => {
    const session = await fixture.create('title-invariant-valid')
    const source = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'title me' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(() => {
      session.append('session/title', { title: 'auto', messageSeqs: [source.seq], source: { kind: 'fallback' } })
      session.append('session/title', { title: 'named', messageSeqs: [], source: { kind: 'user' } })
    }).not.toThrow()
  })

  it('rejects a citation-free automatic title and a user rename that cites messages', async () => {
    const session = await fixture.create('title-invariant-invalid')
    const source = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'title me' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(() => {
      session.append('session/title', { title: 'auto', messageSeqs: [], source: { kind: 'fallback' } })
    }).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-title',
    }))
    expect(() => {
      session.append('session/title', { title: 'named', messageSeqs: [source.seq], source: { kind: 'user' } })
    }).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-title',
    }))
    expect(session.seq).toBe(1)
  })

  it('requires automatic-title citations to name distinct earlier human messages', async () => {
    const session = await fixture.create('title-invariant-sources')
    const boundary = session.append('turn/start', { turn: 1 })
    expect(() => session.append('session/title', {
      title: 'wrong source', messageSeqs: [boundary.seq], source: { kind: 'fallback' },
    })).toThrow(/must name an earlier human user\/message/)
    expect(() => session.append('session/title', {
      title: 'future source', messageSeqs: [SessionSeq(session.seq)], source: { kind: 'fallback' },
    })).toThrow(/must name an earlier human user\/message/)
    expect(() => session.append('session/title', {
      title: 'malformed source', messageSeqs: [-1 as never], source: { kind: 'fallback' },
    })).toThrow(/invalid message seq/)
    const pluginMessage = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'plugin context' }],
      source: { kind: 'plugin', plugin: 'test' },
    }), { surfaceOp: 'append' })
    expect(() => session.append('session/title', {
      title: 'plugin source', messageSeqs: [pluginMessage.seq], source: { kind: 'fallback' },
    })).toThrow(/must name an earlier human user\/message/)
    const source = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'title me' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(() => session.append('session/title', {
      title: 'duplicate source', messageSeqs: [source.seq, source.seq], source: { kind: 'fallback' },
    })).toThrow(/repeats message seq/)
  })

  it('validates title relations when the companion loads after a Session', async () => {
    const unloaded = await activeSessionInvariantFixture(registerInvariant)
    const session = await unloaded.create('title-invariant-existing')
    const boundary = session.append('turn/start', { turn: 1 })
    session.append('session/title', {
      title: 'wrong source', messageSeqs: [boundary.seq], source: { kind: 'fallback' },
    })
    try {
      await expect(unloaded.install()).rejects.toThrow(/must name an earlier human user\/message/)
    } finally { await unloaded.close() }
  })

  it('validates a human citation from the same atomic append batch', async () => {
    const session = await fixture.create('title-invariant-batch')
    const cite = SessionSeq(session.seq)
    expect(() => session.appendBatch([
      { type: 'user/message', data: createUserMessage({
        content: [{ type: 'text', text: 'A human prompt' }], source: { kind: 'user' },
      }), opts: { surfaceOp: 'append' } },
      { type: 'session/title', data: { title: 'A human prompt', messageSeqs: [cite], source: { kind: 'fallback' } } },
    ])).not.toThrow()
    expect(session.seq).toBe(2)
  })
})
