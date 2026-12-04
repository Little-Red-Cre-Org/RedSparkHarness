/** Durable change metadata and provider-local version cache ownership. */
import { describe, it, expect } from 'vitest'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { FsVersion } from '@redspark/rsh-fs/native'
import { candidateScopeKey as sk } from '../src/render.ts'
import {
  applyInstructionVersionUpdates, baselineInstructionState, type InstructionVersionCache,
} from '../src/state.ts'

describe('instruction version state', () => {
  it('builds persisted digest state without inventing a provider version', () => {
    const state = baselineInstructionState([{
      absolutePath: '/repo/AGENTS.md',
      displayPath: 'AGENTS.md',
      content: 'root rule',
    }])

    const change = state.changes.get(sk('.', 'AGENTS.md'))
    expect(change).toMatchObject({
      action: 'set',
      path: 'AGENTS.md',
    })
    expect(change?.digest).toMatch(/^[a-f0-9]{40}$/)
    expect(state.versions).toEqual(new Map())
  })

  it('creates and releases version-cache state only for non-empty updates', () => {
    const session = Session.create(SessionId('instruction-caches'))
    const cache: InstructionVersionCache = new WeakMap()
    const change = { action: 'set' as const, scope: sk('.', 'AGENTS.md'), path: 'AGENTS.md', digest: 'digest' }
    applyInstructionVersionUpdates(session, [], cache)
    expect(cache.get(session)).toBeUndefined()

    applyInstructionVersionUpdates(session, [{
      change,
      state: { path: 'AGENTS.md', version: FsVersion('v1'), digest: 'digest', trimmedDigest: 'trimmed' },
    }], cache)
    expect(cache.get(session)?.has(change.scope)).toBe(true)
    applyInstructionVersionUpdates(session, [{ change: { ...change, action: 'remove' } }], cache)
    expect(cache.get(session)).toBeUndefined()
  })
})
