/** Web Fleet routes admit a root in the selected workspace and reject the others. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution'
import { SESSION_FORMAT_VERSION, SessionId } from '@redspark/rsh-session/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { LocalFileSystemBackend, resolveLocalFilesystemConfig } from '@redspark/rsh-fs-local/backend'
import { NativeWebSessionService, plugin, resolveNativeWebSessionConfig, type NativeWebSelectionProviders } from '../src/native.ts'
import type { NativeContext } from '@redspark/rsh-native-runtime'

const rootId = SessionId('fleet-root')
const header = { id: rootId, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false, cwd: '/work' }

function service(selections: NativeWebSelectionProviders, owners: unknown[] = []) {
  const active = {
    owners: () => owners,
    onAttached: () => async () => {},
    onDetached: () => async () => {},
  } as unknown as NativeActiveSessionOperations
  const executor = {
    dispose: async () => undefined,
    rootExecution: {
      capture: () => ({ id: 'route-1' }),
      resolve: () => ({ id: 'route-1', workspaceId: 'ws-1', configuration: { cwd: '/work' } }),
      workspaceRoutes: () => [{ id: 'route-1', workspaceId: 'ws-1' }],
      selectWorkspace: async () => ({ id: 'route-1' }),
    },
  } as unknown as NativeHeadlessApplication
  return new NativeWebSessionService(executor, { stat: async () => ({ header }) } as unknown as NativeSessionPersistenceOperations,
    active, resolveNativeWebSessionConfig({ cwd: '/work', provider: 'fixture', model: 'fixture', systemPrompt: 'Answer.',
      maxSteps: 1, builtinTools: false, maxPendingRequests: 4, maxHistoryEvents: 10, maxPromptChars: 100,
      maxFollowBufferBytes: 1024, maxFollowers: 1, maxPendingHumanRequests: 1 }), new AbortController().signal, selections)
}

it('rejects Fleet settings when the profile has no Fleet authority', async () => {
  const host = service({})
  await expect(host.handle('fleet/settings', { sessionId: rootId }, new AbortController().signal)).resolves.toMatchObject({
    ok: false, error: { message: 'Fleet settings are unavailable in this profile' },
  })
  await host.close()
})

it('admits a workspace root and a live root, and rejects a session outside both', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-fleet-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const fs = new LocalFileSystemBackend(resolveLocalFilesystemConfig({ cwd: dir }))
  onTestFinished(() => fs.close())
  const calls: string[] = []
  const fleet = {
    handle: async (
      _endpoint: string, _payload: unknown, authorize: (id: typeof rootId, signal: AbortSignal) => Promise<void>,
      signal: AbortSignal,
    ) => {
      await authorize(rootId, signal)
      calls.push('authorized')
      return { active: 0 }
    },
  }
  const outside = service({ fleet } as unknown as NativeWebSelectionProviders)
  onTestFinished(() => outside.close())
  await expect(outside.handle('fleet/settings', { sessionId: rootId }, new AbortController().signal)).resolves.toMatchObject({
    ok: false, error: { message: 'Fleet Session is outside the selected Workspace' },
  })
  const owner = service({ fleet } as unknown as NativeWebSelectionProviders, [{
    session: { id: rootId, header }, invocation: 'root', onEvent: () => () => {},
  }])
  onTestFinished(() => owner.close())
  await expect(owner.handle('fleet/settings', { sessionId: rootId }, new AbortController().signal)).resolves.toMatchObject({
    ok: true, value: { active: 0 },
  })
  const workspace = service({
    fleet,
    workspaceRegistry: { archivedSessionIds: [], list: () => [{ id: 'ws-1', path: dir, sessionIds: [rootId] }] },
  } as unknown as NativeWebSelectionProviders)
  onTestFinished(() => workspace.close())
  await expect(workspace.handle('fleet/settings', { sessionId: rootId }, new AbortController().signal)).resolves.toMatchObject({
    ok: true, value: { active: 0 },
  })
  expect(calls).toEqual(['authorized', 'authorized'])
})

it('leaves Fleet unwired when the profile has no settings or spawn policy', async () => {
  const disposers: (() => Promise<void>)[] = []
  const context = {
    signal: new AbortController().signal,
    optional: () => undefined,
    require: (name: string) => {
      if (name === 'workspaceRegistry') return { archivedSessionIds: [], list: () => [] }
      if (name === 'sessionExecution') throw new Error('stop-after-fleet')
      throw new Error(`unexpected ${name}`)
    },
    own: (dispose: () => void) => { disposers.push(async () => { dispose() }) },
    effect: (dispose: () => Promise<void>) => { disposers.push(dispose) },
  } as unknown as NativeContext
  await expect(Promise.resolve().then(() => plugin.resolve({
    cwd: '/work', provider: 'fixture', model: 'fixture', systemPrompt: 'Answer.', maxSteps: 1, builtinTools: false,
    maxPendingRequests: 1, maxHistoryEvents: 10, maxPromptChars: 100, maxFollowBufferBytes: 1000, maxFollowers: 1,
    maxPendingHumanRequests: 1,
  })(context))).rejects.toThrow('stop-after-fleet')
  await Promise.all(disposers.map(dispose => dispose()))
})
