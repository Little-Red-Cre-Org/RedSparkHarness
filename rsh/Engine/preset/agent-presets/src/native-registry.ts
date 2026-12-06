/** Exact standing generations with cancellation-before-drain on removal. */
import { brandString } from '@redspark/rsh-brand'
import type { NativeScope } from '@redspark/rsh-native-runtime'
import type { NativeAgentPresetOperations, NativeAgentPresetLease, NativePresetComposition,
  NativePresetGeneration, NativeResolvedAgentPreset } from './native-definition.ts'
import type { NativeAgentPresetFacts } from './selection.ts'
import type { NativePresetFolderSummary } from './native-storage.ts'
import type { NativeSettingsScope } from '@redspark/rsh-settings-definition/native'
import type { AgentPresetSettings } from './settings-namespace.ts'
import { copyNativePreset, deleteNativePreset, nativePresetDirectory, nativePresetFolder,
  NativeAgentPresetError, readNativePresetComposition, scanNativePresetFolders } from './native-storage.ts'
import type { PresetRoot } from './preset.ts'
import { PRESET_ID } from './preset.ts'
import type { NativeAgentPresetDocument } from './native-definition.ts'


/** Built-in presets that remain resolvable for saved Sessions but are not offered for a new one. */
const RETIRED_BUILT_IN_PRESETS = new Set(['minimal', 'ptc'])

/**
 * Report whether a shipped built-in stays off new-session and management rosters.
 * A saved Session still resolves the same id.
 * @param id - preset id from a standing composition or system folder.
 * @returns true for `minimal` and `ptc`.
 */
export function retiredSystemBuiltInPreset(id: string): boolean {
  return RETIRED_BUILT_IN_PRESETS.has(id)
}

/** Saved minimal and ptc defaults select standard. */
function publishedBuiltInDefault(id: string): string {
  return retiredSystemBuiltInPreset(id) ? 'standard' : id
}

interface Standing {
  readonly preset: NativeResolvedAgentPreset
  readonly controller: AbortController
  readonly leases: Set<object>
  readonly drained: PromiseWithResolvers<void>
  readonly cleanupFailures: unknown[]
  closing: boolean
  release: () => Promise<void>
}

/** Profile registry; Module unloading cancels dependent Agent epochs before releasing scoped resources. */
export class NativeAgentPresetRegistry implements NativeAgentPresetOperations {
  private readonly standings = new Map<string, Standing>()
  private readonly ownedStandings = new Set<Standing>()
  private stopped = false
  private disposal: Promise<void> | undefined

  /**
   * @param defaultPreset - fresh creation default.
   * @param scope - shared Core Provider ancestry of every standing composition.
   * @param folders - CLI-discovered preset folders.
   */
  constructor(private readonly defaultPreset: string, private readonly scope: NativeScope,
    private readonly folders: readonly NativePresetFolderSummary[] = [],
    private readonly roots: readonly PresetRoot[] = [],
    private readonly settings?: NativeSettingsScope<AgentPresetSettings>) {}

  /**
   * The selection policy one read sees.
   *
   * Both terms come from the same settings snapshot: while the picker is hidden
   * an unnamed new Session takes the deployment default even when the user
   * document still names another one, because no control reports that choice.
   * @returns whether the picker is shown and which default governs.
   */
  private policy(): { readonly enabled: boolean; readonly defaultId: string } {
    const settings = this.settings?.get()
    if (settings === undefined) return { enabled: true, defaultId: publishedBuiltInDefault(this.defaultPreset) }
    return {
      enabled: settings.modeSelectionEnabled,
      defaultId: settings.modeSelectionEnabled ? publishedBuiltInDefault(settings.default) : publishedBuiltInDefault(this.defaultPreset),
    }
  }

  /** @inheritdoc */
  register(composition: NativePresetComposition): () => Promise<void> {
    this.assertAvailable()
    if (!this.scope.contains(composition.scope)) throw new Error('agent-presets: standing scope is outside the Registry ancestry')
    if (this.standings.has(composition.id)) throw new Error(`agent-presets: duplicate standing preset ${composition.id}`)
    const preset: NativeResolvedAgentPreset = Object.freeze({ ...composition,
      generation: brandString<NativePresetGeneration>(globalThis.crypto.randomUUID()) })
    const controller = new AbortController()
    const drained = Promise.withResolvers<void>()
    const standing: Standing = { preset, controller, drained, cleanupFailures: [], leases: new Set(), closing: false, release: () => {
      if (!standing.closing) {
        standing.closing = true
        if (this.standings.get(preset.id) === standing) this.standings.delete(preset.id)
        controller.abort(new Error(`agent-presets: standing preset ${preset.id} removed`))
        if (standing.leases.size === 0) drained.resolve()
      }
      return drained.promise.then(() => {
        if (standing.cleanupFailures.length > 0) throw new AggregateError(standing.cleanupFailures,
          `agent-presets: standing preset ${preset.id} cleanup failed`)
      })
    } }
    this.standings.set(preset.id, standing)
    this.ownedStandings.add(standing)
    void drained.promise.then(() => this.ownedStandings.delete(standing))
    return standing.release
  }

  /** @inheritdoc */
  list(): readonly NativeResolvedAgentPreset[] {
    this.assertAvailable()
    const managedIds = new Set(this.folders.map(folder => folder.id))
    const presentIds = this.roots.length === 0 ? managedIds
      : new Set(scanNativePresetFolders(this.roots).map(folder => folder.id))
    return [...this.standings.values()]
      .filter(({ preset }) => !managedIds.has(preset.id) || presentIds.has(preset.id))
      .map(standing => standing.preset)
      .filter(preset => !retiredSystemBuiltInPreset(preset.id))
  }

  /** @inheritdoc */
  catalog(): {
    readonly default: string
    readonly modeSelectionEnabled: boolean
    readonly folders: readonly NativePresetFolderSummary[]
  } {
    this.assertAvailable()
    const invalid = new Map(this.folders.filter(folder => folder.status === 'invalid')
      .map(folder => [folder.id, folder.problem]))
    const folders = this.roots.length === 0 ? this.folders : scanNativePresetFolders(this.roots).map(
      ({ id, name, description, trust, status, problem }) => {
        const previousProblem = invalid.get(id)
        const unavailable = status === 'ready' && previousProblem !== undefined
        return { id, name, trust, status: unavailable ? 'invalid' as const : status,
          ...description === undefined ? {} : { description },
          ...unavailable ? { problem: previousProblem } : problem === undefined ? {} : { problem } }
      })
    const policy = this.policy()
    return { default: policy.defaultId, modeSelectionEnabled: policy.enabled, folders }
  }

  /** @inheritdoc */
  async read(id: string): Promise<NativeAgentPresetDocument> {
    this.assertAvailable()
    if (!PRESET_ID.test(id)) throw new NativeAgentPresetError('agent-preset/invalid',
      `agent-presets: preset id ${JSON.stringify(id)} must match ${String(PRESET_ID)} — the id is a directory name`,
      { agentPreset: id, reason: 'invalid preset id' })
    const folder = nativePresetFolder(this.roots, id)
    const standing = this.standings.get(id)?.preset
    // A profile composition outranks a same-id folder it shadows: the folder is
    // what the roster hides, so reporting it would describe a preset the user
    // cannot select or copy.
    if (folder !== undefined && (folder.status === 'ready' || standing === undefined)) {
      const content = await readNativePresetComposition(folder)
      const summary = this.catalog().folders.find(candidate => candidate.id === id)
      const status = summary?.status ?? folder.status
      const problem = summary?.problem ?? folder.problem
      return { id, source: folder.trust, status, name: folder.name,
        ...folder.description === undefined ? {} : { description: folder.description },
        ...content === undefined ? {} : { content },
        ...problem === undefined ? {} : { problem } }
    }
    if (standing === undefined || !this.list().some(preset => preset.id === id)) {
      const available = [...new Set([...this.list().map(preset => preset.id), ...this.catalog().folders.map(preset => preset.id)])]
      throw new NativeAgentPresetError('agent-preset/not-found',
        `agent-presets: preset ${JSON.stringify(id)} not found (available: ${available.join(', ') || 'none'})`,
        { agentPreset: id, available })
    }
    return { id, source: 'profile', status: 'ready', name: standing.name,
      ...standing.description === undefined ? {} : { description: standing.description } }
  }

  /** @inheritdoc */
  async copy(from: string, id: string, name?: string): Promise<void> {
    this.assertAvailable()
    if (PRESET_ID.test(id) && this.standings.has(id)) {
      const reason = `preset ${JSON.stringify(id)} already exists — a copy never overwrites; choose another id`
      throw new NativeAgentPresetError('agent-preset/invalid', `agent-presets: ${reason}`, { agentPreset: id, reason })
    }
    await copyNativePreset(this.roots, from, id, name)
  }

  /** @inheritdoc */
  async delete(id: string): Promise<void> {
    this.assertAvailable()
    await deleteNativePreset(this.roots, id)
  }

  /** @inheritdoc */
  directory(id: string): string {
    this.assertAvailable()
    return nativePresetDirectory(this.roots, id)
  }

  /** @inheritdoc */
  resolvePreset(request: {
    readonly fresh: boolean
    readonly facts: NativeAgentPresetFacts
    readonly preset?: string
  }): NativeResolvedAgentPreset | null {
    this.assertAvailable()
    if (request.preset !== undefined && request.facts.locked) throw new Error('agent-presets: started Session cannot select a preset')
    // While the picker is hidden the stored choice is not a choice anyone can
    // see or change, so an unnamed new Session takes the deployment default.
    const policy = this.policy()
    const id = request.preset ?? request.facts.preset ?? (request.fresh ? policy.defaultId : null)
    if (id === null) return null
    const standing = this.standings.get(id)
    // Explicit picks and fresh defaults must match the live roster; restored Sessions keep their standing.
    if (standing === undefined
      || (request.preset !== undefined || request.fresh) && !this.list().some(preset => preset.id === id)) {
      throw new Error(`agent-presets: standing preset ${id} is unavailable`)
    }
    return standing.preset
  }

  /** @inheritdoc */
  acquire(preset: NativeResolvedAgentPreset): NativeAgentPresetLease {
    this.assertAvailable()
    const standing = this.standings.get(preset.id)
    if (standing === undefined || standing.preset.generation !== preset.generation || standing.preset.scope !== preset.scope) {
      throw new Error(`agent-presets: standing generation ${preset.id} is unavailable`)
    }
    const token = {}
    standing.leases.add(token)
    let completion: Promise<void> | undefined
    return Object.freeze({ ...standing.preset, signal: standing.controller.signal,
      release: (cleanupFailure?: unknown) => completion ??= Promise.resolve().then(() => {
        if (cleanupFailure !== undefined) standing.cleanupFailures.push(cleanupFailure)
        standing.leases.delete(token)
        if (standing.closing && standing.leases.size === 0) standing.drained.resolve()
      }) })
  }

  /** Close all admissions before awaiting leased Agent cleanup. @returns shared completion. */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.stopped = true
    this.disposal = Promise.allSettled([...this.ownedStandings].map(standing => standing.release())).then((results) => {
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason as unknown)
      if (failures.length > 0) throw new AggregateError(failures, 'agent-presets: registry cleanup failed')
    })
    return this.disposal
  }

  private assertAvailable(): void {
    if (this.stopped) throw new Error('agent-presets: registry disposed')
  }
}
