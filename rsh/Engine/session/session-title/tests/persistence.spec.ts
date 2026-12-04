/** Title events opened by a detached Native JSONL backend. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { Session, SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl/native'
import { foldSessionTitle } from '../src/native.ts'

it('recovers the last title and its durable source through a reopened JSONL backend', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsh-native-title-jsonl-'))
  const id = SessionId('title-jsonl')
  const session = Session.create(id)
  const events: SessionEvent[] = []
  const remove = session.onAppend((event) => { events.push(event) })
  session.append('turn/start', { turn: 1 })
  const prompt = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Persist this session title' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('session/title', {
    title: 'Persist this session title', messageSeqs: [prompt.seq], source: { kind: 'fallback' },
  })
  remove()
  try {
    const writer = new JsonlSessionBackend({ root, compression: 'none' })
    try {
      const handle = await writer.create(session.header)
      try { await handle.append(events) } finally { await handle.close() }
    } finally { await writer.close() }

    const reader = new JsonlSessionBackend({ root, compression: 'none' })
    try {
      const handle = await reader.open(id, 'read')
      try {
        const persisted = (await handle.read()).events
        expect(persisted.map(event => event.type)).toEqual(['turn/start', 'user/message', 'turn/end', 'session/title'])
        expect(foldSessionTitle(persisted)).toMatchObject({
          title: 'Persist this session title', messageSeqs: [prompt.seq], source: { kind: 'fallback' }, eventSeq: 3,
        })
      } finally { await handle.close() }
    } finally { await reader.close() }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
