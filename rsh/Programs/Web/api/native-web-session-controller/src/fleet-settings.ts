/** Web and Desktop Fleet settings and reservations for a root Session's delegated tree. */
import { z } from 'zod'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution'
import type { NativeSubagentFleetPolicy } from '@redspark/rsh-native-subagent'
import type { SessionHeader, SessionId } from '@redspark/rsh-session/types'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import type { NativeSettingsScope, NativeSettingsService } from '@redspark/rsh-settings-definition/native'
import { foldSubagentDescriptor } from '@redspark/rsh-subagent-protocol/descriptor'

const identifier = z.string().min(1)
const preferences = z.strictObject({
  maxLayers: z.number().int().min(1).max(4),
  maxAgents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  allowManagement: z.boolean(),
})
const defaultPreferences = { maxLayers: 4, maxAgents: 4, allowManagement: true }
const persisted = z.strictObject({
  defaults: preferences.default(defaultPreferences),
  sessions: z.record(identifier, preferences).default({}),
  archived: z.record(identifier, identifier).default({}),
})
const requestAddress = z.strictObject({ sessionId: identifier.optional() })
const requestUpdate = requestAddress.extend({ settings: preferences.nullable() })

type FleetSettingsDocument = z.output<typeof persisted>
interface AgentSlot {
  readonly root: SessionId
  readonly parent: SessionId
  readonly continuable: boolean
}

/** Owns user preferences and reservations. One-shot work releases its slot at settlement. */
export class NativeWebFleetSettings implements NativeSubagentFleetPolicy {
  private readonly settings: NativeSettingsScope<FleetSettingsDocument>
  private readonly reserved = new Map<SessionId, AgentSlot>()
  private readonly retained = new Map<SessionId, Map<SessionId, SessionId>>()
  private readonly closing = new Set<SessionId>()
  private readonly archiving = new Set<Promise<void>>()
  private tail = Promise.resolve()

  constructor(settings: NativeSettingsService, private readonly active: Pick<NativeActiveSessionOperations, 'owners'>,
    private readonly persistence: Pick<NativeSessionPersistenceOperations, 'stat' | 'list' | 'open'>) {
    this.settings = settings.register('agent-fleet', {}, value => persisted.parse(value))
  }

  /** Release the settings owner after admitted writes finish. @returns queued writes drained. */
  async dispose(): Promise<void> {
    await Promise.allSettled(this.archiving)
    await this.tail
    this.settings.dispose()
  }

  /** Read or update Fleet preferences using a root Session scoped by the Web controller.
   * @param endpoint - read or update operation.
   * @param payload - optional root identity and proposed preferences.
   * @param authorize - verifies ownership in the selected workspace route.
   * @param signal - request cancellation before admission.
   * @returns effective preferences, optional override and current slot use.
   */
  handle(endpoint: string, payload: unknown, authorize: (id: SessionId, signal: AbortSignal) => Promise<void>, signal: AbortSignal) {
    return this.serial(async () => {
      const raw = endpoint === 'fleet/settings-update' ? requestUpdate.parse(payload) : requestAddress.parse(payload)
      const id = raw.sessionId as SessionId | undefined
      if (id !== undefined) {
        await authorize(id, signal)
        const header = await this.header(id, signal)
        if (header?.origin === 'subagent' || header === undefined) throw new Error('Fleet preferences belong to a root Session')
        await this.loadRetained(header, signal)
      }
      signal.throwIfAborted()
      if ('settings' in raw) {
        const state = this.settings.get()
        if (id === undefined) {
          if (raw.settings === null) throw new Error('Fleet defaults require a settings value')
          await this.settings.update({ defaults: raw.settings }, this.settings.revision)
        } else {
          const sessions = raw.settings === null
            ? Object.fromEntries(Object.entries(state.sessions).filter(([key]) => key !== id))
            : { ...state.sessions, [id]: raw.settings }
          await this.settings.replace({ ...state, sessions }, this.settings.revision)
        }
      }
      const state = this.settings.get()
      const override = id === undefined || !Object.hasOwn(state.sessions, id) ? undefined : state.sessions[id]
      const archived = id === undefined ? [] : Object.entries(state.archived)
        .filter(([, root]) => root === id).map(([child]) => child)
      return { defaults: state.defaults, ...(override === undefined ? {} : { override }),
        active: id === undefined ? 0 : this.used(id).size, archived }
    })
  }

  /** @inheritdoc */
  reserve(parent: SessionHeader, id: SessionId, continuable: boolean, signal: AbortSignal) {
    return this.serial(async () => {
      const { root, depth } = await this.lineage(parent, signal)
      await this.loadRetained(root, signal)
      signal.throwIfAborted()
      if (this.isClosed(parent.id)) throw new Error('This Agent has been archived')
      const settings = this.preferences(root.id)
      if (!settings.allowManagement) throw new Error('Automatic child Agent management is disabled for this Session')
      if (depth + 2 > settings.maxLayers) throw new Error(`Agent layer limit reached (${settings.maxLayers}, including the root)`)
      const used = this.used(root.id)
      if (used.has(id) || this.isClosed(id)) throw new Error('This child Agent identity is already in use')
      if (used.size >= settings.maxAgents) throw new Error(`Child Agent limit reached (${used.size}/${settings.maxAgents})`)
      const slot = { root: root.id, parent: parent.id, continuable }
      this.reserved.set(id, slot)
      return (retained: boolean): void => {
        if (this.reserved.get(id) !== slot) return
        this.reserved.delete(id)
        if (retained && slot.continuable) this.retained.get(slot.root)?.set(id, slot.parent)
      }
    })
  }

  /** @inheritdoc */
  isClosed(id: SessionId): boolean {
    return this.closing.has(id) || Object.hasOwn(this.settings.get().archived, id)
  }

  /** @inheritdoc */
  retainExisting(parent: SessionHeader, child: SessionId, signal: AbortSignal): Promise<void> {
    return this.serial(async () => {
      const { root } = await this.lineage(parent, signal)
      await this.loadRetained(root, signal)
      if (this.isClosed(child)) throw new Error('This child Agent has been archived')
      signal.throwIfAborted()
      const used = this.used(root.id)
      if (used.has(child)) return
      if (used.size >= this.preferences(root.id).maxAgents) throw new Error('No slot is available to resume this child Agent')
      this.retained.get(root.id)?.set(child, parent.id)
    })
  }

  /** @inheritdoc */
  archive(parent: SessionHeader, target: SessionId, close: () => Promise<void>, signal: AbortSignal): Promise<void> {
    const operation = this.archiveChild(parent, target, close, signal)
    this.archiving.add(operation)
    const release = (): void => { this.archiving.delete(operation) }
    void operation.then(release, release)
    return operation
  }

  private async archiveChild(parent: SessionHeader, target: SessionId, close: () => Promise<void>, signal: AbortSignal): Promise<void> {
    const root = await this.serial(async () => {
      const { root } = await this.lineage(parent, signal)
      const targetHeader = await this.header(target, signal)
      if (targetHeader?.origin !== 'subagent' || targetHeader.parentSession !== parent.id || targetHeader.cwd !== parent.cwd) {
        throw new Error('Only the direct parent can archive this child Agent')
      }
      if (!this.preferences(root.id).allowManagement) throw new Error('Automatic child Agent management is disabled for this Session')
      if (Object.hasOwn(this.settings.get().archived, target)) return undefined
      if (this.closing.has(target)) throw new Error('This child Agent is already closing')
      await this.loadRetained(root, signal)
      if ([...this.used(root.id).values()].includes(target)) throw new Error('Close this child Agent’s active children first')
      signal.throwIfAborted()
      this.closing.add(target)
      return root.id
    })
    if (root === undefined) return
    try {
      await close()
      await this.serial(async () => {
        await this.settings.update({ archived: { ...this.settings.get().archived, [target]: root } }, this.settings.revision)
        this.retained.get(root)?.delete(target)
      })
    } finally { this.closing.delete(target) }
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  private async header(id: SessionId, signal: AbortSignal): Promise<SessionHeader | undefined> {
    return this.active.owners().find(owner => owner.session.id === id)?.session.header
      ?? (await this.persistence.stat(id, { signal }))?.header
  }

  private async lineage(parent: SessionHeader, signal: AbortSignal): Promise<{ root: SessionHeader; depth: number }> {
    let root = parent
    const chain = new Set<SessionId>()
    while (root.origin === 'subagent') {
      if (this.isClosed(root.id)) throw new Error('An ancestor Agent is archived')
      if (root.parentSession === undefined || chain.has(root.id)) throw new Error('Invalid Fleet lineage')
      chain.add(root.id)
      const next = await this.header(root.parentSession, signal)
      if (next === undefined || next.cwd !== parent.cwd) throw new Error('Fleet parent Session is unavailable')
      root = next
    }
    return { root, depth: Math.max(chain.size, parent.delegationDepth ?? 0) }
  }

  private preferences(id: SessionId) {
    const state = this.settings.get()
    return Object.hasOwn(state.sessions, id) ? state.sessions[id] ?? state.defaults : state.defaults
  }

  private used(root: SessionId): Map<SessionId, SessionId> {
    const uses = new Map(this.retained.get(root))
    for (const [id, slot] of this.reserved) if (slot.root === root) uses.set(id, slot.parent)
    for (const id of uses.keys()) if (Object.hasOwn(this.settings.get().archived, id)) uses.delete(id)
    return uses
  }

  private async loadRetained(root: SessionHeader, signal: AbortSignal): Promise<void> {
    if (this.retained.has(root.id)) return
    const children = new Map<SessionId, SessionHeader[]>()
    for (const { header } of await this.persistence.list({ signal })) {
      const parent = header.parentSession
      if (header.origin !== 'subagent' || parent === undefined || header.cwd !== root.cwd) continue
      const branch = children.get(parent) ?? []
      branch.push(header)
      children.set(parent, branch)
    }
    const kept = new Map<SessionId, SessionId>()
    const found = new Set<SessionId>([root.id])
    for (const parent of found) {
      for (const child of children.get(parent) ?? []) {
        if (found.has(child.id) || this.isClosed(child.id)) continue
        found.add(child.id)
        if (await this.wasContinuable(child.id, signal)) kept.set(child.id, parent)
      }
    }
    this.retained.set(root.id, kept)
  }

  private async wasContinuable(id: SessionId, signal: AbortSignal): Promise<boolean> {
    await using handle = await this.persistence.open(id, 'read', { signal })
    let offset: number = handle.inheritedEventCount
    const pageSize = 32
    for (;;) {
      const { events } = await handle.read(offset, pageSize, { signal })
      const descriptor = foldSubagentDescriptor(events)
      if (descriptor !== undefined) return descriptor.mode === 'continuable'
      if (events.length < pageSize) return false
      offset += events.length
    }
  }
}
