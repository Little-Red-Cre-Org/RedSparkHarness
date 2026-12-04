import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl/native'
import { RetryId } from '@redspark/rsh-llm-retry'
import type {} from '../src/index.ts'

describe('JSONL retry-event persistence', () => {
  it('round-trips the event losslessly without adding a model message', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rsh-native-retry-jsonl-'))
    const backend = new JsonlSessionBackend({ root, compression: 'none' })
    try {
      const session = Session.create(SessionId('retry-jsonl'))
      const handle = await backend.create(session.header)
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      session.append('request/header', {
        header: { config: { provider: 'mock', model: 'mock' } },
        reason: 'initial',
      })
      const event = session.append('llm/retry', {
        retryId: RetryId('retry-jsonl-chain'),
        turn: 1,
        step: 1,
        provider: 'mock',
        mode: 'always',
        policyKey: '["always",500,10000,0.1]',
        retry: 1,
        delayMs: 750,
        failure: { message: 'provider busy', code: 'RATE_LIMIT', status: 429 },
      })
      session.append('step/end', { turn: 1, step: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'provider busy', code: 'RATE_LIMIT', status: 429 },
      },
      })

      expect(session.deriveMessages()).toEqual([])
      // oxlint-disable-next-line typescript/no-deprecated -- Write the test Session’s immutable event prefix to the real backend.
      await handle.append(session.snapshotEvents())
      await handle.flush()
      await handle.close()
      const reader = await backend.open(session.id, 'read')
      try {
        const loaded = await reader.read()
        expect(loaded.events.find(item => item.type === 'llm/retry')).toEqual(event)
      } finally {
        await reader.close()
      }
    } finally {
      await backend.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
