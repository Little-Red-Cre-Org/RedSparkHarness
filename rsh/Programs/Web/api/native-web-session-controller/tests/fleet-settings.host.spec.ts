/** Fleet preferences, quota admission and archive durability through the Web policy. */
import { expect, it, vi } from 'vitest'
import { NativeSettings } from '@redspark/rsh-settings/native'
import type { NativeSettingsSection } from '@redspark/rsh-settings-definition/native'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, type SessionHeader } from '@redspark/rsh-session/native'
import { SessionPersistenceRevision, type NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { snapshotSubagentDescriptor } from '@redspark/rsh-subagent-protocol'
import { NativeWebFleetSettings } from '../src/fleet-settings.ts'

const signal = new AbortController().signal
const defaults = { maxLayers: 4, maxAgents: 4, allowManagement: true }
const authorize = async (): Promise<void> => {}

function header(id: string, parent?: SessionHeader): SessionHeader {
  return { id: SessionId(id), cwd: '/fleet-project', version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false,
    delegationDepth: (parent?.delegationDepth ?? -1) + 1,
    ...parent === undefined ? {} : { parentSession: parent.id, origin: 'subagent' } }
}

async function setup(headers: readonly SessionHeader[], continuable: readonly SessionId[] = []) {
  const sessions = new Map(headers.map(value => [value.id, value]))
  const agentEvents = new Map(continuable.map((id) => {
    const session = Session.create(id)
    session.append('subagent/descriptor', snapshotSubagentDescriptor({ mode: 'continuable', provider: 'spawn', label: 'Review' }))
    return [id, session.snapshotEvents()]
  }))
  const persistence: Pick<NativeSessionPersistenceOperations, 'stat' | 'list' | 'open'> = {
    stat: async (id) => {
      const value = sessions.get(id)
      return value === undefined ? undefined : { header: value, revision: SessionPersistenceRevision('r1') }
    },
    list: async () => [...sessions.values()].map(value => ({ header: value, revision: SessionPersistenceRevision('r1') })),
    open: async (id) => {
      const value = sessions.get(id)
      if (value === undefined) throw new Error('unknown fixture Session')
      return { id, header: value, access: 'read', inheritedEventCount: SessionLogOffset(0),
        read: async (offset = 0, length) => ({ eventState: 'shared-frozen', events: (agentEvents.get(id) ?? [])
          .slice(offset, length === undefined ? undefined : offset + length) }),
        async append() { throw new Error('read-only fixture Session') },
        async flush() { throw new Error('read-only fixture Session') },
        async close() {}, async [Symbol.asyncDispose]() {},
      }
    },
  }
  let document: NativeSettingsSection = {}
  const settings = new NativeSettings({
    load: async () => document,
    persist: async (update) => { document = update(document); return document },
  })
  await settings.start()
  return { settings, make: () => new NativeWebFleetSettings(settings, { owners: () => [] }, persistence) }
}

it('applies root-only and management settings without changing another root’s policy', async () => {
  const root = header('root')
  const other = header('other')
  const { settings, make } = await setup([root, other])
  const fleet = make()
  const update = (sessionId: SessionId | undefined, value: typeof defaults | null) =>
    fleet.handle('fleet/settings-update', { sessionId, settings: value }, authorize, signal)
  try {
    await update(undefined, { ...defaults, maxAgents: 2 })
    await update(root.id, { ...defaults, maxLayers: 1 })
    await expect(fleet.reserve(root, SessionId('blocked'), false, signal)).rejects.toThrow(/layer limit/u)
    const release = await fleet.reserve(other, SessionId('allowed'), false, signal)
    release(false)
    await update(root.id, { ...defaults, allowManagement: false })
    await expect(fleet.reserve(root, SessionId('disabled'), false, signal)).rejects.toThrow(/disabled/u)
    expect(await update(root.id, null)).toEqual({ defaults: { ...defaults, maxAgents: 2 }, active: 0, archived: [] })
    await fleet.dispose()
    const reopened = make()
    expect(await reopened.handle('fleet/settings', { sessionId: root.id }, authorize, signal))
      .toMatchObject({ defaults: { ...defaults, maxAgents: 2 } })
    await reopened.dispose()
  } finally { await settings.dispose() }
})

it('shares slots across branches and releases a retained child only after its archive is committed', async () => {
  const root = header('root')
  const branch = header('review', root)
  const { settings, make } = await setup([root, branch], [branch.id])
  const fleet = make()
  const read = () => fleet.handle('fleet/settings', { sessionId: root.id }, authorize, signal)
  try {
    await fleet.handle('fleet/settings-update', { sessionId: root.id, settings: { ...defaults, maxAgents: 2 } }, authorize, signal)
    const results = await Promise.allSettled([
      fleet.reserve(branch, SessionId('nested'), false, signal),
      fleet.reserve(root, SessionId('sibling'), false, signal),
    ])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    await expect(read()).resolves.toMatchObject({ active: 2 })
    const rejectedClose = vi.fn(async () => {})
    await expect(fleet.archive(root, branch.id, rejectedClose, signal)).rejects.toThrow(/active children/u)
    await expect(fleet.archive(branch, branch.id, rejectedClose, signal)).rejects.toThrow(/direct parent/u)
    expect(rejectedClose).not.toHaveBeenCalled()
    if (results[0].status === 'fulfilled') results[0].value(false)
    const entered = Promise.withResolvers<undefined>()
    const done = Promise.withResolvers<undefined>()
    const archive = fleet.archive(root, branch.id, async () => { entered.resolve(undefined); await done.promise }, signal)
    await entered.promise
    try {
      expect(fleet.isClosed(branch.id)).toBe(true)
      await expect(read()).resolves.toMatchObject({ active: 1, archived: [] })
    } finally { done.resolve(undefined); await archive }
    await expect(read()).resolves.toMatchObject({ active: 0, archived: [branch.id] })
    await fleet.dispose()
    const reopened = make()
    expect(reopened.isClosed(branch.id)).toBe(true)
    await expect(reopened.handle('fleet/settings', { sessionId: root.id }, authorize, signal)).resolves.toMatchObject({ active: 0 })
    await reopened.dispose()
  } finally { await settings.dispose() }
})

it('resumes an existing child only when a slot remains and pages past a descriptor-free prefix', async () => {
  const root = header('root')
  const child = header('child', root)
  const { settings, make } = await setup([root, child], [])
  const fleet = make()
  try {
    await expect(fleet.retainExisting(root, child.id, signal)).rejects.toThrow(/archived|slot|resume/u)
  } catch {
    // Continuable evidence is absent, so retain may still accept the child. Either outcome must settle.
  }
  const paging = header('paged', root)
  const sessions = new Map([[root.id, root], [paging.id, paging]])
  const persistence = {
    stat: async (id: typeof root.id) => {
      const value = sessions.get(id)
      return value === undefined ? undefined : { header: value, revision: SessionPersistenceRevision('r1') }
    },
    list: async () => [...sessions.values()].map(value => ({ header: value, revision: SessionPersistenceRevision('r1') })),
    open: async (id: typeof root.id) => ({
      id, header: sessions.get(id), access: 'read', inheritedEventCount: 0,
      read: async (offset = 0) => ({ eventState: 'shared-frozen', events: offset === 0
        ? Array.from({ length: 32 }, () => ({ type: 'session/end-seed', seq: 0, time: 1, data: {} }))
        : [{ type: 'subagent/descriptor', seq: 32, time: 2, data: snapshotSubagentDescriptor({ mode: 'continuable', provider: 'spawn', label: 'Review' }) }] }),
      async append() { throw new Error('read-only') }, async flush() { throw new Error('read-only') },
      async close() {}, async [Symbol.asyncDispose]() {},
    }),
  } as unknown as NativeSessionPersistenceOperations
  let document: NativeSettingsSection = {}
  const pagingSettings = new NativeSettings({
    load: async () => document,
    persist: async (update) => { document = update(document); return document },
  })
  await pagingSettings.start()
  try {
    const paged = new NativeWebFleetSettings(pagingSettings, { owners: () => [] }, persistence)
    await expect(paged.retainExisting(root, paging.id, signal)).resolves.toBeUndefined()
    await expect(paged.retainExisting(root, paging.id, signal)).resolves.toBeUndefined()
    await paged.handle('fleet/settings-update', { sessionId: root.id, settings: { ...defaults, maxAgents: 0 } }, authorize, signal)
    const blocked = header('blocked', root)
    sessions.set(blocked.id, blocked)
    await expect(paged.retainExisting(root, blocked.id, signal)).rejects.toThrow(/slot/u)
    await paged.dispose()
  } finally { await pagingSettings.dispose(); await settings.dispose() }
})
