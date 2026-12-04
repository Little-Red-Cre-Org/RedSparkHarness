/** Native permission seeding, exact owner admission, atomic policy replacement and command dispatch. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type InstallationRequest, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeActiveSessionRegistry, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { plugin as commandsPlugin } from '@redspark/rsh-commands/native'
import { plugin as approvalPlugin } from '@redspark/rsh-native-approval'
import { plugin as sandboxPlugin } from '@redspark/rsh-native-sandbox-policy'
import { plugin as invariantsPlugin } from '@redspark/rsh-invariants/native'
import { Session, SessionId, type SessionAppendInput } from '@redspark/rsh-session/native'
import { plugin } from '../src/native.ts'
import { registerInvariant } from '../src/invariant.ts'

const signal = new AbortController().signal

const hosts: NativeHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

async function fixture(options: { mode?: string; policy?: string; preexisting?: readonly SessionAppendInput[] } = {}) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const active = new NativeActiveSessionRegistry(agents)
  let permissions: NativeServices['permissionPresets'] | undefined
  let commands: NativeServices['commands'] | undefined
  let installDiagnostics: (() => Promise<() => Promise<void>>) | undefined
  let nextId = 0
  function session(events: readonly SessionAppendInput[] = [], invocation: 'root' | 'delegated' = 'root') {
    const id = SessionId(`permission-${++nextId}`)
    const log = Session.create(id)
    log.appendBatch(events)
    const agent = { id: NativeAgentId(id), scope }
    agents.register(agent)
    const flush = vi.fn(async () => {})
    const owner = {
      agent, session: log, invocation, writerAvailable: true,
      readEvents: async () => log.snapshotEvents(),
      append: log.append.bind(log), appendBatch: log.appendBatch.bind(log), flush,
    } as unknown as NativeActiveSessionOwner
    return { owner, log, flush, attach: () => active.register(owner) }
  }
  const registry: NativePlugin = {
    apiVersion: 1, name: 'permission-fixture-owners', targets: ['host'], requires: [], provides: ['agents', 'activeSessions'],
    resolve: () => (context) => {
      context.provide('agents', agents)
      context.provide('activeSessions', active)
      context.own(async () => { await active.dispose(); await agents.dispose() })
    },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'permission-fixture-capture', targets: ['host'], requires: ['permissionPresets', 'commands', 'invariants'], provides: [],
    resolve: () => (context) => {
      permissions = context.require('permissionPresets')
      commands = context.require('commands')
      installDiagnostics = () => registerInvariant(context.require('invariants'), active, context.require('permissionPresets'))
    },
  }
  const installation: InstallationRequest[] = [
    { plugin: registry, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
    { plugin: commandsPlugin, scope, config: undefined },
    { plugin: approvalPlugin, scope, config: { policy: options.policy ?? 'ask' } },
    { plugin: sandboxPlugin, scope, config: { mode: options.mode ?? 'workspace-write', workspaceRoot: process.cwd() } },
    { plugin: invariantsPlugin, scope, config: { enabled: true } },
    { plugin, scope, config: undefined },
  ]
  const preexisting = options.preexisting === undefined ? undefined : session(options.preexisting)
  await preexisting?.attach()
  const host = new NativeHost(resolveInstallation(installation, 'host'))
  hosts.push(host)
  await host.start()
  if (permissions === undefined || commands === undefined || installDiagnostics === undefined) {
    throw new Error('missing Native permission fixture services')
  }
  return { active, permissions, commands, installDiagnostics, session, preexisting }
}

describe('Native permission presets', () => {
  it('seeds a fresh Session and snapshots its standing permission facts as a unit', async () => {
    const state = await fixture()
    const live = state.session()
    await live.attach()
    expect(live.log.snapshotEvents()).toMatchObject([
      { type: 'permission/preset', data: { preset: 'workspace-write' } },
      { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
      { type: 'approval/policy', data: { policy: 'ask' } },
    ])
    expect(live.flush).toHaveBeenCalledOnce()
  })

  it('seeds already active owners without changing previously logged facts', async () => {
    const state = await fixture({ preexisting: [{ type: 'sandbox/mode', data: { mode: 'workspace-write' } }] })
    expect(state.preexisting?.log.snapshotEvents().map(e => e.type)).toEqual(['sandbox/mode', 'permission/preset', 'approval/policy'])
  })

  it('keeps a released preset id and fills missing controls without reapplying the table', async () => {
    const state = await fixture({ mode: 'danger-full-access', policy: 'never' })
    const live = state.session([
      { type: 'permission/preset', data: { preset: 'historical-profile' } },
      { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
    ])
    await live.attach()
    expect(live.log.snapshotEvents()).toMatchObject([
      { type: 'permission/preset', data: { preset: 'historical-profile' } },
      { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
      { type: 'approval/policy', data: { policy: 'never' } },
    ])
    expect(await state.permissions.controls(live.owner, signal)).toMatchObject({
      currentValue: 'custom', options: expect.arrayContaining([{ value: 'custom', name: 'Custom',
        description: 'Current sandbox and approval settings do not match a preset.' }]) as unknown,
    })
  })

  it('rejects invalid preset ids and releases a failed atomic write without changing the effective policy', async () => {
    const state = await fixture()
    const live = state.session()
    await live.attach()
    const before = live.log.snapshotEvents()
    expect(() => state.permissions.resolve('toString')).toThrow(/unknown native preset/)
    const remove = live.log.onBeforeAppend((event) => {
      if (event.type === 'approval/policy') throw new Error('policy veto')
    })
    await expect(state.permissions.apply(live.owner, 'danger-full-access', signal)).rejects.toThrow('policy veto')
    expect(live.log.snapshotEvents()).toEqual(before)
    remove()
    await state.permissions.apply(live.owner, 'danger-full-access', signal)
    expect(await state.permissions.controls(live.owner, signal)).toMatchObject({ currentValue: 'danger-full-access' })
    const after = live.log.snapshotEvents()
    await state.permissions.apply(live.owner, 'danger-full-access', signal)
    expect(live.log.snapshotEvents()).toEqual(after)
  })

  it('runs /permission through the shared Native command and Session writer', async () => {
    const state = await fixture()
    const { owner, log, attach } = state.session()
    await attach()
    const dispatch = (line: string) => state.commands.dispatch({
      line, agent: owner.agent, session: owner.session, signal, attachments: [],
    })
    await expect(dispatch('/permission')).resolves.toMatchObject({ result: { kind: 'success', text: expect.stringContaining('workspace-write') as unknown } })
    await expect(dispatch('/permission toString')).resolves.toMatchObject({ result: { kind: 'error' } })
    await expect(dispatch('/permission danger-full-access')).resolves.toMatchObject({ result: { kind: 'success', text: 'preset danger-full-access' } })
    expect(log.snapshotEvents().slice(-5).map(event => event.type)).toEqual([
      'command/run', 'permission/preset', 'sandbox/mode', 'approval/policy', 'command/done',
    ])
  })

  it('guards new preset choices while accepting a historical configuration id', async () => {
    const state = await fixture()
    const live = state.session([{ type: 'permission/preset', data: { preset: 'old-default' } }])
    const detach = await live.attach()
    const release = await state.installDiagnostics()
    expect(() => live.log.append('permission/preset', { preset: 'custom' })).toThrow(/selectable preset id/)
    expect(() => live.log.append('permission/preset', { preset: 'old-default' })).toThrow(/unknown preset/)
    expect(() => live.log.append('permission/preset', { preset: 'workspace-write' })).not.toThrow()
    await detach()
    expect(() => live.log.append('permission/preset', { preset: 'old-default' })).not.toThrow()
    await release()
  })

  it('does not seed or change the permissions of a delegated Session owner', async () => {
    const state = await fixture()
    const live = state.session([], 'delegated')
    await live.attach()
    expect(live.log.snapshotEvents()).toEqual([])
    await expect(state.permissions.apply(live.owner, 'danger-full-access', signal)).rejects.toThrow('exact writable root owner')
  })
})
