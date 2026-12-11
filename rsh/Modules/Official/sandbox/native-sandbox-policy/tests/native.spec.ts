/** Explicit policy selection and Session workspace resolution. */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { Session, SessionId, SESSION_FORMAT_VERSION, type SessionEvent } from '@redspark/rsh-session/native'
import { explicitSandboxMode, NativeSandboxPolicy, resolveConfig } from '../src/index.ts'

it('rejects missing, relative and unsupported policy choices', () => {
  expect(() => resolveConfig(undefined)).toThrow('must be an object')
  expect(() => resolveConfig({ mode: 'unknown', workspaceRoot: resolve('fallback') })).toThrow('mode must be')
  expect(() => resolveConfig({ mode: 'read-only', workspaceRoot: 'relative' })).toThrow('must be an absolute path')
  expect(() => resolveConfig({ mode: 'read-only', workspaceRoot: resolve('fallback'), unknown: true })).toThrow('unsupported configuration field')
})

it('uses the Session workspace and explicit deployment fallback', () => {
  const fallback = resolve('fallback')
  const workspace = resolve('workspace')
  const policy = new NativeSandboxPolicy(resolveConfig({ mode: 'workspace-write', workspaceRoot: fallback }))
  const id = SessionId('policy-session')
  const session = Session.create(id, undefined, {
    version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: workspace, isSeeded: false, delegationDepth: 0,
  })
  expect(policy.defaultMode).toBe('workspace-write')
  expect(policy.resolve()).toMatchObject({ mode: 'workspace-write', workspaceRoot: fallback })
  expect(policy.resolve({ session })).toMatchObject({ mode: 'workspace-write', workspaceRoot: workspace })
})

it('returns only a logged sandbox mode', () => {
  const id = SessionId('logged-sandbox-mode')
  const session = Session.create(id, undefined, {
    version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: resolve('workspace'), isSeeded: false, delegationDepth: 0,
  })
  expect(explicitSandboxMode(session)).toBeUndefined()
  session.append('sandbox/mode', { mode: 'read-only' })
  session.append('sandbox/mode', { mode: 'danger-full-access' })
  expect(explicitSandboxMode(session)).toBe('danger-full-access')
})

it('fails closed when a restored log contains an invalid mode', () => {
  const valid = { type: 'sandbox/mode', seq: 0, time: 1, data: { mode: 'read-only' } }
  const invalid = { type: 'sandbox/mode', seq: 1, time: 2, data: { mode: 'unknown-mode' } }
  const events = [valid, invalid] as unknown as SessionEvent[]
  const session = Session.create(SessionId('invalid-restored-policy'), events)
  const policy = new NativeSandboxPolicy(resolveConfig({ mode: 'read-only', workspaceRoot: resolve('workspace') }))
  expect(() => policy.resolve({ session })).toThrow('sandbox/mode event 1 has an invalid mode')
  expect(() => explicitSandboxMode(session)).toThrow('sandbox/mode event 1 has an invalid mode')
})

it('keeps resolved Session policies isolated across later appends', () => {
  const workspace = resolve('workspace')
  const first = Session.create(SessionId('first-policy'))
  const second = Session.create(SessionId('second-policy'))
  const policy = new NativeSandboxPolicy(resolveConfig({ mode: 'read-only', workspaceRoot: workspace }))
  expect(policy.resolve({ session: first })).toEqual({ mode: 'read-only', workspaceRoot: workspace })
  first.append('sandbox/mode', { mode: 'workspace-write' })
  expect(policy.resolve({ session: first })).toEqual({ mode: 'workspace-write', workspaceRoot: workspace })
  expect(policy.resolve({ session: second })).toEqual({ mode: 'read-only', workspaceRoot: workspace })
  first.append('sandbox/mode', { mode: 'danger-full-access' })
  expect(policy.resolve({ session: first })).toEqual({ mode: 'danger-full-access', workspaceRoot: workspace })
})

it('binds extra roots to one live root Session and fixes its sandbox mode until release', () => {
  const extra = realpathSync.native(mkdtempSync(join(homedir(), '.dsh-writable-root-')))
  try {
    const policy = new NativeSandboxPolicy(resolveConfig({ mode: 'workspace-write', workspaceRoot: resolve('workspace') }))
    const id = SessionId('delivery-root')
    const root = Session.create(id)
    const childId = SessionId('delivery-child')
    const child = Session.create(childId, undefined, {
      version: SESSION_FORMAT_VERSION, id: childId, createdAt: 1, isSeeded: false, delegationDepth: 1,
      parentSession: id, origin: 'subagent',
    })
    const report = (): void => {}
    const release = policy.bindAdditionalWritableRoots(root, [extra], report)
    expect(policy.resolve({ session: root }).additionalWritableRoots).toEqual([extra])
    expect(policy.resolve({ session: Session.create(id) }).additionalWritableRoots).toBeUndefined()
    expect(policy.resolve({ session: child }).additionalWritableRoots).toBeUndefined()
    expect(policy.resolve().additionalWritableRoots).toBeUndefined()
    expect(policy.resolve({ session: root }).onProcessDrainFailure).toBe(report)
    expect(() => policy.bindAdditionalWritableRoots(child, [extra], report)).toThrow('root Session')
    expect(() => root.append('sandbox/mode', { mode: 'read-only' })).toThrow('cannot change sandbox mode')
    expect(() => root.append('sandbox/mode', { mode: 'danger-full-access' })).toThrow('cannot change sandbox mode')
    release()
    root.append('sandbox/mode', { mode: 'read-only' })
    expect(policy.resolve({ session: root }).additionalWritableRoots).toBeUndefined()
  } finally {
    rmSync(extra, { recursive: true, force: true })
  }
})
