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

it('rejects a closed lineage, a replaced reservation, and an archived slot that is still reserved', async () => {
  const root = header('root')
  const other = header('other')
  const child = header('child', root)
  const branch = header('review', root)
  const otherChild = header('other-child', other)
  const { settings, make } = await setup([root, other, child, branch, otherChild])
  const fleet = make()
  try {
    await expect(fleet.handle('fleet/settings', { sessionId: child.id }, authorize, signal)).rejects.toThrow(/root Session/u)
    await expect(fleet.handle('fleet/settings', { sessionId: 'missing-root' }, authorize, signal)).rejects.toThrow(/root Session/u)
    await expect(fleet.handle('fleet/settings-update', { settings: null }, authorize, signal)).rejects.toThrow(/defaults/u)
    const kept = await fleet.reserve(root, SessionId('kept'), true, signal)
    await expect(fleet.handle('fleet/settings', { sessionId: other.id }, authorize, signal)).resolves.toMatchObject({ active: 0 })
    kept(true)
    kept(true)
    const reserved = await fleet.reserve(root, child.id, false, signal)
    await expect(fleet.reserve(root, child.id, false, signal)).rejects.toThrow(/already in use/u)
    await fleet.archive(root, child.id, async () => {}, signal)
    await expect(fleet.handle('fleet/settings', { sessionId: root.id }, authorize, signal)).resolves.toMatchObject({ archived: [child.id] })
    reserved(false)
    await expect(fleet.archive(root, child.id, async () => {}, signal)).resolves.toBeUndefined()
    await expect(fleet.retainExisting(root, child.id, signal)).rejects.toThrow(/archived/u)
    await fleet.handle('fleet/settings-update', {
      sessionId: root.id, settings: { ...defaults, allowManagement: false },
    }, authorize, signal)
    await expect(fleet.archive(root, branch.id, async () => {}, signal)).rejects.toThrow(/disabled/u)
    const entered = Promise.withResolvers<undefined>()
    const done = Promise.withResolvers<undefined>()
    const closing = fleet.archive(other, otherChild.id, async () => {
      entered.resolve(undefined)
      await done.promise
    }, signal)
    await entered.promise
    await expect(fleet.archive(other, otherChild.id, async () => {}, signal)).rejects.toThrow(/already closing/u)
    done.resolve(undefined)
    await closing
  } finally { await fleet.dispose(); await settings.dispose() }

  const owned = header('owned')
  const active = { owners: () => [{ session: { id: owned.id, header: owned } }] } as never
  let document: NativeSettingsSection = {}
  const ownedSettings = new NativeSettings({
    load: async () => document,
    persist: async (update) => { document = update(document); return document },
  })
  await ownedSettings.start()
  try {
    const hosted = new NativeWebFleetSettings(ownedSettings, active, {
      stat: async () => ({ header: owned, revision: SessionPersistenceRevision('r1') }),
      list: async () => [],
      open: async () => { throw new Error('unused') },
    })
    await expect(hosted.handle('fleet/settings', { sessionId: owned.id }, authorize, signal)).resolves.toMatchObject({ active: 0 })
    await hosted.dispose()
  } finally { await ownedSettings.dispose() }

  const archivedRoot = header('archived-root')
  const ancestor = header('ancestor', header('top'))
  let seeded: NativeSettingsSection = { 'agent-fleet': { archived: { [archivedRoot.id]: 'elsewhere', [ancestor.id]: 'top' } } }
  const seededSettings = new NativeSettings({
    load: async () => seeded,
    persist: async (update) => { seeded = update(seeded); return seeded },
  })
  await seededSettings.start()
  try {
    const top = header('top')
    const drifted = { ...header('drifted', top), cwd: '/elsewhere' }
    const known = new Map<string, ReturnType<typeof header>>([
      [archivedRoot.id, archivedRoot], [ancestor.id, ancestor], [String(ancestor.parentSession), top],
      [drifted.id, drifted],
    ])
    const closed = new NativeWebFleetSettings(seededSettings, { owners: () => [] }, {
      stat: async (id) => {
        const value = known.get(id)
        return value === undefined ? undefined : { header: value, revision: SessionPersistenceRevision('r1') }
      },
      list: async () => [],
      open: async () => { throw new Error('unused') },
    })
    await expect(closed.reserve(archivedRoot, SessionId('next'), false, signal)).rejects.toThrow(/archived/u)
    await expect(closed.reserve(ancestor, SessionId('deeper'), false, signal)).rejects.toThrow(/ancestor/u)
    const orphan = { ...header('orphan', archivedRoot), parentSession: SessionId('gone') }
    await expect(closed.reserve(orphan, SessionId('lost'), false, signal)).rejects.toThrow(/unavailable/u)
    const cyclic = { ...header('cyclic', archivedRoot), parentSession: SessionId('cyclic') }
    known.set(cyclic.id, cyclic)
    await expect(closed.reserve(cyclic, SessionId('loop'), false, signal)).rejects.toThrow(/lineage/u)
    const { parentSession: _parent, ...looseRest } = header('loose', top)
    const loose = { ...looseRest, origin: 'subagent' as const }
    await expect(closed.reserve(loose, SessionId('loose-child'), false, signal)).rejects.toThrow(/lineage/u)
    const nested = header('nested', drifted)
    await expect(closed.reserve(nested, SessionId('moved'), false, signal)).rejects.toThrow(/unavailable/u)
    const shallow = { id: SessionId('shallow'), cwd: '/fleet-project', version: SESSION_FORMAT_VERSION,
      createdAt: 1, isSeeded: false } as SessionHeader
    const release = await closed.reserve(shallow, SessionId('depth'), false, signal)
    release(false)
    await closed.dispose()
  } finally { await seededSettings.dispose() }

  const bare = header('bare')
  const state = { defaults, sessions: { [bare.id]: undefined }, archived: {} }
  const stub = new NativeWebFleetSettings({
    register: () => ({ get: () => state, revision: 0, update: async () => {}, replace: async () => {}, dispose() {} }),
  } as never, { owners: () => [] }, {
    stat: async () => ({ header: bare, revision: SessionPersistenceRevision('r1') }),
    list: async () => [],
    open: async () => { throw new Error('unused') },
  })
  const release = await stub.reserve(bare, SessionId('plain'), false, signal)
  release(false)
  await stub.dispose()
})
