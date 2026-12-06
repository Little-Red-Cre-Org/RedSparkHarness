/** Replay recorded Session streams through the Native model service. */
import { delimiter as pathDelimiter } from 'node:path'
import { type GenerateOptions, type LlmImageRequestPricing, type LlmResolvedModelInfo,
  type PreparedAdapterCall, type StreamChunk, ReasoningEffortId, resolveRetryPolicy, type ResolvedRetryPolicy } from '@redspark/rsh-llm/native'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import { loadSessionScripts, replayEntry, resolveReplayEntry, type ReplayConfig, type ReplayEntry,
  type ReplayProviderConfig } from './index.ts'

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { model: NativeModel }
}

/** Replay Provider configuration; each field defaults to its `RSH_SNAPSHOT_*` environment variable. */
export interface Config {
  /** Override the fixture path; defaults to `$RSH_SNAPSHOT_FILE`. */
  file?: string
  /** Override the sidecar path; defaults to `$RSH_SNAPSHOT_OVERRIDE`. */
  overrideFile?: string
  /** Override the child-log paths; defaults to `$RSH_SNAPSHOT_CHILD_FILES`. */
  childFiles?: string[]
  /** Sidecars aligned by index with {@link childFiles}. */
  childOverrideFiles?: string[]
  /** Optional provider metadata for resolving configured model routes. */
  providers?: ReplayProviderConfig[]
  /** Optional per-chunk pacing delay in ms. */
  paceMs?: number
}

/**
 * Resolve fixture paths from the profile and launch environment.
 * @param config - replay installation configuration.
 * @returns the fixture paths and runtime options.
 */
export function resolveReplayConfig(config: Config = {}): ReplayConfig {
  const file = config.file ?? process.env.RSH_SNAPSHOT_FILE
  if (file === undefined || file.length === 0) {
    throw new Error('llm-replay: a fixture path is required (Config.file or $RSH_SNAPSHOT_FILE)')
  }
  const overrideFile = config.overrideFile ?? process.env.RSH_SNAPSHOT_OVERRIDE
  const childEnv = process.env.RSH_SNAPSHOT_CHILD_FILES
  const childFiles = config.childFiles
    ?? (childEnv !== undefined && childEnv.length > 0 ? childEnv.split(pathDelimiter) : [])
  return {
    file,
    ...overrideFile !== undefined && overrideFile.length > 0 ? { overrideFile } : {},
    ...childFiles.length > 0 ? { childFiles } : {},
    ...config.childOverrideFiles !== undefined ? { childOverrideFiles: config.childOverrideFiles } : {},
    ...config.providers !== undefined ? { providers: config.providers } : {},
    ...config.paceMs !== undefined ? { paceMs: config.paceMs } : {},
  }
}

function validateConfiguredModels(providers: ReplayProviderConfig[] | undefined): void {
  for (const provider of providers ?? []) {
    for (const model of provider.models ?? []) {
      const modalities: unknown = model.inputModalities
      if (modalities !== undefined && (!Array.isArray(modalities)
        || !modalities.every((modality: unknown) => modality === 'text' || modality === 'image'))) {
        throw new Error(
          `llm-replay: provider "${provider.id}" model "${model.id}" inputModalities `
          + 'must be an array containing only "text" and "image"',
        )
      }
      const imageRequestTokens: unknown = model.imageRequestTokens
      if (imageRequestTokens !== undefined
        && (!Number.isSafeInteger(imageRequestTokens) || (imageRequestTokens as number) <= 0)) {
        throw new Error(
          `llm-replay: provider "${provider.id}" model "${model.id}" imageRequestTokens `
          + 'must be a positive safe integer',
        )
      }
      // A text-only route never sends visual tokens: LlmRuntime substitutes
      // its images with deterministic text before dispatch, so declared
      // visual pricing would contradict the actual request projection.
      if (imageRequestTokens !== undefined && model.inputModalities?.includes('image') !== true) {
        throw new Error(
          `llm-replay: provider "${provider.id}" model "${model.id}" imageRequestTokens `
          + 'requires inputModalities to include "image"',
        )
      }
      const systemPromptUpdate: unknown = model.systemPromptUpdate
      if (systemPromptUpdate !== undefined && systemPromptUpdate !== 'in-history') {
        throw new Error(
          `llm-replay: provider "${provider.id}" model "${model.id}" systemPromptUpdate `
          + 'must be "in-history" when present',
        )
      }
    }
  }
}


const ANONYMOUS_SESSION = '\0anon\0'

/** Native test model that assigns recorded scripts to live Sessions in first-call order. */
export class ReplayModel implements NativeModel {
  private readonly bound = new Map<string, { entries: ReplayEntry[]; cursor: number }>()
  private readonly liveSessionIds: (string | undefined)[]
  private nextScript = 0
  private readonly paceMs: number
  private readonly scripts: readonly { entries: ReplayEntry[] }[]
  private readonly providers: ReadonlyMap<string, ReplayProviderConfig>
  private readonly retries: ReadonlyMap<string, ResolvedRetryPolicy>

  /** @param config - fixture paths and model metadata. */
  constructor(config: ReplayConfig) {
    this.paceMs = config.paceMs ?? 0
    if (!Number.isInteger(this.paceMs) || this.paceMs < 0) {
      throw new Error(`llm-replay: paceMs must be a non-negative integer, got ${String(config.paceMs)}`)
    }
    validateConfiguredModels(config.providers)
    this.retries = new Map((config.providers ?? []).flatMap(provider => provider.retryPolicy === undefined
      ? []
      : [[provider.id, resolveRetryPolicy(provider.retryPolicy, `llm-replay: provider "${provider.id}" retryPolicy`)]]))
    this.scripts = loadSessionScripts(config)
    this.liveSessionIds = Array.from({ length: this.scripts.length })
    this.providers = new Map((config.providers ?? []).map(provider => [provider.id, provider]))
  }

  private stateFor(sessionId: string | undefined): { entries: ReplayEntry[]; cursor: number } {
    const key = sessionId ?? ANONYMOUS_SESSION
    const existing = this.bound.get(key)
    if (existing !== undefined) return existing
    const scriptIndex = this.nextScript
    const script = this.scripts[scriptIndex]
    if (script === undefined) {
      throw new Error('llm-replay: model call from an unrecorded session the recording does not contain')
    }
    this.nextScript += 1
    const state = { entries: script.entries, cursor: 0 }
    this.bound.set(key, state)
    if (sessionId !== undefined) this.liveSessionIds[scriptIndex] = sessionId
    return state
  }

  /** Throw with the script and cursor counts if a scenario omitted recorded calls. */
  assertConsumed(): void {
    const problems: string[] = []
    if (this.nextScript < this.scripts.length) {
      problems.push(`${this.scripts.length - this.nextScript} recorded script(s) never bound to a live session`)
    }
    for (const [key, state] of this.bound) {
      if (state.cursor < state.entries.length) {
        const who = key === ANONYMOUS_SESSION ? 'the anonymous session' : `session ${key}`
        problems.push(`${who} consumed ${state.cursor}/${state.entries.length} recorded call(s)`)
      }
    }
    if (problems.length > 0) throw new Error(`llm-replay: fixture not fully consumed: ${problems.join('; ')}`)
  }

  /** @inheritdoc */
  resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const configured = this.providers.get(provider)
    const configuredModel = configured?.models?.find(candidate => candidate.id === model)
    return Promise.resolve({
      provider,
      id: model,
      name: configuredModel?.name ?? model,
      ...configuredModel?.description === undefined ? {} : { description: configuredModel.description },
      ...configuredModel?.contextWindow === undefined ? {} : { context: { contextWindow: configuredModel.contextWindow } },
      ...configuredModel?.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: configuredModel.defaultMaxTokens },
      ...configuredModel?.reasoningEfforts === undefined ? {} : {
        reasoning: {
          efforts: configuredModel.reasoningEfforts.map(id => ({ id: ReasoningEffortId(id), name: id })),
          ...configuredModel.defaultReasoningEffort === undefined ? {} : {
            defaultEffort: ReasoningEffortId(configuredModel.defaultReasoningEffort),
          },
        },
      },
      ...configuredModel?.inputModalities === undefined
        ? {}
        : { inputModalities: [...configuredModel.inputModalities] },
      // A recorded route can declare in-history prompt updates; the loop reads it per step.
      ...configuredModel?.systemPromptUpdate === undefined
        ? {}
        : { systemPromptUpdate: configuredModel.systemPromptUpdate },
    })
  }

  /** @inheritdoc */
  async prepareCall(provider: string, model: string): Promise<PreparedAdapterCall> {
    return {
      model: await this.resolveModel(provider, model),
      supportsOutputTokenLimit: () => Promise.resolve(true),
      stream: options => this.stream(options),
    }
  }

  /** @inheritdoc */
  retryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    return this.retries.get(provider)
  }

  /** @inheritdoc */
  imageRequestPricing(provider: string, model: string): LlmImageRequestPricing | undefined {
    const visualTokens = this.providers.get(provider)?.models?.find(candidate => candidate.id === model)?.imageRequestTokens
    if (visualTokens === undefined) return undefined
    return {
      priceImages: images => images.map(ref => ({
        visualTokens,
        text: `<${ref.mediaType}> image, ${ref.width}x${ref.height} px, ${ref.bytes} bytes`,
      })),
    }
  }

  /** @inheritdoc */
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const state = this.stateFor(options.sessionId)
    const raw = state.entries[state.cursor]
    if (raw === undefined) {
      throw new Error(`llm-replay: session ${String(options.sessionId)} exhausted its ${state.entries.length} scripted entr(ies)`)
    }
    state.cursor += 1
    yield* replayEntry(resolveReplayEntry(raw, options.messages, this.liveSessionIds), options.signal, this.paceMs)
  }
}

/** Replay Provider selected explicitly by a Native test profile. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-llm-replay', targets: ['host'],
  requires: [], provides: ['model'],
  resolve(input) {
    const config = resolveReplayConfig(input as Config | undefined)
    return (context) => { context.provide('model', new ReplayModel(config)) }
  },
}
