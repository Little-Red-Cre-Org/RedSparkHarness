import { expect, it, vi } from 'vitest'
import { HarnessError } from '@redspark/rsh-llm/native'
import { credentialKey, type CredentialKey, type CredentialRecord, type NativeCredentials } from '@redspark/rsh-credentials/native'
import { NativeHost, NativeScope, resolveInstallation, RuntimeEvents, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as invariantsPlugin } from '@redspark/rsh-invariants/native'
import { NativeAuthorizationProvider, plugin as authorizationPlugin, type NativeAuthorization } from '../src/native.ts'
import type { AuthorizationFlow, AuthorizationFrame } from '../src/types.ts'

const KEY = credentialKey('llm-pi-ai', 'openai-codex')
const OTHER = credentialKey('llm-pi-ai', 'anthropic')

it.each([
  [new Error('{"device_code":"secret-device-code","user_code":"ABCD"}'), { code: 'FLOW_FAILED' }],
  [new HarnessError('token exchange failed with HTTP 400', 'SIWC_TOKEN_EXCHANGE_FAILED'),
    { code: 'SIWC_TOKEN_EXCHANGE_FAILED', message: 'token exchange failed with HTTP 400' }],
])('exposes only curated flow failure diagnostics (%#)', async (failure, expected) => {
  const state = harness()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    state.authorization.registerFlow({
      key: KEY,
      label: 'Codex',
      methods: [{ id: 'oauth', label: 'Sign in' }],
      async run() { throw failure },
    })
    const attempt = state.authorization.begin({ key: KEY })
    const outcome = attempt.outcome.catch((error: unknown) => error)
    const frames: AuthorizationFrame[] = []
    for await (const frame of attempt.frames()) frames.push(frame)
    expect(await outcome).toBeInstanceOf(Error)
    expect(frames.at(-1)).toEqual({ type: 'settled', settlement: 'failed', ...expected })
    expect(warning.mock.calls.flat().some(value => String(value).includes('secret-device-code'))).toBe(false)
  } finally {
    warning.mockRestore()
    await state.provider.dispose()
  }
})

/** Build the Provider directly with an in-memory credentials service. */
function harness(beforeCommit?: () => Promise<void>): {
  credentials: NativeCredentials
  authorization: NativeAuthorization
  provider: NativeAuthorizationProvider
} {
  const records = new Map<CredentialKey, CredentialRecord>()
  const metadata = new Map<CredentialKey, unknown>()
  const scope = new NativeScope()
  const events = new RuntimeEvents()
  const credentials: NativeCredentials = {
    resolve: async () => undefined,
    describe: async () => ({ configured: false, writable: true }),
    set: async () => {},
    unset: async () => {},
    readRecord: async key => records.get(key),
    readMetadata: async key => metadata.get(key),
    modifyMetadata: async (key, mutate, options) => {
      options?.signal?.throwIfAborted()
      const current = metadata.get(key)
      const next = await mutate(current)
      if (next !== undefined) metadata.set(key, next)
      return metadata.get(key)
    },
    migrateRecordToMetadata: async (key, migrate, options) => {
      options?.signal?.throwIfAborted()
      const result = await migrate(metadata.get(key), records.get(key), (recordKey) => {
        const record = records.get(recordKey)
        return record === undefined ? undefined : structuredClone(record)
      })
      if (result.value !== undefined) metadata.set(key, result.value)
      if (result.retireRecord) records.delete(key)
      return result.value
    },
    describeRecord: async (key) => {
      const record = records.get(key)
      return record === undefined
        ? { configured: false, writable: true }
        : { configured: true, kind: record.kind, writable: true }
    },
    listRecords: async () => [...records].map(([key, record]) => ({ key, kind: record.kind })),
    onRecordUpdated: () => async () => {},
    modifyRecord: async (key, mutate, options) => {
      options?.signal?.throwIfAborted()
      const current = records.get(key)
      const next = await mutate(current)
      options?.signal?.throwIfAborted()
      if (next === undefined) return current
      await beforeCommit?.()
      records.set(key, next)
      provider.recordUpdated(key)
      return next
    },
    deleteRecord: async (key, options) => {
      options?.signal?.throwIfAborted()
      if (records.delete(key)) provider.recordUpdated(key)
    },
  }
  const provider = new NativeAuthorizationProvider(scope, credentials, { events })
  return { credentials, authorization: provider, provider }
}

it.each(['success', 'decline', 'removal-and-dispose'] as const)(
  'native authorization: %s', async (scenario) => {
    const state = harness()
    try {
      if (scenario === 'success') {
        state.authorization.registerFlow({
          key: KEY,
          label: 'Codex',
          methods: [{ id: 'oauth', label: 'Sign in' }],
          async run(session) {
            session.notify({ message: 'Continue in your browser' })
            await state.credentials.modifyRecord(KEY, async () => ({ kind: 'grant', payload: { token: 'saved' } }))
          },
        })
        const attempt = state.authorization.begin({ key: KEY })
        const frames: AuthorizationFrame[] = []
        for await (const frame of attempt.frames()) frames.push(frame)
        await expect(attempt.outcome).resolves.toEqual({ status: 'authorized' })
        expect(frames).toEqual([
          { type: 'notice', notice: { message: 'Continue in your browser' } },
          { type: 'settled', settlement: 'authorized' },
        ])
        expect(await state.credentials.describeRecord(KEY)).toMatchObject({ configured: true })
        return
      }

      if (scenario === 'decline') {
        state.authorization.registerFlow({
          key: KEY,
          label: 'Codex',
          methods: [{ id: 'oauth', label: 'Sign in' }],
          async run(session) { await session.prompt({ kind: 'text', message: 'Paste the code' }) },
        })
        const attempt = state.authorization.begin({ key: KEY })
        const frames = attempt.frames()[Symbol.asyncIterator]()
        const prompt = (await frames.next()).value as AuthorizationFrame
        if (prompt.type !== 'prompt') throw new Error('expected a prompt frame')
        attempt.decline(prompt.promptId)
        await expect(attempt.outcome).resolves.toEqual({ status: 'cancelled' })
        expect((await frames.next()).value).toEqual({ type: 'prompt-closed', promptId: prompt.promptId })
        expect((await frames.next()).value).toEqual({ type: 'settled', settlement: 'cancelled' })
        return
      }

      const firstStarted = Promise.withResolvers<undefined>()
      const finishFirst = Promise.withResolvers<undefined>()
      const firstRemoval = state.authorization.registerFlow({
        key: KEY,
        label: 'Codex',
        methods: [{ id: 'oauth', label: 'Sign in' }],
        async run(session) {
          firstStarted.resolve(undefined)
          await finishFirst.promise
          session.signal.throwIfAborted()
        },
      })
      const first = state.authorization.begin({ key: KEY })
      await firstStarted.promise
      let removed = false
      const removal = firstRemoval().then(() => { removed = true })
      await Promise.resolve()
      expect(removed).toBe(false)
      finishFirst.resolve(undefined)
      await removal
      await expect(first.outcome).resolves.toEqual({ status: 'cancelled' })

      const secondStarted = Promise.withResolvers<undefined>()
      const finishSecond = Promise.withResolvers<undefined>()
      state.authorization.registerFlow({
        key: OTHER,
        label: 'Anthropic',
        methods: [{ id: 'oauth', label: 'Sign in' }],
        async run(session) {
          secondStarted.resolve(undefined)
          await finishSecond.promise
          session.signal.throwIfAborted()
        },
      })
      const second = state.authorization.begin({ key: OTHER })
      await secondStarted.promise
      let disposed = false
      const disposal = state.provider.dispose().then(() => { disposed = true })
      await Promise.resolve()
      expect(disposed).toBe(false)
      finishSecond.resolve(undefined)
      await disposal
      await expect(second.outcome).resolves.toEqual({ status: 'cancelled' })
      expect(() => state.authorization.begin({ key: OTHER })).toThrow(/disposed/)
    } finally {
      await state.provider.dispose()
    }
  },
)

it.each(['drains-write', 'during-describe'] as const)(
  'native authorization cancel: %s', async (scenario) => {
    const writeStarted = Promise.withResolvers<undefined>()
    const finishWrite = Promise.withResolvers<undefined>()
    const state = harness(scenario === 'drains-write' ? async () => {
      writeStarted.resolve(undefined)
      await finishWrite.promise
    } : undefined)
    try {
      if (scenario === 'drains-write') {
        let runFinished = false
        state.authorization.registerFlow({
          key: KEY,
          label: 'Codex',
          methods: [{ id: 'oauth', label: 'Sign in' }],
          async run(session) {
            await state.credentials.modifyRecord(KEY, async () => ({ kind: 'grant', payload: { token: 'saved' } }), { signal: session.signal })
            runFinished = true
          },
        })
        const attempt = state.authorization.begin({ key: KEY })
        await writeStarted.promise
        let cancelled = false
        const cancellation = attempt.cancel().then(() => { cancelled = true })
        await Promise.resolve()
        expect(cancelled).toBe(false)
        expect(state.authorization.current(KEY)).toBe(attempt)
        finishWrite.resolve(undefined)
        await cancellation
        expect(runFinished).toBe(true)
        await expect(attempt.outcome).resolves.toEqual({ status: 'cancelled' })
        expect(await state.credentials.describeRecord(KEY)).toMatchObject({ configured: true })
        return
      }

      const describeStarted = Promise.withResolvers<undefined>()
      const finishDescribe = Promise.withResolvers<undefined>()
      const describe = state.credentials.describeRecord.bind(state.credentials)
      state.credentials.describeRecord = async (key) => {
        describeStarted.resolve(undefined)
        await finishDescribe.promise
        return describe(key)
      }
      state.authorization.registerFlow({
        key: KEY,
        label: 'Codex',
        methods: [{ id: 'oauth', label: 'Sign in' }],
        async run() {
          await state.credentials.modifyRecord(KEY, async () => ({ kind: 'grant', payload: { token: 'saved' } }))
        },
      })
      const attempt = state.authorization.begin({ key: KEY })
      await describeStarted.promise
      const cancellation = attempt.cancel()
      finishDescribe.resolve(undefined)
      await cancellation
      await expect(attempt.outcome).resolves.toEqual({ status: 'cancelled' })
      expect(await state.credentials.describeRecord(KEY)).toMatchObject({ configured: true })
    } finally {
      finishWrite.resolve(undefined)
      await state.provider.dispose()
    }
  },
)

it('refuses an unregistered key, method, duplicate flow and concurrent attempt', async () => {
  const state = harness()
  const runStarted = Promise.withResolvers<string>()
  const release = Promise.withResolvers<undefined>()
  try {
    expect(() => state.authorization.begin({ key: OTHER })).toThrow(expect.objectContaining({ code: 'NO_FLOW' }))
    const flow: AuthorizationFlow = {
      key: KEY, label: 'Codex', methods: [
        { id: 'oauth', label: 'Sign in' }, { id: 'api-key', label: 'API key' },
      ] as const,
      async run(session) {
        runStarted.resolve(session.method)
        await release.promise
        session.signal.throwIfAborted()
        await state.credentials.modifyRecord(KEY, async () => ({ kind: 'api-key', key: 'fixture-key' }))
      },
    }
    const remove = state.authorization.registerFlow(flow)
    expect(() => state.authorization.registerFlow(flow)).toThrow(expect.objectContaining({ code: 'DUPLICATE_FLOW' }))
    expect(() => state.authorization.begin({ key: KEY, method: 'missing' })).toThrow(expect.objectContaining({ code: 'UNKNOWN_METHOD' }))

    const attempt = state.authorization.begin({ key: KEY, method: 'api-key' })
    expect(await runStarted.promise).toBe('api-key')
    expect(state.authorization.describe(KEY)?.inFlight).toBe(true)
    expect(() => state.authorization.begin({ key: KEY })).toThrow(expect.objectContaining({ code: 'ALREADY_IN_FLIGHT' }))
    release.resolve(undefined)
    await expect(attempt.outcome).resolves.toEqual({ status: 'authorized' })
    expect(state.authorization.describe(KEY)?.inFlight).toBe(false)
    await remove()
    expect(state.authorization.list()).toEqual([])
  } finally {
    release.resolve(undefined)
    await state.provider.dispose()
  }
})

it('requires a fresh commit and releases an attempt cancelled before its runner starts', async () => {
  const state = harness()
  const run = vi.fn(async () => {})
  const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await state.credentials.modifyRecord(KEY, async () => ({ kind: 'api-key', key: 'earlier-key' }))
    state.authorization.registerFlow({ key: KEY, label: 'Codex', methods: [{ id: 'oauth', label: 'Sign in' }], run })
    const cancelled = state.authorization.begin({ key: KEY, signal: AbortSignal.abort() })
    await expect(cancelled.outcome).resolves.toEqual({ status: 'cancelled' })
    expect(run).not.toHaveBeenCalled()
    await expect(state.authorization.begin({ key: KEY }).outcome).rejects.toMatchObject({ code: 'NOT_COMMITTED' })
    expect(run).toHaveBeenCalledOnce()
    expect(state.authorization.current(KEY)).toBeUndefined()
  } finally {
    quiet.mockRestore()
    await state.provider.dispose()
  }
})

it('diagnoses settlement while the exact attempt still owns the key', async () => {
  const state = harness()
  const scope = new NativeScope()
  const release = Promise.withResolvers<undefined>()
  const dependencies: NativePlugin = {
    apiVersion: 1, name: 'authorization-test-credentials', targets: ['host'], requires: [], provides: ['credentials'],
    resolve: () => (context) => { context.provide('credentials', state.credentials) },
  }
  let authorization: NativeAuthorization | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'authorization-test-reader', targets: ['host'], requires: ['authorization'], provides: [],
    resolve: () => (context) => { authorization = context.require('authorization') },
  }
  const host = new NativeHost(resolveInstallation([
    ...[dependencies, invariantsPlugin, authorizationPlugin, observer].map(plugin => ({ plugin, scope, config: undefined })),
  ], 'host'))
  try {
    await host.start()
    if (authorization === undefined) throw new Error('expected the Native authorization Provider')
    authorization.registerFlow({
      key: KEY, label: 'Codex', methods: [{ id: 'oauth', label: 'Sign in' }],
      async run(session) { await release.promise; session.signal.throwIfAborted() },
    })
    const attempt = authorization.begin({ key: KEY })
    const signalSettlement = () => host.events.parallel(scope, 'authorization/settled', KEY, 'cancelled', attempt.id)
    await expect(signalSettlement()).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('still holds credential key') as unknown }) as unknown],
    })
    const cancellation = attempt.cancel()
    release.resolve(undefined)
    await cancellation
    await expect(signalSettlement()).resolves.toBeUndefined()
  } finally {
    release.resolve(undefined)
    await host.stop()
    await state.provider.dispose()
  }
})
