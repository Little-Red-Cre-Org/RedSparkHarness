/** Authenticated browser Session operations using the selected native execution authority. */
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { constants as fsConstants } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { open, opendir, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { isAbsolute, posix, relative, resolve, sep, win32 } from 'node:path'
import type { FileHandle } from 'node:fs/promises'
import { TextDecoder } from 'node:util'
import { brandString } from '@redspark/rsh-brand'
import schemastery from '@redspark/schemastery'
import { z } from 'zod'
import { NativeSessionFeed } from './follow.ts'
import { inspectNativeContext, nativeContextDetail } from './context-insight.ts'
import type { LlmTokenPrices } from '@redspark/rsh-llm/native'
import { NATIVE_CONTEXT_OVERVIEW_PAGE, type NativeContextSummary } from '@redspark/rsh-client-native-session/list-types'
import type { NativePendingSubmission, NativeSubmissionAcknowledgement, NativeSubmissionEditResult, NativeSubmissionPromotionResult,
  NativeSubmissionsSnapshot, NativeSubmissionRequestId } from '@redspark/rsh-client-native-session/follow-types'
import type { Branded } from '@redspark/rsh-brand'
import type { NativePlugin, NativePluginInventory } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-native-agent/native'
import { foldNativeInboxEvent } from '@redspark/rsh-native-agent/inbox'
import type { NativeInboxState } from '@redspark/rsh-native-agent/inbox'
import type {} from '@redspark/rsh-native-model-execution/native'
import type {} from '@redspark/rsh-native-session-execution/native'
import type {} from '@redspark/rsh-llm-pi-ai/native'
import type {} from '@redspark/rsh-authorization/native'
import { readNativeSessionHistory } from '@redspark/rsh-native-session-execution/read-history'
import type { NativeSubagentOperations } from '@redspark/rsh-native-subagent/native'
import { NativeWebFleetSettings } from './fleet-settings.ts'
import { registerWebFleetTools } from './fleet-controls.ts'
import { foldScheduleEvents, ScheduleLogError } from '@redspark/rsh-schedule/domain'
import { foldSessionTitle } from '@redspark/rsh-session-title/native'
import type { NativeSessionTitles } from '@redspark/rsh-session-title/native'
import { createNativeHeadlessApplication, resolveNativeHeadlessConfig, type Config as TurnConfig,
  type NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import { NativeConnectionRequestOwner, type ConnectionRpcResult } from '@redspark/rsh-client-connection/native-host'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import type { NativeStagedFileBlock, NativeStagedFileReceiptId } from '@redspark/rsh-native-session-execution'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import type { SessionEvent, SessionHeader } from '@redspark/rsh-session/types'
import { SessionId } from '@redspark/rsh-session/native'
import { SessionLogOffset, SessionSeq } from '@redspark/rsh-session/types'
import type { WorkspaceId } from '@redspark/rsh-workspace-definition'
import type { WorkspaceRegistry } from '@redspark/rsh-workspace-definition'
import type {} from '@redspark/rsh-workspace/native'
import type { NativeModelDirectory } from '@redspark/rsh-native-model-execution/model-directory'
import type { ModelSelection } from '@redspark/rsh-native-model-execution/model-selection'
import type { NativeModelSelectionOperations } from '@redspark/rsh-native-model-selection/native'
import type { NativeAgentPresetOperations } from '@redspark/rsh-agent-presets/native'
import { NativeAgentPresetError, retiredSystemBuiltInPreset } from '@redspark/rsh-agent-presets/native'
import { foldNativeAgentPresetFacts } from '@redspark/rsh-agent-presets/selection'
import type { NativePermissionPresetOperations } from '@redspark/rsh-permission-presets/native-definition'
import type { NativePlanMode } from '@redspark/rsh-plan-mode/native'
import type { NativeRootRouteId } from '@redspark/rsh-native-session-execution/root-route'
import type { NativeAgent, NativeAgentExecution } from '@redspark/rsh-native-agent'
import { createUserMessage, freezeMessage, MessageId, normalizeLlmFailure } from '@redspark/rsh-llm/native'
import type { ContentBlock, TextBlock } from '@redspark/rsh-llm/native'
import { isImageAdmissionError, type AttachmentOperations } from '@redspark/rsh-attachment/native'
import { deriveEventMessage, foldSurface, isAppendSurfaceEvent } from '@redspark/rsh-session/surface'
import type { FileSystemOperations, FsObservation, FsPathInfo, FsTarget } from '@redspark/rsh-fs/native'
import { FsVersion } from '@redspark/rsh-fs/types'
import type {} from '@redspark/rsh-fs/native'
import type {
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListing,
  WorkspaceFileBytes,
  WorkspaceFileRange,
  WorkspaceFileStat,
  WorkspaceFileText,
  WorkspaceFileWatchFrame,
} from '@redspark/rsh-api-workspace-files/native-types'
import { cutWorkspaceFilePage } from '@redspark/rsh-api-workspace-files/native-helpers'

import { NativeWebHumanInteraction } from './human.ts'
import type { NativeApprovalServiceDefinition } from '@redspark/rsh-approval-definition'
import type { NativeUserQuestionRegistry } from '@redspark/rsh-user-questions/native'
import type { NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeWebHumanId } from '@redspark/rsh-client-native-session/human'
import { credentialRef } from '@redspark/rsh-credentials/native'
import { parseCredentialKey } from '@redspark/rsh-credentials/native'
import type { CredentialInfo, NativeCredentials } from '@redspark/rsh-credentials/native'
import type {} from '@redspark/rsh-credentials/native'
import { canOpenNativePath, nativeFileManager, openNativePath, openNativeTextFile, revealNativePath } from '@redspark/rsh-native-command'
import type {} from '@redspark/rsh-tool-present/types'
import { NativeSettingsConflictError } from '@redspark/rsh-settings/native'
import type { NativeSettingsPathOp, NativeSettingsScope, NativeSettingsSection, NativeSettingsService } from '@redspark/rsh-settings-definition/native'
import type { NativeCommandOperations } from '@redspark/rsh-commands/native'
import type { NativeSessionFeedbackOperations } from '@redspark/rsh-command-feedback/native-definition'
import type { FeedbackRecord } from '@redspark/rsh-command-feedback/types'
import { FEEDBACK_CATEGORIES } from '@redspark/rsh-command-feedback/types'
import type { NativeMessageFeedbackOperations } from '@redspark/rsh-message-feedback/native-definition'
import type { MessageFeedbackDeleteRequest, MessageFeedbackListRequest, MessageFeedbackPutRequest } from '@redspark/rsh-message-feedback/types'
import type {} from '@redspark/rsh-command-feedback/native-definition'
import type {} from '@redspark/rsh-message-feedback/native-definition'
import type { NativeFileReferenceOperations } from '@redspark/rsh-file-reference/native'
import type { NativeScope } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-settings-definition/native'
import { NativeWebAccounts, NativeWebAuthorization } from './authorization.ts'
import { NativeWebModels } from './models.ts'
import { NativeWebSettingsEvents } from './settings-events.ts'
import { NativeSessionListFeed } from './session-list-follow.ts'
import type { NativeSessionListItem, NativeSessionSearchItem, NativeSessionSearchPage } from '@redspark/rsh-client-native-session/list-types'
import { NativeWebWorkspaceService, resolveNativeWorkspaceTrustSettings, type NativeWorkspaceTrustSettings } from './workspaces.ts'
import { NativeWebDirectoryService } from './directories.ts'
import { gitWorkspaceDiff, gitWorkspaceStatus, sourceControlDeadlineMs, sourceControlDiffRequest,
  sourceControlStatusRequest } from './source-control.ts'
import {
  NativeHostControlError, authorizeSubagentHistory, forkNativeWebSession, interruptNativeSubagent,
  listNativeSubagents, nativeHistoryCursorFits, parseNativeSubagentFollow, promptNativeSubagent,
  readAddressedSubagentHistory, type NativeWebSubagentHostDeps,
} from './subagent-host.ts'

type NativeSessionAdmissionId = Branded<'native-web-admission'>

type NativeWebInputPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; readonly data: string; readonly name?: string }
  | { readonly type: 'file'; readonly receiptId: NativeStagedFileReceiptId }

type NativeWebPromptPart = Exclude<NativeWebInputPart, { readonly type: 'file' }>
type NativeWebSubmissionPart = NativeWebInputPart

const nativeWebImageUploadSchema = z.strictObject({
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), data: z.string(), name: z.string().optional(),
})
const nativeWebInputPartSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('image'), ...nativeWebImageUploadSchema.shape }),
  z.strictObject({ type: z.literal('file'), receiptId: z.string().min(1).max(256) }),
])
const nativeWebSubmissionPartSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('image'), ...nativeWebImageUploadSchema.shape }),
  z.strictObject({ type: z.literal('file'), receiptId: z.string().min(1).max(256) }),
])

function nativeWebInputPart(part: z.infer<typeof nativeWebInputPartSchema>): NativeWebInputPart {
  if (part.type === 'file') return { type: 'file', receiptId: brandString<NativeStagedFileReceiptId>(part.receiptId) }
  if (part.type === 'image') return { type: 'image', mediaType: part.mediaType, data: part.data,
    ...(part.name === undefined ? {} : { name: part.name }) }
  return part
}

function nativeMessageContent(parts: readonly NativeWebInputPart[], admitted: readonly ContentBlock[],
  files: readonly NativeStagedFileBlock[]): ContentBlock[] {
  let admittedIndex = 0
  let fileIndex = 0
  return parts.map(part => part.type === 'file'
    ? files[fileIndex++] as NativeStagedFileBlock
    : admitted[admittedIndex++] as ContentBlock)
}

function nativeSubmissionContent(parts: readonly NativeWebInputPart[], admitted: readonly ContentBlock[],
  files: readonly NativeStagedFileBlock[]): ContentBlock[] {
  let fileIndex = 0
  let admittedIndex = 0
  return parts.map(part => part.type === 'file'
    ? files[fileIndex++] as NativeStagedFileBlock
    : admitted[admittedIndex++] as ContentBlock)
}
const CODEX_ACCOUNT_KEY = parseCredentialKey('llm-pi-ai/openai-codex')
const DEEPSEEK_ACCOUNT_KEY = parseCredentialKey('deepseek-account/default')

interface NativeAgentPresetListRow {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly source: 'profile' | 'system' | 'user'
  readonly status: 'ready' | 'needs-migration' | 'invalid'
  readonly problem?: string
}

const nativeAgentPresetEmpty = z.strictObject({})
const nativeAgentPresetId = z.strictObject({ id: z.string() })
const nativeAgentPresetCopy = z.strictObject({ from: z.string(), id: z.string(), name: z.string().optional() })
const nativeWorkspaceFileList = z.strictObject({ sessionId: z.string().min(1).max(256), path: z.string() })
const nativeWorkspaceFilePath = z.strictObject({ sessionId: z.string().min(1).max(256), path: z.string().min(1) })
const nativeWorkspaceFileRead = nativeWorkspaceFilePath.extend({
  range: z.strictObject({ offset: z.number().optional(), limit: z.number().optional() }),
})
const nativeWorkspaceFileRelated = nativeWorkspaceFilePath.extend({ relativePath: z.string().min(1) })

/** Wire paths shared with the browser Deliverables controller. */
const PRESENT_HOST_PATH = '/api/present.host'
const PRESENT_OPEN_PATH = '/api/present.open'
/** One `@`-mention query: path text after `@` or `@"`, empty for the workspace root. */
const nativeWorkspaceFileSearch = z.strictObject({ sessionId: z.string().min(1).max(256), query: z.string() })

/** Whether the already-read log still has an active reminder after the fork prefix.
 * @param events - complete bounded history for one row; overflow is refused before this call.
 * @param inheritedEventCount - prefix excluded from this Session's ownership.
 * @returns false when the fold is empty or the durable records cannot be decoded.
 */
function hasFoldedActiveSchedule(events: readonly SessionEvent[], inheritedEventCount: number): boolean {
  try {
    return foldScheduleEvents(events, SessionLogOffset(inheritedEventCount)).active.length > 0
  } catch (error: unknown) {
    /* v8 ignore next -- a supplied event array makes foldScheduleEvents raise only ScheduleLogError. */
    if (!(error instanceof ScheduleLogError || error instanceof TypeError)) throw error
    return false
  }
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    /** Browser Session requests and their owned cancellation. */
    nativeWebSession: NativeWebSessionService
  }
}

/** Program settings and explicit wire admission limits. */
export interface Config extends TurnConfig {
  readonly maxPendingRequests: number
  readonly maxHistoryEvents: number
  readonly maxPromptChars: number
  readonly maxFollowBufferBytes: number
  readonly maxFollowers: number
  readonly maxPendingHumanRequests: number
  /** Maximum credential references accepted by one read; defaults to 64. */
  readonly maxCredentialRefsPerRead: number
  /** Maximum path edits accepted by one Settings mutation; defaults to 512. */
  readonly maxSettingsOperations: number
  /** Credential keys whose authorization flows the page may drive; defaults to empty. */
  readonly authorizationKeys: readonly string[]
  /** Interval between transport-only comment heartbeats on authorization frame streams; defaults to 15000 ms. */
  readonly authorizationHeartbeatMs: number
  /** Caps on Native Session file pages, complete reads and directory listings. */
  readonly workspaceFiles: {
    readonly maxBytes: number
    readonly maxFileBytes: number
    readonly maxLines: number
    readonly maxEntries: number
  }
  /** Override platform desktop-opener detection; omitted follows {@link canOpenNativePath}. */
  readonly nativeOpen?: boolean
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('native web session: expected an object')
  return value as Record<string, unknown>
}

function positive(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new TypeError(`native web session: ${name} must be a positive safe integer`)
  return value
}

function sessionId(value: unknown): SessionId {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new TypeError('native web session: invalid Session id')
  }
  return SessionId(value)
}

function projectCredentialInfo(info: CredentialInfo): CredentialInfo {
  return { configured: info.configured, ...info.source === undefined ? {} : { source: info.source }, writable: info.writable }
}

function settingsConflictDetails(error: unknown): Record<string, unknown> | undefined {
  if (!(error instanceof NativeSettingsConflictError)) return undefined
  return {
    namespace: error.namespace, expected: error.expected, actual: error.actual,
  }
}

function subagentFollowFailure(code: string, message: string, details: Readonly<Record<string, unknown>>): Response {
  return new Response(JSON.stringify({ code, message, details }), {
    status: 409, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function errorMessage(error: unknown): string {
  if (!(error instanceof AggregateError)) return error instanceof Error ? error.message : String(error)
  return `${error.message}: ${error.errors.map(errorMessage).join('; ')}`
}

function submissionErrorDetails(endpoint: string, payload: unknown): Record<string, unknown> {
  if (endpoint !== 'session/queue' && endpoint !== 'session/steer' && endpoint !== 'session/dequeue'
    && endpoint !== 'session/submission/edit' && endpoint !== 'session/submission/promote'
    || payload === null || typeof payload !== 'object' || Array.isArray(payload)) return {}
  const requestId = (payload as Record<string, unknown>)['requestId']
  return typeof requestId === 'string' ? { requestId } : {}
}

function latestTurnState(events: readonly SessionEvent[]): {
  running: boolean
  completed: boolean
} {
  let running = false
  let completed = false
  for (const event of events) {
    if (event.type === 'turn/start') { running = true; completed = false }
    if (event.type === 'turn/end') { running = false; completed = event.data.reason.kind === 'completed' }
  }
  return { running, completed }
}

function startsSessionConversation(event: SessionEvent): boolean {
  return event.type === 'turn/start'
    || event.type === 'user/message' && event.data.source.kind === 'plugin'
      && event.data.source.plugin === 'task-scheduler' && event.data.source.form === 'notice'
}

function searchSnippet(events: readonly SessionEvent[], query: string): string | undefined {
  const current = new Set(foldSurface(events).nodes)
  for (const event of events) {
    if (!current.has(event.seq)) continue
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    const message = deriveEventMessage(event)
    for (const block of message?.content ?? []) {
      if (block.type !== 'text') continue
      const index = block.text.toLowerCase().indexOf(query)
      if (index < 0) continue
      const start = Math.max(0, index - 80)
      return Array.from(block.text.slice(start)).slice(0, 240).join('')
    }
  }
  return undefined
}

type WorkspaceFileObservation = readonly [target: FsTarget, observation: FsObservation]
type QueuedWorkspaceFileFrame = { readonly frame: WorkspaceFileWatchFrame; readonly bytes: number }

/** Queue only in-workspace frames while a Client is paused. */
class WorkspaceFileObservationQueue {
  private readonly values: QueuedWorkspaceFileFrame[] = []
  private waiter: ((result: IteratorResult<WorkspaceFileWatchFrame>) => void) | undefined
  private bytes = 0
  private closed = false

  constructor(
    private readonly maxBytes: number,
    private readonly fs: FileSystemOperations,
    private readonly root: FsTarget,
    private readonly overflow: () => void,
  ) {}

  next(): Promise<IteratorResult<WorkspaceFileWatchFrame>> {
    const value = this.values.shift()
    if (value !== undefined) {
      this.bytes -= value.bytes
      return Promise.resolve({ done: false, value: value.frame })
    }
    if (this.closed) return Promise.resolve({ done: true, value: undefined })
    return new Promise((resolve) => { this.waiter = resolve })
  }

  push(value: WorkspaceFileObservation): void {
    if (this.closed) return
    const [target, observation] = value
    if (!this.fs.contains(this.root, target)) return
    const absolutePath = this.fs.processPath(target)
    const frame: WorkspaceFileWatchFrame = { kind: 'change', change: observation.kind === 'present'
      ? { absolutePath, version: observation.version }
      : { absolutePath, absent: true } }
    const bytes = Buffer.byteLength(`data: ${JSON.stringify(frame)}\n\n`)
    const waiter = this.waiter
    if (waiter !== undefined) {
      this.waiter = undefined
      waiter({ done: false, value: frame })
    } else if (this.bytes + bytes > this.maxBytes) {
      this.close()
      this.overflow()
    } else {
      this.values.push({ frame, bytes })
      this.bytes += bytes
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.values.length = 0
    this.bytes = 0
    this.waiter?.({ done: true, value: undefined })
    this.waiter = undefined
  }

  async *read(signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame> {
    const stop = (): void => { this.close() }
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    try {
      while (!this.closed) {
        const next = await this.next()
        if (next.done) return
        yield next.value
      }
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
}

async function* workspaceFileText(file: FileHandle, signal: AbortSignal, path: string): AsyncIterable<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let sampledBytes = 0
  for await (const chunk of file.createReadStream({ autoClose: false, signal }) as AsyncIterable<Uint8Array>) {
    signal.throwIfAborted()
    if (sampledBytes < 8192) {
      const sample = chunk.subarray(0, Math.min(chunk.length, 8192 - sampledBytes))
      if (sample.includes(0)) throw new Error(`"${path}" is not text`)
      sampledBytes += sample.length
    }
    yield decoder.decode(chunk, { stream: true })
  }
  yield decoder.decode()
}

async function* requestBodyChunks(body: ReadableStream<Uint8Array> | null, signal: AbortSignal,
  onCleanupFailure: (error: unknown) => void): AsyncIterable<Uint8Array> {
  signal.throwIfAborted()
  if (body === null) return
  const reader = body.getReader()
  let cancellation: Promise<void> | undefined
  let complete = false
  let readFailure: { readonly cause: unknown } | undefined
  const cancel = (): Promise<void> => {
    if (cancellation === undefined) {
      cancellation = reader.cancel(signal.reason)
      void cancellation.catch(() => {})
    }
    return cancellation
  }
  const stop = (): void => { void cancel() }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  try {
    while (true) {
      signal.throwIfAborted()
      let item: ReadableStreamReadResult<Uint8Array>
      try { item = await reader.read() } catch (error) { readFailure = { cause: error }; throw error }
      signal.throwIfAborted()
      if (item.done) { complete = true; return }
      yield item.value
    }
  } finally {
    signal.removeEventListener('abort', stop)
    try {
      if (!complete) await cancel()
    } catch (error) {
      if (readFailure === undefined) onCleanupFailure(error)
      throw error
    } finally { reader.releaseLock() }
  }
}

function workspaceFilePath(path: string, allowRoot = false): string {
  if (path.includes('\0') || path.startsWith('/') || win32.isAbsolute(path) || /^[a-z]:/iu.test(path)) {
    throw new TypeError('native Session file paths must be workspace-relative')
  }
  const normalized = path.replace(/\\/g, '/')
  if (normalized.length === 0) {
    if (allowRoot) return '.'
    throw new TypeError('native Session file path is required')
  }
  return normalized
}

function workspacePathOf(fs: FileSystemOperations, root: FsTarget, target: FsTarget): string {
  return relative(fs.processPath(root), fs.processPath(target)).split(sep).join('/')
}

function workspaceFileEntry(child: { name: string; type: WorkspaceDirectoryEntry['type']; size?: number }): WorkspaceDirectoryEntry {
  return { name: child.name, type: child.type, ...child.size === undefined ? {} : { size: child.size } }
}

/** Resolve Program settings and resource limits before installing routes.
 * @param input - profile configuration.
 * @returns validated native Session configuration.
 */
export function resolveNativeWebSessionConfig(input: unknown): Config {
  const { maxPendingRequests, maxHistoryEvents, maxPromptChars, maxFollowBufferBytes, maxFollowers,
    maxPendingHumanRequests, maxCredentialRefsPerRead, maxSettingsOperations, authorizationKeys,
    authorizationHeartbeatMs, workspaceFiles, nativeOpen, ...turn } = object(input)
  const { nativeOpen: parsedNativeOpen, ...resolvedSettingsLimits } = z.strictObject({
    maxCredentialRefsPerRead: z.number().int().min(1).refine(Number.isSafeInteger).default(64),
    maxSettingsOperations: z.number().int().min(1).refine(Number.isSafeInteger).default(512),
    authorizationKeys: z.array(z.string()).default([]),
    authorizationHeartbeatMs: z.number().int().min(1).max(2_147_483_647).default(15_000),
    nativeOpen: z.boolean().optional(),
  }).parse({ maxCredentialRefsPerRead, maxSettingsOperations, authorizationKeys, authorizationHeartbeatMs, nativeOpen })
  const fileLimits = z.strictObject({
    maxBytes: z.number().int().refine(Number.isSafeInteger).min(1).default(2 * 1024 * 1024),
    maxFileBytes: z.number().int().refine(Number.isSafeInteger).min(1).max(Number.MAX_SAFE_INTEGER - 1).default(32 * 1024 * 1024),
    maxLines: z.number().int().refine(Number.isSafeInteger).min(1).default(5000),
    maxEntries: z.number().int().refine(Number.isSafeInteger).min(1).default(2000),
  }).parse(workspaceFiles ?? {})
  return { ...resolveNativeHeadlessConfig(turn), maxPendingRequests: positive(maxPendingRequests, 'maxPendingRequests'),
    maxHistoryEvents: positive(maxHistoryEvents, 'maxHistoryEvents'), maxPromptChars: positive(maxPromptChars, 'maxPromptChars'), maxFollowBufferBytes: positive(maxFollowBufferBytes, 'maxFollowBufferBytes'),
    maxFollowers: positive(maxFollowers, 'maxFollowers'),
    maxPendingHumanRequests: positive(maxPendingHumanRequests, 'maxPendingHumanRequests'),
    ...resolvedSettingsLimits, ...parsedNativeOpen === undefined ? {} : { nativeOpen: parsedNativeOpen },
    workspaceFiles: fileLimits }
}

const contextOverviewMaxRowBytes = 64 * 1024
function boundedContextOverview(summary: NativeContextSummary): NativeContextSummary {
  if (Buffer.byteLength(JSON.stringify(summary)) <= contextOverviewMaxRowBytes) return summary
  const withTop = (count: number): NativeContextSummary => ({
    ...summary,
    ledgersTruncated: true,
    days: summary.days.map(day => ({
      ...day, programs: day.programs.slice(0, count), skills: day.skills.slice(0, count), toolNames: day.toolNames.slice(0, count),
    })),
  })
  for (const count of [4, 2]) {
    const subset = withTop(count)
    if (Buffer.byteLength(JSON.stringify(subset)) <= contextOverviewMaxRowBytes) return subset
  }
  return withTop(0)
}

const contextPage = z.object({
  stepsBefore: z.number().int().nonnegative().optional(),
  activityBefore: z.number().int().nonnegative().optional(),
})
const contextDetailSelect = z.object({
  seq: z.number().int().nonnegative().optional(), cursor: z.number().int().nonnegative().optional(),
  cut: z.number().int().nonnegative().optional(), entry: z.number().int().nonnegative().optional(),
  offset: z.number().int().nonnegative().optional(),
})
const contextChildAddress = { address: z.unknown() }
const contextChildPage = contextPage.extend(contextChildAddress).strict()
const contextChildDetail = contextDetailSelect.extend(contextChildAddress).strict()

const endpoints = new Set(['session/list', 'session/history', 'session/context', 'session/context-detail', 'session/context-overview', 'session/create', 'session/prompt', 'session/cancel', 'session/status', 'session/start', 'session/await', 'session/attach', 'session/model-controls',
  'session/mode-controls', 'session/select-model', 'session/select-preset', 'session/select-plan-mode', 'session/permission-controls', 'session/select-permission',
  'session/answer-human', 'session/rename-title', 'session/refresh-title', 'session/search', 'session/archive', 'session/commands', 'session/command', 'settings/describe', 'settings/mutate', 'settings/open-document',
  'fleet/settings', 'fleet/settings-update',
  'session/queue', 'session/steer', 'session/dequeue', 'session/submissions', 'session/submission/edit', 'session/submission/promote',
  'agent-presets/list',
  'agent-presets/read', 'agent-presets/copy', 'agent-presets/delete',
  'agent-presets/can-open-directory', 'agent-presets/open-directory',
  'models/providers', 'models/configurable-providers', 'models/discover', 'plugins/inventory',
  'credentials/describe', 'credentials/set', 'credentials/unset', 'authorization/list', 'authorization/begin', 'authorization/answer', 'authorization/decline', 'authorization/cancel',
  'accounts/list', 'accounts/usage', 'accounts/balance', 'accounts/deepseek-api-balance', 'accounts/sign-out',
  'workspaces/list', 'workspaces/create', 'workspaces/rename', 'workspaces/delete', 'workspaces/reorder', 'workspaces/reorder-session',
  'workspaces/archive-session', 'workspaces/search', 'workspaces/connect',
  'directories/pick', 'directories/list', 'directories/create-directory',
  'session/files/list', 'session/files/stat', 'session/files/read', 'session/files/read-all', 'session/files/read-related',
  'session/files/search', 'session/scm/status', 'session/scm/diff',
  'feedback/session-record', 'feedback/message-list', 'feedback/message-put', 'feedback/message-delete', 'session/fork', 'subagents/list', 'subagents/prompt', 'subagents/interruptByParent'])
const modelSelectionInput = z.strictObject({
  provider: z.string().min(1), model: z.string().min(1), reasoningEffort: z.string().min(1).optional(),
})
const nativeSettingsMutation = z.strictObject({
  ns: z.string().regex(/^[a-z][a-z0-9-]*$/), ops: z.array(z.unknown()),
  expectedRevision: z.number().int().refine(Number.isSafeInteger).nonnegative(),
})
const nativeCredentialRef = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
function credentialRefsRequest(maxCredentialRefsPerRead: number) {
  return z.strictObject({ refs: z.array(nativeCredentialRef).max(maxCredentialRefsPerRead) })
}
const nativeCredentialSet = z.strictObject({ ref: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), value: z.string().min(1) })
const nativeCredentialUnset = z.strictObject({ ref: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) })
const sessionTitleReadConcurrency = 4
const sessionSearchScanLimit = 100
const sessionSearchResultLimit = 20
const sessionSearchQueryMaxChars = 500
const nativeSessionSearch = z.strictObject({
  query: z.string().trim().min(1).max(sessionSearchQueryMaxChars).refine(query => !query.includes('\0')),
  cursor: z.string().regex(/^(0|[1-9][0-9]*)$/).optional(),
})
const nativeSessionFeedbackRecord = z.strictObject({
  sessionId: z.string().min(1).max(256), text: z.string().optional(), category: z.enum(FEEDBACK_CATEGORIES).optional(),
})
const nativeMessageFeedbackList = z.strictObject({ sessionId: z.string().min(1).max(256) })
const nativeMessageFeedbackPut = z.strictObject({
  sessionId: z.string().min(1).max(256), messageId: z.string().min(1), rating: z.enum(['positive', 'negative']),
  note: z.string().optional(), category: z.enum(FEEDBACK_CATEGORIES).optional(), ifVersion: z.union([z.uuid(), z.null()]),
})
const nativeMessageFeedbackDelete = z.strictObject({
  sessionId: z.string().min(1).max(256), messageId: z.string().min(1), ifVersion: z.uuid(),
})

/** Optional selected authorities; no fallback catalog or composition registry is created. */
export interface NativeWebSelectionProviders {
  readonly directory?: NativeModelDirectory | undefined
  readonly defaultModel?: (() => ModelSelection | undefined) | undefined
  readonly models?: {
    readonly selection: NativeModelSelectionOperations
    readonly executionFor: (agent: NativeAgent) => Pick<NativeAgentExecution, 'status' | 'runMaintenance'>
  } | undefined
  readonly planMode?: NativePlanMode | undefined
  readonly permissionPresets?: NativePermissionPresetOperations | undefined
  readonly presets?: NativeAgentPresetOperations | undefined
  readonly attachments?: AttachmentOperations | undefined
  readonly settings?: NativeSettingsService | undefined
  readonly fleet?: NativeWebFleetSettings | undefined
  readonly credentials?: NativeCredentials | undefined
  readonly titles?: NativeSessionTitles | undefined
  readonly commands?: NativeCommandOperations | undefined
  readonly sessionFeedback?: NativeSessionFeedbackOperations | undefined
  readonly messageFeedback?: NativeMessageFeedbackOperations | undefined
  /** Ranked `@`-mention candidates; absent leaves the search endpoint empty. */
  readonly fileReferences?: NativeFileReferenceOperations | undefined
  readonly commandScope?: NativeScope | undefined
  readonly workspaceRegistry?: WorkspaceRegistry | undefined
  readonly workspaceTrusted?: ((path: string) => boolean) | undefined
  readonly executionFor?: (agent: NativeAgent) => Pick<NativeAgentExecution, 'status'>
  /** Direct subagent catalog and continuation controls. Absent listings fail instead of inventing rows. */
  readonly subagents?: NativeSubagentOperations | undefined
}

interface NativeSessionListContext {
  readonly owners: readonly NativeActiveSessionOwner[]
  readonly ownerBySession: ReadonlyMap<SessionId, NativeActiveSessionOwner>
  readonly runningSubagentCount: ReadonlyMap<SessionId, number>
  readonly workspaceBySession: ReadonlyMap<SessionId, WorkspaceId>
  readonly archived: ReadonlySet<SessionId>
}

interface NativeWebSessionTurn {
  readonly admissionId: NativeSessionAdmissionId
  readonly controller: AbortController
  readonly done: Promise<unknown>
  settlement: AbortController | undefined
  settled: boolean
  orphaned: boolean
  feed: NativeSessionFeed | undefined
  following: boolean
  lastSeq: number
  baselineThroughSeq: number | undefined
  feedFailure: Error | undefined
  readonly submissions: Map<NativeSubmissionRequestId, 'submitting' | 'accepted' | 'claimed'>
}

/** One root turn this browser transport admits and exposes for attach. */
interface NativeWebTurnAdmission {
  readonly id: SessionId
  readonly resume: boolean
  /** Whether the turn retains a presentation feed, including before any follower attaches. */
  readonly feed: boolean
  /** Follower cursor for the baseline; omitted starts at the live head. */
  readonly lastSeq?: number
  /** Route already selected by the caller; omitted resolutions use this Session's Workspace. */
  readonly route?: NativeRootRouteId
  /** Input the turn admits; both omitted drains the Session's pending inbox. */
  readonly message?: Parameters<NativeHeadlessApplication['executeRootTurn']>[0]['message']
  readonly prepareMessage?: Parameters<NativeHeadlessApplication['executeRootTurn']>[0]['prepareMessage']
  /** Resolve the admission only after the history baseline is set, so an immediate attach finds the owner. */
  readonly awaitBaseline?: boolean
}

interface NativeDefaultModelSettings {
  readonly provider?: string
  readonly model?: string
}

interface NativeUiConversationSettings {
  readonly busyEnter: 'queue' | 'steer'
}

function resolveDefaultModelSettings(value: NativeSettingsSection): NativeDefaultModelSettings {
  for (const key of Object.keys(value)) {
    if (!['provider', 'model'].includes(key)) throw new TypeError(`agent-default-model: unknown field "${key}"`)
  }
  const { provider, model } = value
  if (provider === undefined && model === undefined) return {}
  if (typeof provider !== 'string' || provider.length === 0 || typeof model !== 'string' || model.length === 0) {
    throw new TypeError('agent-default-model: provider and model must be nonempty strings')
  }
  return { provider, model }
}

const nativeUiConversationSettingsSchema = schemastery.object({
  busyEnter: schemastery.union(['queue', 'steer'] as const).default('queue'),
})

function resolveUiConversationSettings(value: NativeSettingsSection): NativeUiConversationSettings {
  for (const key of Object.keys(value)) {
    if (key !== 'busyEnter') throw new TypeError(`ui-conversation: unknown field "${key}"`)
  }
  const { busyEnter } = value
  if (busyEnter !== 'queue' && busyEnter !== 'steer') {
    throw new TypeError('ui-conversation: busyEnter must be "queue" or "steer"')
  }
  return { busyEnter }
}

function defaultModelSelection(settings: NativeSettingsScope<NativeDefaultModelSettings> | undefined): Pick<ModelSelection, 'provider' | 'model'> | undefined {
  const value = settings?.get()
  if (value?.provider === undefined || value.model === undefined) return undefined
  return { provider: value.provider, model: value.model }
}

/** Browser transport Consumer; the executor retains the sole Agent and Session writer. */
export class NativeWebSessionService {
  private readonly turns = new Map<SessionId, NativeWebSessionTurn>()
  private readonly human: NativeWebHumanInteraction
  private followers = 0
  private readonly shutdown = new AbortController()
  private readonly requests: NativeConnectionRequestOwner
  private readonly controls: NativeConnectionRequestOwner
  private readonly submissionReads: NativeConnectionRequestOwner
  private readonly settlements: NativeConnectionRequestOwner
  private readonly followTasks = new Set<Promise<void>>()
  private readonly listFeeds = new Map<NativeSessionListFeed, () => void>()
  private readonly workspaceFileFollowers = new Set<WorkspaceFileObservationQueue>()
  private readonly ownerEvents = new Map<NativeActiveSessionOwner, () => void>()
  private readonly removeAttached: () => Promise<void>
  private readonly removeDetached: () => Promise<void>

  /**
   * @param executor - shared Program executor, not another Agent loop.
   * @param persistence - selected durable Session index.
   * @param active - selected exact live writer registry.
   * @param config - validated execution and wire limits.
   * @param lifetime - installation cancellation.
   * @param selections - selected catalog, model intent and standing composition authorities.
   * @param fileSystem - selected Native filesystem Provider for Session file operations.
   */
  constructor(private readonly executor: NativeHeadlessApplication,
    private readonly persistence: NativeSessionPersistenceOperations,
    private readonly active: NativeActiveSessionOperations,
    private readonly config: Config, private readonly lifetime: AbortSignal,
    private readonly selections: NativeWebSelectionProviders = {},
    private readonly notifyAgentPresetsUpdated: () => void = () => {},
    private readonly fileSystem?: FileSystemOperations) {
    this.human = new NativeWebHumanInteraction(config.maxPendingHumanRequests, (agent) => {
      const owner = this.active.owners().find(candidate => candidate.agent === agent)
      if (owner !== undefined) this.publishListChange(owner.session.id)
    }, async (agent) => {
      const owner = this.active.owners().find(candidate => candidate.agent === agent)
      if (owner === undefined) return []
      try { return await owner.readCommittedEvents() }
      catch {
        // Approval detail is presentation-only; an unreadable prefix omits it rather than refusing the decision.
        return []
      }
    })
    this.requests = new NativeConnectionRequestOwner(lifetime, config.maxPendingRequests)
    this.controls = new NativeConnectionRequestOwner(lifetime, config.maxPendingRequests)
    this.submissionReads = new NativeConnectionRequestOwner(lifetime, config.maxPendingRequests)
    this.settlements = new NativeConnectionRequestOwner(lifetime, config.maxPendingRequests)
    this.removeAttached = this.active.onAttached((owner) => {
      this.watchOwner(owner)
      this.publishListChange(owner.session.id)
      if (owner.session.header.parentSession !== undefined) this.publishListChange(owner.session.header.parentSession)
      return Promise.resolve()
    })
    this.removeDetached = this.active.onDetached((owner) => {
      this.ownerEvents.get(owner)?.()
      this.ownerEvents.delete(owner)
      this.publishListChange(owner.session.id)
      if (owner.session.header.parentSession !== undefined) this.publishListChange(owner.session.header.parentSession)
      return Promise.resolve()
    })
    for (const owner of this.active.owners()) this.watchOwner(owner)
  }

  private watchOwner(owner: NativeActiveSessionOwner): void {
    if (this.ownerEvents.has(owner)) return
    this.ownerEvents.set(owner, owner.onEvent(() => {
      this.publishListChange(owner.session.id)
      if (owner.session.header.parentSession !== undefined) this.publishListChange(owner.session.header.parentSession)
    }))
  }

  private publishListChange(id: SessionId): void {
    for (const feed of this.listFeeds.keys()) feed.push(id)
  }

  private humanFeed(agent: NativeAgent): NativeSessionFeed | undefined {
    const owner = this.active.owners().find(owner => owner.agent === agent && owner.invocation === 'root' && owner.writerAvailable)
    if (owner === undefined) return undefined
    try { this.executor.rootExecution.capture(owner) }
    catch {
      // The shared registry also exposes other Programs' roots; their answerers retain those requests.
      return undefined
    }
    const turn = this.turns.get(owner.session.id)
    return turn === undefined || turn.settled || turn.controller.signal.aborted ? undefined : turn.feed
  }

  /** Register answerers only for this Program's exact active root turns.
   * @param context - effect ownership and contribution visibility.
   * @param approval - selected approval Provider.
   * @param questions - selected question Definition.
   */
  bindHuman(context: Pick<NativeContext, 'own' | 'scope'>, approval?: NativeApprovalServiceDefinition, questions?: NativeUserQuestionRegistry): void {
    if (approval !== undefined) context.own(approval.registerAnswerer((request) => {
      const currentFeed = () => this.humanFeed(request.agent)
      return currentFeed() === undefined ? undefined : this.human.approval(request, currentFeed)
    }))
    if (questions !== undefined) context.own(questions.registerAnswerer('native-web', { ask: (request, next) => {
      const feed = this.humanFeed(request.agent)
      return feed === undefined ? next() : this.human.questions(request, feed)
    } }, context.scope))
  }

  /** Admit one authenticated raw upload through the selected Program attachment Provider.
   * @param request - streaming Fetch request with Session identity and optional display name in its query.
   * @returns process-local receipt without aggregating the request body.
   */
  async uploadFile(request: Request): Promise<Response> {
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/octet-stream') {
      return new Response('content type must be application/octet-stream', { status: 415 })
    }
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId')
    const name = url.searchParams.get('name') ?? undefined
    if (sessionId === null || sessionId.length === 0 || sessionId.length > 256) {
      return new Response('sessionId is required', { status: 400 })
    }
    const id = SessionId(sessionId)
    let result: ConnectionRpcResult<unknown>
    try {
      const value = await this.requests.run(request.signal, async (signal) => {
        const route = await this.routeForSession(id, signal)
        return this.executor.rootExecution.stagedFiles.stageStream({ route, id,
          data: requestBodyChunks(request.body, signal, (error) => { this.requests.recordCleanupFailure(error) }),
          ...(name === undefined ? {} : { name }) }, signal)
      })
      result = { ok: true, value }
    } catch (error: unknown) {
      result = { ok: false, error: { code: 'native/session', message: errorMessage(error), details: {} } }
    }
    return new Response(JSON.stringify(result), { headers: {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    } })
  }

  private async start(payload: unknown, signal: AbortSignal): Promise<{ admissionId: NativeSessionAdmissionId }> {
    signal.throwIfAborted()
    const fields = object(payload)
    for (const key of Object.keys(fields)) if (!['sessionId', 'text', 'resume', 'follow', 'lastSeq', 'images', 'content'].includes(key)) {
      throw new Error('native web session: unexpected prompt field')
    }
    const id = sessionId(fields.sessionId)
    if (fields.follow !== undefined && typeof fields.follow !== 'boolean') throw new TypeError('native web session: follow must be boolean')
    const following = fields.follow === true
    const requestedSeq = following ? fields.lastSeq : undefined
    let cursor: number | undefined
    if (following) {
      if (typeof requestedSeq !== 'number' || !Number.isSafeInteger(requestedSeq) || requestedSeq < -1) {
        throw new TypeError('native web session: follow cursor must be an integer at least -1')
      }
      cursor = requestedSeq
    } else if (fields.lastSeq !== undefined) {
      throw new TypeError('native web session: follow cursor must be an integer at least -1')
    }
    if (typeof fields.resume !== 'boolean') throw new TypeError('native web session: resume must be explicit')
    let input: NativeWebInputPart[]
    if (fields.content === undefined) {
      if (typeof fields.text !== 'string' || fields.text.length === 0) throw new TypeError('native web session: text input is empty')
      const images = fields.images === undefined ? [] : z.array(nativeWebImageUploadSchema).parse(fields.images)
      input = [{ type: 'text', text: fields.text }, ...images.map(image => nativeWebInputPart({ type: 'image', ...image }))]
    } else {
      if (fields.text !== undefined || fields.images !== undefined) throw new TypeError('native web session: content cannot be combined with legacy text or images')
      input = nativeWebInputPartSchema.array().parse(fields.content).map(nativeWebInputPart)
      if (input.length === 0 || input.every(part => part.type === 'text' && part.text.length === 0)) {
        throw new TypeError('native web session: content input is empty')
      }
    }
    if (input.reduce((sum, part) => sum + (part.type === 'text' ? part.text.length : 0), 0) > this.config.maxPromptChars) {
      throw new TypeError('native web session: text exceeds configured limits')
    }
    const promptParts = input.filter((part): part is NativeWebPromptPart => part.type !== 'file')
    const receiptIds = input.filter((part): part is Extract<NativeWebInputPart, { readonly type: 'file' }> => part.type === 'file')
      .map(part => part.receiptId)
    const hasImages = promptParts.some(part => part.type === 'image')
    const attachments = this.selections.attachments
    const directory = this.selections.directory
    const imageProviders = !hasImages ? undefined : (() => {
      if (attachments === undefined || directory === undefined) throw new Error('native web session: image input is unavailable')
      return { attachments, directory }
    })()
    const createMessage = (admitted: readonly ContentBlock[], files: readonly NativeStagedFileBlock[]) =>
      createUserMessage({ source: { kind: 'user' }, content: nativeMessageContent(input, admitted, files) })
    return this.admitWebTurn({
      id,
      resume: fields.resume,
      feed: following,
      ...cursor === undefined ? {} : { lastSeq: cursor },
      ...receiptIds.length === 0 && !hasImages
        ? { message: createMessage(input as readonly ContentBlock[], []) }
        : { prepareMessage: async (model, owner, preparationSignal) => {
          if (hasImages) {
            const info = await imageProviders?.directory.resolve(model.provider, model.model, preparationSignal)
            preparationSignal.throwIfAborted()
            if (!info?.inputModalities?.includes('image')) throw new Error('native web session: selected model does not accept images')
          }
          const admitted = imageProviders === undefined ? promptParts as readonly ContentBlock[]
            : await imageProviders.attachments.admitPromptContent(promptParts)
          preparationSignal.throwIfAborted()
          const build = (files: readonly NativeStagedFileBlock[]) => createMessage(admitted, files)
          return receiptIds.length === 0 ? build([]) : this.executor.rootExecution.stagedFiles.prepare({
            owner, receiptIds, signal: preparationSignal, createMessage: files => build(files),
          })
        } },
    }, signal)
  }

  /**
   * Refuse a Web root write for a delegated or archived child.
   * Addressed parent-child operations use their own admission.
   * @param id - Session the Web client asked to start or resume.
   * @param signal - cancellation for the stored header read.
   */
  private async rejectDelegatedWebWrite(id: SessionId, signal: AbortSignal): Promise<void> {
    const owner = this.active.owners().find(candidate => candidate.session.id === id)
    const stored = owner === undefined && typeof this.persistence.stat === 'function'
      ? await this.persistence.stat(id, { signal }) : undefined
    const header = owner?.session.header ?? stored?.header
    signal.throwIfAborted()
    if (this.selections.fleet?.isClosed(id) === true) throw new Error('native web session: archived Fleet child cannot resume')
    if (header?.origin === 'subagent') throw new Error('native web session: subagent transcripts are read-only')
  }

  /**
   * Admit one root turn and expose it for attach and settlement.
   * @param request - Session identity, explicit or pending input, and the retained feed policy.
   * @param signal - caller cancellation before admission.
   * @returns the registered admission identity.
   */
  private async admitWebTurn(request: NativeWebTurnAdmission, signal: AbortSignal): Promise<{ admissionId: NativeSessionAdmissionId }> {
    signal.throwIfAborted()
    const { id } = request
    await this.rejectDelegatedWebWrite(id, signal)
    signal.throwIfAborted()
    this.releaseFinishedTurn(id)
    if (this.turns.has(id)) throw new Error('native web session: Session already has a pending turn')
    if (this.turns.size >= this.config.maxPendingRequests) throw new Error('native web session: turn settlement capacity reached')
    const controller = new AbortController()
    const admissionId = randomUUID() as NativeSessionAdmissionId
    const turn: { current: NativeWebSessionTurn | undefined } = { current: undefined }
    let feed: NativeSessionFeed | undefined
    if (request.feed) feed = new NativeSessionFeed(this.config.maxFollowBufferBytes, (error) => {
      const activeTurn = turn.current
      if (activeTurn !== undefined && activeTurn.feed === feed && activeTurn.following) {
        activeTurn.feedFailure = error
        controller.abort(error)
      }
    })
    let admitted!: () => void
    let refused!: (error: unknown) => void
    const acknowledgement = new Promise<void>((resolve, reject) => { admitted = resolve; refused = reject })
    const baseline = Promise.withResolvers<void>()
    // Callers that do not await the baseline still admit the turn; its rejection must stay observed.
    void baseline.promise.catch(() => {})
    const submissions = new Map<NativeSubmissionRequestId, 'submitting' | 'accepted' | 'claimed'>()
    let inbox: NativeInboxState | undefined
    let inboxThroughSeq: number | undefined
    const eventsBeforeBaseline: SessionEvent[] = []
    const processTurnEvent = (event: SessionEvent): void => {
      const removed = event.type === 'agent/inbox/spliced'
        ? inbox?.[event.data.target].slice(event.data.start, event.data.start + (event.data.removedCount ?? 0)) ?? []
        : []
      if (inbox === undefined) throw new Error('native web session: inbox projection is unavailable before its baseline')
      inbox = foldNativeInboxEvent(inbox, event)
      if (event.type === 'agent/inbox/spliced') {
        for (const message of event.data.inserted) {
          const requestId = brandString<NativeSubmissionRequestId>(message.id)
          if (submissions.get(requestId) === 'submitting') {
            submissions.set(requestId, 'accepted')
            turn.current?.feed?.push({ type: 'submission-update', requestId, status: 'accepted' })
          }
        }
        if (event.data.outcome === 'canceled') {
          const insertedIds = new Set(event.data.inserted.map(message => message.id))
          for (const message of removed) {
            if (insertedIds.has(message.id)) continue
            const requestId = brandString<NativeSubmissionRequestId>(message.id)
            if (submissions.get(requestId) === 'accepted') {
              submissions.delete(requestId)
              turn.current?.feed?.push({ type: 'submission-update', requestId, status: 'rejected' })
            }
          }
        }
      }
      if (event.type === 'user/message') {
        const requestId = brandString<NativeSubmissionRequestId>(event.data.id)
        if (submissions.get(requestId) === 'accepted') submissions.set(requestId, 'claimed')
      }
      if (event.type === 'turn/end') {
        for (const [requestId, status] of submissions) {
          if (status === 'claimed') {
            submissions.delete(requestId)
            turn.current?.feed?.push({ type: 'submission-update', requestId, status: 'settled' })
          }
        }
      }
    }
    const observeTurnEvent = (event: SessionEvent): void => {
      if (inbox === undefined || inboxThroughSeq === undefined) {
        eventsBeforeBaseline.push(event)
        return
      }
      if (event.seq <= inboxThroughSeq) return
      processTurnEvent(event)
      inboxThroughSeq = event.seq
    }
    const execution = this.requests.run(this.lifetime, async (accepted) => {
      admitted()
      const turnSignal = AbortSignal.any([accepted, controller.signal])
      try {
        const route = request.route ?? await this.routeForSession(id, turnSignal)
        const result = await this.executor.executeRootTurn({ id, route, resume: request.resume,
          ...feed === undefined ? {} : { issueOwnerApproval: (owner: NativeActiveSessionOwner) => {
            if (owner.session.id !== id || owner.invocation !== 'root' || owner.rootOperations === undefined) return undefined
            const lifetime = AbortSignal.any([turnSignal, owner.rootOperations.signal])
            return { agent: owner.agent, session: owner.session, lifetime, authorize: (approval) => {
              const currentFeed = () => lifetime.aborted || this.active.owner(owner.agent, owner.session) !== owner
                ? undefined : this.humanFeed(owner.agent)
              if (currentFeed() === undefined) return Promise.resolve('unavailable')
              return this.human.approval({ ...approval, agent: owner.agent, policy: 'ask' }, currentFeed).then(answer =>
                typeof answer === 'string' ? answer : 'rejected')
            } }
          } },
          ...request.message === undefined ? {} : { message: request.message },
          ...request.prepareMessage === undefined ? {} : { prepareMessage: request.prepareMessage },
          ...feed === undefined ? {} : { onEvent: (event) => {
            turn.current?.feed?.push({ type: 'event', event })
            observeTurnEvent(event)
          }, onBaseline: async (owner, baselineSignal) => {
            if (owner.session.id !== id || owner.invocation !== 'root' || !owner.writerAvailable
              || this.active.owner(owner.agent, owner.session) !== owner) throw new Error('native web session: history baseline lost its exact root owner')
            const events = await owner.readEvents({ maxEvents: this.config.maxHistoryEvents + 1, signal: baselineSignal })
            baselineSignal.throwIfAborted()
            if (this.active.owner(owner.agent, owner.session) !== owner) throw new Error('native web session: history baseline owner was released')
            if (events.length > this.config.maxHistoryEvents) throw new Error('native web session: history exceeds configured event limit')
            const observedSeqs = new Set(eventsBeforeBaseline.map(event => event.seq))
            inbox = { 'next-turn': [], 'next-step': [] }
            for (const event of events) {
              if (observedSeqs.has(event.seq)) processTurnEvent(event)
              else inbox = foldNativeInboxEvent(inbox, event)
            }
            inboxThroughSeq = events.at(-1)?.seq ?? -1
            const activeTurn = turn.current
            if (activeTurn === undefined) throw new Error('native web session: baseline has no admitted turn')
            activeTurn.baselineThroughSeq = inboxThroughSeq
            for (const event of eventsBeforeBaseline.splice(0)) {
              if (event.seq <= inboxThroughSeq) continue
              processTurnEvent(event)
              inboxThroughSeq = event.seq
            }
            const cursor = activeTurn.lastSeq
            if (cursor >= events.length || cursor >= 0 && events[cursor]?.seq !== cursor) {
              throw new Error('native web session: follow cursor is outside the exact Session history')
            }
            const activeFeed = activeTurn.feed
            if (activeFeed === undefined) throw new Error('native web session: baseline has no active follow feed')
            activeFeed.setBaseline(id, cursor, events.slice(cursor + 1))
            baseline.resolve()
          }, onChunk: (chunk) => {
            if (chunk.type === 'block-start' && chunk.blockType === 'text') turn.current?.feed?.push({ type: 'text-start' })
            if (chunk.type === 'text-delta') turn.current?.feed?.push({ type: 'text', text: chunk.text })
          } } }, turnSignal)
        const failure = turn.current?.feedFailure
        if (failure !== undefined) throw failure
        return result
      } catch (error: unknown) {
        const failure = turn.current?.feedFailure
        if (failure !== undefined) {
          if (error === failure) throw failure
          throw new AggregateError([failure, error], `${failure.message}; execution failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        // Exact execution cancellation is observed after the shared writer has drained.
        if (turnSignal.aborted && error === turnSignal.reason) return { exitCode: 130 }
        throw error
      }
    })
    const done = execution.then((result) => {
      const failure = turn.current?.feedFailure
      if (failure !== undefined) throw failure
      return result
    }, (error: unknown) => {
      if (error instanceof Error) throw error
      throw new Error(String(error), { cause: error })
    })
    const followTask = done.then(
      () => turn.current?.feed === undefined ? undefined : this.finishFollow(id, turn.current.feed),
      () => turn.current?.feed === undefined ? undefined : this.finishFollow(id, turn.current.feed),
    ).catch((error: unknown) => {
      turn.current?.feed?.fail(error instanceof Error ? error : new Error(String(error), { cause: error }))
      this.requests.recordCleanupFailure(error)
    }).finally(() => { turn.current?.feed?.finish() })
    this.followTasks.add(followTask)
    void followTask.then(() => { this.followTasks.delete(followTask) })
    turn.current = { admissionId, controller, done, settlement: undefined, settled: false, orphaned: false, feed, following: false,
      lastSeq: request.lastSeq ?? -1, baselineThroughSeq: undefined, feedFailure: undefined, submissions }
    const admittedTurn = turn.current
    this.turns.set(id, admittedTurn)
    // Keep rejected execution attached until the settlement consumer reads the same promise.
    const markSettled = (): void => {
      admittedTurn.settled = true
      if (admittedTurn.orphaned && admittedTurn.settlement === undefined && this.turns.get(id) === admittedTurn) this.turns.delete(id)
      this.publishListChange(id)
    }
    void done.then(markSettled, (error: unknown) => { markSettled(); refused(error); baseline.reject(error) })
    try { await acknowledgement } catch (error: unknown) { this.turns.delete(id); throw error }
    if (request.awaitBaseline === true) {
      try { await baseline.promise } catch (error: unknown) { this.turns.delete(id); throw error }
    }
    return { admissionId }
  }

  /** Forget a settled turn that no settlement consumer claimed, restoring the Session to idle. */
  private releaseFinishedTurn(id: SessionId): void {
    const turn = this.turns.get(id)
    if (turn !== undefined && turn.settled && turn.settlement === undefined) this.turns.delete(id)
  }

  private async attach(payload: unknown, signal: AbortSignal): Promise<{ admissionId: NativeSessionAdmissionId | null }> {
    const fields = object(payload)
    for (const key of Object.keys(fields)) if (!['sessionId', 'lastSeq'].includes(key)) throw new Error('native web session: unexpected attach field')
    const id = sessionId(fields.sessionId)
    if (typeof fields.lastSeq !== 'number' || !Number.isSafeInteger(fields.lastSeq) || fields.lastSeq < -1) {
      throw new TypeError('native web session: follow cursor must be an integer at least -1')
    }
    const turn = this.turns.get(id)
    if (turn === undefined || turn.settled || turn.controller.signal.aborted) return { admissionId: null }
    const feed = new NativeSessionFeed(this.config.maxFollowBufferBytes, (error) => {
      if (turn.feed === feed && turn.following) {
        turn.feedFailure = error
        turn.controller.abort(error)
      }
    })
    turn.feed?.detach()
    turn.feed = feed
    const settlement = turn.settlement
    turn.settlement = undefined
    turn.orphaned = false
    settlement?.abort(new Error('native web session: settlement waiter detached by attach'))
    turn.following = false
    turn.lastSeq = fields.lastSeq
    try {
      const owner = this.active.owners().find(candidate => candidate.session.id === id
        && candidate.invocation === 'root' && candidate.writerAvailable)
      if (owner !== undefined) {
        if (this.active.owner(owner.agent, owner.session) !== owner) throw new Error('native web session: attach lost its exact root owner')
        this.executor.rootExecution.capture(owner)
        if (turn.baselineThroughSeq !== undefined) {
          const events = await owner.readEvents({ maxEvents: this.config.maxHistoryEvents + 1, signal })
          signal.throwIfAborted()
          if (turn.feed !== feed) throw new Error('native web session: attach was superseded')
          if (this.active.owner(owner.agent, owner.session) !== owner) throw new Error('native web session: attach root owner was released')
          if (events.length > this.config.maxHistoryEvents) throw new Error('native web session: history exceeds configured event limit')
          const cursor = fields.lastSeq
          if (cursor >= events.length || cursor >= 0 && events[cursor]?.seq !== cursor) {
            throw new Error('native web session: follow cursor is outside the exact Session history')
          }
          feed.setBaseline(id, cursor, events.slice(cursor + 1))
        }
        this.human.rebind(owner.agent, feed)
      } else if (turn.baselineThroughSeq !== undefined) {
        throw new Error('native web session: attach has no exact active root owner')
      }
    } catch (error: unknown) {
      // A failed attach that still owns the feed leaves no consumer; restore abandonment so the turn retires.
      const current = this.turns.get(id)
      if (current === turn && current.feed === feed && current.settlement === undefined) {
        if (current.settled) this.turns.delete(id)
        else current.orphaned = true
      }
      throw error
    }
    return { admissionId: turn.admissionId }
  }

  /**
   * Follow the exact admitted turn without acquiring another writer or Agent.
   * @param request - authenticated Fetch route request.
   * @returns SSE response, or a failure before any stream is admitted.
   */
  async follow(request: Request): Promise<Response> {
    const fields = object(await request.json())
    for (const key of Object.keys(fields)) if (!['sessionId', 'admissionId'].includes(key)) throw new Error('native web session: unexpected follow field')
    const id = sessionId(fields.sessionId)
    const turn = this.turns.get(id)
    if (turn === undefined || fields.admissionId !== turn.admissionId || turn.feed === undefined || turn.following) {
      return new Response('native Session follow: unavailable admission', { status: 409 })
    }
    const signal = AbortSignal.any([request.signal, this.lifetime, this.shutdown.signal])
    signal.throwIfAborted()
    if (this.followers + this.listFeeds.size >= this.config.maxFollowers) {
      return new Response('native Session follow: capacity reached', { status: 429 })
    }
    turn.following = true
    const feed = turn.feed
    this.followers++
    return feed.response(signal, () => {
      this.followers--
      const current = this.turns.get(id)
      if (current === turn && turn.settled && turn.settlement === undefined) this.turns.delete(id)
    })
  }

  /** Follow the complete Session list through the selected authenticated Fetch carrier.
   * @param request - authenticated empty POST request.
   * @returns baseline and coalesced Session updates as an SSE stream.
   */
  async followList(request: Request): Promise<Response> {
    z.strictObject({}).parse(await request.json())
    const signal = AbortSignal.any([request.signal, this.lifetime, this.shutdown.signal])
    signal.throwIfAborted()
    if (this.followers + this.listFeeds.size >= this.config.maxFollowers) {
      return new Response('native Session list follow: capacity reached', { status: 429 })
    }
    const feed = new NativeSessionListFeed(this.config.maxFollowBufferBytes, () => { this.listFeeds.delete(feed) })
    const stop = (): void => { feed.close() }
    this.listFeeds.set(feed, stop)
    return feed.response(signal,
      () => this.listSessions(signal),
      id => this.projectSession(id, this.listProjectionContext(), signal))
  }

  /** Follow instrumented filesystem observations inside one Session workspace.
   * @param request - authenticated Fetch request with a Session id.
   * @returns frames; closes if queued frame bytes exceed `maxFollowBufferBytes`.
   */
  async followWorkspaceFiles(request: Request): Promise<Response> {
    const fields = z.strictObject({ sessionId: z.string().min(1).max(256) }).parse(await request.json())
    const id = sessionId(fields.sessionId)
    const disconnect = new AbortController()
    const signal = AbortSignal.any([request.signal, this.lifetime, this.shutdown.signal, disconnect.signal])
    signal.throwIfAborted()
    if (this.followers + this.listFeeds.size >= this.config.maxFollowers) {
      return new Response('native Session workspace file follow: capacity reached', { status: 429 })
    }
    this.followers++
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      signal.removeEventListener('abort', release)
      this.followers--
    }
    signal.addEventListener('abort', release, { once: true })
    const encoder = new TextEncoder()
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
    let streamEnded = false
    const end = (): void => {
      disconnect.abort()
      release()
      if (streamEnded) return
      streamEnded = true
      streamController?.close()
      void iterator.return?.()
    }
    const iterator: AsyncIterator<WorkspaceFileWatchFrame> = this.followWorkspaceFileChanges(id, signal, end)[Symbol.asyncIterator]()
    const body = new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller },
      async pull(controller) {
        try {
          const next = await iterator.next()
          if (streamEnded) return
          if (next.done) {
            release()
            streamEnded = true
            controller.close()
          } else controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`))
        } catch (error: unknown) {
          release()
          if (streamEnded) return
          streamEnded = true
          controller.error(error)
        }
      },
      async cancel() {
        disconnect.abort()
        release()
        streamEnded = true
        await iterator.return?.()
      },
    }, { highWaterMark: 0 })
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
  }

  private async *followWorkspaceFileChanges(
    id: SessionId, signal: AbortSignal, overflow: () => void,
  ): AsyncIterable<WorkspaceFileWatchFrame> {
    signal.throwIfAborted()
    let follower: WorkspaceFileObservationQueue | undefined
    const stop = (): void => {
      follower?.close()
      if (follower !== undefined) this.workspaceFileFollowers.delete(follower)
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      const fs = this.requireFileSystem()
      const rootPath = await this.workspaceFileRoot(id, signal)
      const root = await fs.resolve(rootPath, { signal })
      if (signal.aborted) return
      follower = new WorkspaceFileObservationQueue(this.config.maxFollowBufferBytes, fs, root, overflow)
      this.workspaceFileFollowers.add(follower)
      yield { kind: 'ready' }
      for await (const frame of follower.read(signal)) yield frame
    } finally {
      signal.removeEventListener('abort', stop)
      stop()
    }
  }

  private async finishFollow(id: SessionId, feed: NativeSessionFeed | undefined): Promise<void> {
    const titles = this.selections.titles
    if (feed === undefined || titles === undefined) return
    const owner = this.active.owners().find(candidate => candidate.session.id === id
      && candidate.invocation === 'root' && candidate.writerAvailable)
    if (owner === undefined) return
    try { this.executor.rootExecution.capture(owner) }
    catch { return }
    const remove = owner.onEvent((event) => {
      if (event.type === 'session/title') feed.push({ type: 'title-updated' })
    })
    try { await titles.drainOwner(owner) }
    finally { remove() }
  }

  private async command(payload: unknown, signal: AbortSignal): Promise<unknown> {
    const request = z.strictObject({
      sessionId: z.string().min(1).max(256),
      line: z.string().min(1).max(this.config.maxPromptChars),
    }).parse(payload)
    const id = SessionId(request.sessionId)
    const commands = this.selections.commands
    const scope = this.selections.commandScope
    const parsed = commands?.parse(request.line)
    if (commands === undefined || scope === undefined || parsed === undefined) {
      throw new Error('native web session: command must be an available slash command')
    }
    if (!commands.list(scope).some(command => command.name === parsed.name)) {
      throw new Error(`native web session: command /${parsed.name} is unavailable`)
    }
    this.releaseFinishedTurn(id)
    if (this.turns.has(id)) throw new Error('native web session: command requires an idle Session')
    const route = await this.routeForSession(id, signal)
    const execution = await this.executor.executeSessionOperation({ id, resume: true, route }, async (owner, accepted) => {
      this.releaseFinishedTurn(id)
      if (this.turns.has(id)) throw new Error('native web session: command requires an idle Session')
      if (this.executor.rootExecution.capture(owner).id !== route) {
        throw new Error('native web session: command requires this Program root owner')
      }
      if (!commands.list(owner.agent.scope).some(command => command.name === parsed.name)) {
        throw new Error(`native web session: command /${parsed.name} is unavailable to this root owner`)
      }
      const result = await commands.dispatch({
        agent: owner.agent,
        session: owner.session,
        line: request.line,
        attachments: [],
        signal: accepted,
      })
      if (result === undefined) throw new Error(`native web session: command /${parsed.name} is no longer available`)
      // A handler that queues input leaves the idle Session to the Host's turn admission.
      const queued = owner.messages('next-turn').length > 0 || owner.messages('next-step').length > 0
      return { result, queued }
    }, signal)
    if (execution.queued) await this.admitWebTurn({ id, resume: true, route, feed: true, awaitBaseline: true }, signal)
    return execution.result
  }

  private async commandCatalog(id: SessionId, signal: AbortSignal): Promise<unknown> {
    const commands = this.selections.commands
    const scope = this.selections.commandScope
    if (commands === undefined || scope === undefined) throw new Error('native web session: command catalog is unavailable')
    const visibleNames = new Set(commands.list(scope).map(command => command.name))
    const route = await this.routeForSession(id, signal)
    return this.executor.executeSessionOperation({ id, resume: true, route }, (owner) => {
      if (this.executor.rootExecution.capture(owner).id !== route) {
        throw new Error('native web session: command catalog requires this Program root owner')
      }
      return Promise.resolve({ commands: commands.list(owner.agent.scope).filter(command => visibleNames.has(command.name)) })
    }, signal)
  }

  private async submit(payload: unknown, target: 'next-turn' | 'next-step', signal: AbortSignal): Promise<NativeSubmissionAcknowledgement> {
    const request = z.strictObject({
      sessionId: z.string().min(1).max(256),
      prompt: z.string().min(1).max(this.config.maxPromptChars).optional(),
      content: nativeWebSubmissionPartSchema.array().optional(),
      requestId: z.string().min(1).max(256),
    }).parse(payload)
    if ((request.prompt === undefined) === (request.content === undefined)) {
      throw new TypeError('native web session: provide either prompt text or ordered content')
    }
    const content: NativeWebSubmissionPart[] = request.content === undefined
      ? [{ type: 'text', text: request.prompt as string }]
      : request.content.map(nativeWebInputPart)
    if (content.length === 0 || content.every(part => part.type === 'text' && part.text.length === 0)
      || content.reduce((sum, part) => sum + (part.type === 'text' ? part.text.length : 0), 0) > this.config.maxPromptChars) {
      throw new TypeError('native web session: submission content is empty or exceeds configured limits')
    }
    const id = SessionId(request.sessionId)
    const turn = this.turns.get(id)
    const owner = this.active.owners().find(candidate => candidate.session.id === id
      && candidate.invocation === 'root' && candidate.writerAvailable)
    if (turn === undefined || turn.settled || turn.controller.signal.aborted || owner === undefined) {
      throw new Error('native web session: queued submission requires an active browser turn')
    }
    this.executor.rootExecution.capture(owner)
    const requestId = brandString<NativeSubmissionRequestId>(request.requestId)
    if (turn.submissions.has(requestId)) throw new Error('native web session: duplicate submission request id')
    turn.submissions.set(requestId, 'submitting')
    try {
      const receiptIds = content.filter((part): part is Extract<NativeWebSubmissionPart, { readonly type: 'file' }> => part.type === 'file')
        .map(part => part.receiptId)
      const promptParts = content.filter((part): part is NativeWebPromptPart => part.type !== 'file')
      const hasImages = promptParts.some(part => part.type === 'image')
      let admitted: readonly ContentBlock[]
      const message = (files: readonly NativeStagedFileBlock[]) => freezeMessage({ id: MessageId(request.requestId), role: 'user' as const,
        source: { kind: 'user' as const }, content: nativeSubmissionContent(content, admitted, files) })
      if (!hasImages) admitted = promptParts as readonly ContentBlock[]
      else {
        const attachments = this.selections.attachments
        const directory = this.selections.directory
        if (attachments === undefined || directory === undefined) throw new Error('native web session: image input is unavailable')
        const selection = await this.selections.models?.selection.state(owner, signal)
        const selected = selection?.next ?? this.selections.defaultModel?.()
          ?? { provider: this.config.provider, model: this.config.model }
        const info = await directory.resolve(selected.provider, selected.model, signal)
        if (!info.inputModalities?.includes('image')) throw new Error('native web session: selected model does not accept images')
        admitted = await attachments.admitPromptContent(promptParts)
        signal.throwIfAborted()
      }
      if (receiptIds.length === 0) await owner.enqueue(message([]), target, true, signal)
      else await this.executor.rootExecution.stagedFiles.enqueue({ owner, receiptIds, target, wake: true, signal,
        createMessage: files => message(files) })
    } catch (error: unknown) {
      if (turn.submissions.get(requestId) === 'submitting') turn.submissions.delete(requestId)
      throw error
    }
    return { requestId, placement: target === 'next-turn' ? 'queued' : 'steering', status: 'accepted' }
  }

  private async dequeue(payload: unknown, signal: AbortSignal): Promise<{ requestId: NativeSubmissionRequestId }> {
    const request = z.strictObject({ sessionId: z.string().min(1).max(256), requestId: z.string().min(1).max(256) }).parse(payload)
    const id = SessionId(request.sessionId)
    const messageId = MessageId(request.requestId)
    const remove = async (owner: NativeActiveSessionOwner): Promise<{ requestId: NativeSubmissionRequestId }> => {
      for (const target of ['next-turn', 'next-step'] as const) {
        if (owner.messages(target).some(message => message.id === messageId)) {
          await owner.remove([messageId], target, signal)
          return { requestId: brandString<NativeSubmissionRequestId>(request.requestId) }
        }
      }
      throw new Error('native web session: pending submission not found')
    }
    const owner = this.active.owners().find(candidate => candidate.session.id === id
      && candidate.invocation === 'root' && candidate.writerAvailable)
    if (owner !== undefined) {
      this.executor.rootExecution.capture(owner)
      return remove(owner)
    }
    if (await this.persistence.stat(id, { signal }) === undefined) throw new Error('native web session: unknown Session')
    const route = await this.routeForSession(id, signal)
    return this.executor.executeSessionOperation({ id, resume: true, route }, remove, signal)
  }

  private async editSubmission(payload: unknown, signal: AbortSignal): Promise<NativeSubmissionEditResult> {
    const request = z.strictObject({
      sessionId: z.string().min(1).max(256), requestId: z.string().min(1).max(256),
      text: z.string().min(1).max(this.config.maxPromptChars),
    }).parse(payload)
    if (request.text.trim().length === 0) throw new Error('native web session: edited submission text must not be blank')
    const id = SessionId(request.sessionId)
    const messageId = MessageId(request.requestId)
    const content: readonly TextBlock[] = [{ type: 'text', text: request.text }]
    const edit = async (owner: NativeActiveSessionOwner): Promise<NativeSubmissionEditResult> => {
      if (owner.session.id !== id || owner.invocation !== 'root' || !owner.writerAvailable
        || this.active.owner(owner.agent, owner.session) !== owner) {
        throw new Error('native web session: submission edit requires the exact root Session owner')
      }
      this.executor.rootExecution.capture(owner)
      const result = await owner.editPendingText(messageId, content, signal)
      return { requestId: brandString<NativeSubmissionRequestId>(request.requestId), outcome: result.kind }
    }
    const owner = this.active.owners().find(candidate => candidate.session.id === id
      && candidate.invocation === 'root' && candidate.writerAvailable)
    if (owner !== undefined) return edit(owner)
    if (await this.persistence.stat(id, { signal }) === undefined) throw new Error('native web session: unknown Session')
    const route = await this.routeForSession(id, signal)
    return this.executor.executeSessionOperation({ id, resume: true, route }, edit, signal)
  }

  private async promoteSubmission(payload: unknown, signal: AbortSignal): Promise<NativeSubmissionPromotionResult> {
    const request = z.strictObject({ sessionId: z.string().min(1).max(256),
      requestId: z.string().min(1).max(256) }).parse(payload)
    const id = SessionId(request.sessionId)
    const turn = this.turns.get(id)
    const owner = this.active.owners().find(candidate => candidate.session.id === id
      && candidate.invocation === 'root' && candidate.writerAvailable)
    if (turn === undefined || turn.settled || turn.controller.signal.aborted || owner === undefined) {
      throw new Error('native web session: submission promotion requires an active browser turn')
    }
    this.executor.rootExecution.capture(owner)
    const requestId = brandString<NativeSubmissionRequestId>(request.requestId)
    const result = await owner.promotePending(MessageId(request.requestId), signal)
    return { requestId, outcome: result.kind }
  }

  private async pendingSubmissions(id: SessionId, signal: AbortSignal): Promise<NativeSubmissionsSnapshot> {
    const owner = this.active.owners().find(candidate => candidate.session.id === id
      && candidate.invocation === 'root' && candidate.writerAvailable)
    if (owner !== undefined) {
      this.executor.rootExecution.capture(owner)
      return this.projectPendingSubmissions(owner, signal)
    }
    if (await this.persistence.stat(id, { signal }) === undefined) throw new Error('native web session: unknown Session')
    const route = await this.routeForSession(id, signal)
    return this.executor.executeSessionOperation({ id, resume: true, route }, activeOwner =>
      this.projectPendingSubmissions(activeOwner, signal), signal, { admission: 'shared-read' })
  }

  private async projectPendingSubmissions(owner: NativeActiveSessionOwner, signal: AbortSignal): Promise<NativeSubmissionsSnapshot> {
    const events = await owner.readEvents({ signal })
    let inbox: NativeInboxState = { 'next-turn': [], 'next-step': [] }
    for (const event of events) inbox = foldNativeInboxEvent(inbox, event)
    const submissions: readonly NativePendingSubmission[] = [
      ...inbox['next-turn'].map(message => ({ requestId: brandString<NativeSubmissionRequestId>(message.id),
        placement: 'queued' as const, status: 'accepted' as const, message })),
      ...inbox['next-step'].map(message => ({ requestId: brandString<NativeSubmissionRequestId>(message.id),
        placement: 'steering' as const, status: 'accepted' as const, message })),
    ]
    return { throughSeq: events.at(-1)?.seq ?? -1, submissions }
  }

  /** Deliver one Native filesystem observation to every open Session file feed.
   * @param target - resolved filesystem target.
   * @param observation - observed presence or absence and its version.
   */
  observeWorkspaceFile(target: FsTarget, observation: FsObservation): void {
    for (const follower of this.workspaceFileFollowers) follower.push([target, observation])
  }

  private requireFileSystem(): FileSystemOperations {
    if (this.fileSystem === undefined) throw new Error('native Session workspace files are unavailable')
    return this.fileSystem
  }

  private async workspaceSessionHeader(id: SessionId, signal: AbortSignal): Promise<SessionHeader> {
    const owner = this.active.owners().find(candidate => candidate.session.id === id)
    const header = owner?.session.header ?? (await this.persistence.stat(id, { signal }))?.header
    if (header === undefined) throw new Error('native web session: unknown Session')
    return header
  }

  private async workspaceFileRoot(id: SessionId, signal: AbortSignal): Promise<string> {
    const header = await this.workspaceSessionHeader(id, signal)
    return header.cwd ?? this.workspaceForSession(id)?.path ?? this.config.cwd
  }

  private async sourceControlRoot(id: SessionId, signal: AbortSignal): Promise<{ cwd: string; target: FsTarget } | undefined> {
    const header = await this.workspaceSessionHeader(id, signal)
    const workspace = this.workspaceForSession(id)
    const cwd = header.cwd ?? workspace?.path ?? this.config.cwd
    if (header.origin === 'subagent' || (cwd !== this.config.cwd && cwd !== workspace?.path)) return undefined
    const fs = this.fileSystem
    const admitted = fs?.hostPathFor(cwd)
    if (fs === undefined || admitted === undefined || !isAbsolute(admitted)) return undefined
    const target = await fs.resolve(cwd, { signal })
    const mapped = fs.hostPathFor(fs.processPath(target))
    if (mapped === undefined || mapped !== fs.processPath(target)) return undefined
    if (cwd !== this.config.cwd) {
      if (resolve(admitted) !== mapped) return undefined
      try {
        const routeId = await this.routeForSession(id, signal, header)
        const route = this.executor.rootExecution.resolve(routeId)
        if (route.workspaceId !== workspace?.id || route.configuration.cwd !== mapped) return undefined
      } catch {
        signal.throwIfAborted()
        return undefined
      }
    }
    if (await realpath(admitted) !== mapped || !(await stat(mapped)).isDirectory()) return undefined
    signal.throwIfAborted()
    return { cwd: mapped, target }
  }

  private async readUntrackedSourceFile(root: FsTarget, path: string, limit: number, signal: AbortSignal,
  ): Promise<{ bytes: Buffer; executable: boolean }> {
    const fs = this.requireFileSystem()
    const cwd = fs.processPath(root)
    const target = await fs.resolve(path, { cwd, signal })
    if (!fs.contains(root, target) || (await fs.lstat(path, { cwd }, signal))?.type !== 'file') {
      throw new Error('Expected a regular file inside the Session workspace')
    }
    const absolute = fs.hostPathFor(fs.processPath(target))
    if (absolute === undefined || absolute !== fs.processPath(target)) throw new Error('Expected a local file')
    signal.throwIfAborted()
    const file = await open(absolute, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
    try {
      const { info } = await this.verifyWorkspaceFileHandle(root, target, file, signal)
      if (!info.isFile()) throw new Error('Expected a regular file')
      const bytes = Buffer.allocUnsafe(limit)
      let offset = 0
      while (offset < limit) {
        signal.throwIfAborted()
        const { bytesRead } = await file.read(bytes, offset, limit - offset, offset)
        if (bytesRead === 0) break
        offset += bytesRead
      }
      signal.throwIfAborted()
      return { bytes: bytes.subarray(0, offset), executable: (info.mode & 0o100n) !== 0n }
    } finally {
      await file.close()
    }
  }

  private async sourceControlRequest(endpoint: string, payload: unknown, requestSignal: AbortSignal): Promise<unknown> {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(sourceControlDeadlineMs)])
    if (endpoint === 'session/scm/status') {
      const { sessionId: id } = sourceControlStatusRequest.parse(payload)
      const root = await this.sourceControlRoot(sessionId(id), signal)
      return root === undefined ? { kind: 'unavailable', reason: 'unsupported-workspace' } : gitWorkspaceStatus(root.cwd, signal)
    }
    const { sessionId: id, change } = sourceControlDiffRequest.parse(payload)
    const root = await this.sourceControlRoot(sessionId(id), signal)
    if (root === undefined) throw new Error('Session workspace does not support Git inspection')
    return gitWorkspaceDiff(root.cwd, change, (path, limit) => this.readUntrackedSourceFile(root.target, path, limit, signal), signal)
  }

  private async inspectWorkspaceFilePath(rootPath: string, path: string, signal: AbortSignal, allowRoot = false): Promise<{
    readonly root: FsTarget
    readonly target: FsTarget
    readonly entry: FsPathInfo
  }> {
    const fs = this.requireFileSystem()
    const acceptedPath = workspaceFilePath(path, allowRoot)
    const root = await fs.resolve(rootPath, { signal })
    const rootListing = allowRoot && acceptedPath === '.'
    const entry = await fs.lstat(rootListing ? fs.processPath(root) : acceptedPath,
      rootListing ? undefined : { cwd: rootPath }, signal)
    if (entry === undefined) throw new Error(`no entry at "${path}"`)
    const target = rootListing ? root : await fs.resolve(acceptedPath, { cwd: rootPath, signal })
    if (!fs.contains(root, target)) throw new Error(`"${path}" is outside the Session workspace`)
    return { root, target, entry }
  }

  private async locateWorkspaceFile(rootPath: string, path: string, signal: AbortSignal): Promise<{
    readonly root: FsTarget
    readonly target: FsTarget
  }> {
    const located = await this.inspectWorkspaceFilePath(rootPath, path, signal)
    if (located.entry.type !== 'file') throw new Error(`"${path}" is a ${located.entry.type}`)
    return { root: located.root, target: located.target }
  }

  private async verifyWorkspaceFileHandle(
    root: FsTarget, target: FsTarget, file: FileHandle, signal: AbortSignal,
  ): Promise<{ readonly info: BigIntStats; readonly path: string }> {
    const fs = this.requireFileSystem()
    signal.throwIfAborted()
    const opened = await file.stat({ bigint: true })

    if (process.platform === 'linux') {
      const descriptorPath = await readlink(`/proc/self/fd/${file.fd}`)
      const resolved = await fs.resolve(descriptorPath, { signal })
      if (!fs.contains(root, resolved)) throw new Error('opened file is outside the Session workspace')
      return { info: opened, path: fs.processPath(resolved) }
    }

    const path = await realpath(fs.processPath(target))
    const resolved = await fs.resolve(path, { signal })
    if (!fs.contains(root, resolved)) throw new Error('opened file is outside the Session workspace')

    const currentFile = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    try {
      const current = await currentFile.stat({ bigint: true })
      if (opened.dev !== current.dev || opened.ino !== current.ino) {
        throw new Error('workspace file changed while opening')
      }
      if (await realpath(path) !== path) throw new Error('opened file path changed while opening')
    } finally {
      await currentFile.close()
    }
    return { info: opened, path }
  }

  private async openWorkspaceFile(
    root: FsTarget, target: FsTarget, signal: AbortSignal, directory = false,
  ): Promise<{ readonly file: FileHandle; readonly info: BigIntStats; readonly path: string }> {
    signal.throwIfAborted()
    const path = this.requireFileSystem().processPath(target)
    const flags = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
      | (directory ? fsConstants.O_DIRECTORY : 0)
    const file = await open(path, flags)
    try {
      const { info, path } = await this.verifyWorkspaceFileHandle(root, target, file, signal)
      return { file, info, path }
    } catch (error: unknown) {
      await file.close()
      throw error
    }
  }

  private workspaceFileStat(target: FsTarget, info: BigIntStats): WorkspaceFileStat {
    return {
      absolutePath: this.requireFileSystem().processPath(target),
      version: FsVersion(`${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`),
      bytes: Number(info.size),
    }
  }

  private resolveWorkspaceFileRange(range: WorkspaceFileRange): { offset: number; limit: number } {
    const offset = range.offset ?? 1
    const limit = range.limit ?? this.config.workspaceFiles.maxLines
    if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1
      || limit > this.config.workspaceFiles.maxLines || !Number.isSafeInteger(offset + limit - 1)) {
      throw new TypeError('native Session file range is outside its configured limits')
    }
    return { offset, limit }
  }

  private async cutWorkspaceFilePage(file: FileHandle, offset: number, limit: number, signal: AbortSignal, path: string): Promise<{
    readonly text: string
    readonly lines: number
    readonly eof: boolean
  }> {
    return cutWorkspaceFilePage(workspaceFileText(file, signal, path), offset, limit, this.config.workspaceFiles.maxBytes, path)
  }

  private async workspaceDirectoryNames(
    root: FsTarget, target: FsTarget, signal: AbortSignal,
  ): Promise<{ readonly cwd: string; readonly names: string[]; readonly file?: FileHandle }> {
    const fs = this.requireFileSystem()
    if (process.platform === 'win32') {
      const path = fs.processPath(target)
      const directory = await opendir(path)
      try {
        const resolved = await fs.resolve(path, { signal })
        if (!fs.contains(root, resolved)) throw new Error('opened directory is outside the Session workspace')
        const opened = await stat(fs.processPath(resolved), { bigint: true })
        if (!opened.isDirectory()) throw new Error('opened path is not a directory')
        const names: string[] = []
        while (true) {
          const entry = await directory.read()
          if (entry === null) break
          names.push(entry.name)
        }
        const current = await fs.resolve(path, { signal })
        if (!fs.contains(root, current)) throw new Error('opened directory is outside the Session workspace')
        const currentInfo = await stat(fs.processPath(current), { bigint: true })
        if (opened.dev !== currentInfo.dev || opened.ino !== currentInfo.ino) {
          throw new Error('workspace directory changed while listing')
        }
        return { cwd: fs.processPath(resolved), names }
      } finally {
        await directory.close()
      }
    }
    const { file, info, path } = await this.openWorkspaceFile(root, target, signal, true)
    try {
      if (!info.isDirectory()) throw new Error('opened path is not a directory')
      const cwd = process.platform === 'linux' ? `/proc/self/fd/${file.fd}` : path
      const names = await readdir(cwd)
      if (process.platform === 'darwin') {
        const current = await stat(path, { bigint: true })
        if (info.dev !== current.dev || info.ino !== current.ino) {
          throw new Error('workspace directory changed while listing')
        }
      }
      return { cwd, names, file }
    } catch (error: unknown) {
      await file.close()
      throw error
    }
  }

  /**
   * Rank `@`-mention candidates inside one Session's workspace.
   *
   * The ranking, directory descent, exclusion set and result cap all belong to
   * the file-reference Provider: it owns the bounded index and reuses it across
   * a turn of typing. This endpoint therefore contributes only the authorization
   * step (resolving the exact live Agent and Session) and never reads file
   * contents or walks the tree itself.
   *
   * Only a root invocation may search: a subagent session has no composer of its
   * own, and widening this would let it enumerate files it cannot otherwise see.
   * @param id - Session whose workspace bounds discovery.
   * @param query - path text after `@` or `@"`; empty lists the workspace root.
   * @param signal - caller cancellation.
   * @returns ranked workspace-relative candidates, or none when no Provider is installed.
   */
  private async searchWorkspaceFiles(id: SessionId, query: string, signal: AbortSignal): Promise<{
    readonly candidates: readonly { readonly path: string; readonly kind: 'file' | 'directory' }[]
  }> {
    const fileReferences = this.selections.fileReferences
    if (fileReferences === undefined) return { candidates: [] }
    const owner = this.active.owners().find(candidate => candidate.session.id === id && candidate.invocation === 'root')
    if (owner === undefined) throw new Error('native web session: file search requires an attached root owner')
    if (this.active.owner(owner.agent, owner.session) !== owner) {
      throw new Error('native web session: file search lost its exact root owner')
    }
    signal.throwIfAborted()
    const candidates = await fileReferences.list(owner.agent, owner.session, query, signal)
    return {
      candidates: candidates.map(candidate => ({ path: candidate.path, kind: candidate.kind })),
    }
  }

  private async listWorkspaceFiles(id: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing> {
    const rootPath = await this.workspaceFileRoot(id, signal)
    const located = await this.inspectWorkspaceFilePath(rootPath, path, signal, true)
    if (located.entry.type !== 'directory') throw new Error(`"${path}" is a ${located.entry.type}`)
    const fs = this.requireFileSystem()
    const directory = await this.workspaceDirectoryNames(located.root, located.target, signal)
    try {
      const children = []
      for (const name of directory.names.sort((left, right) => left.localeCompare(right))) {
        const target = await fs.resolve(name, { cwd: directory.cwd, signal })
        if (!fs.contains(located.root, target)) throw new Error(`"${name}" resolves outside the Session workspace`)
        const child = await fs.stat(target, signal)
        children.push({ name, type: child?.type ?? 'other', target, ...(child?.size === undefined ? {} : { size: child.size }) })
      }
      const entries = children.slice(0, this.config.workspaceFiles.maxEntries).map(workspaceFileEntry)
      return { path: workspacePathOf(fs, located.root, located.target), entries, truncated: children.length > entries.length }
    } finally {
      await directory.file?.close()
    }
  }

  private async statWorkspaceFile(id: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileStat> {
    const rootPath = await this.workspaceFileRoot(id, signal)
    const { root, target } = await this.locateWorkspaceFile(rootPath, path, signal)
    const { file, info } = await this.openWorkspaceFile(root, target, signal)
    try {
      if (!info.isFile()) throw new Error(`"${path}" is not a regular file`)
      return this.workspaceFileStat(target, info)
    } finally {
      await file.close()
    }
  }

  private async readWorkspaceFile(id: SessionId, path: string, range: WorkspaceFileRange, signal: AbortSignal): Promise<WorkspaceFileText> {
    const rootPath = await this.workspaceFileRoot(id, signal)
    const { root, target } = await this.locateWorkspaceFile(rootPath, path, signal)
    const { offset, limit } = this.resolveWorkspaceFileRange(range)
    const { file, info } = await this.openWorkspaceFile(root, target, signal)
    try {
      if (!info.isFile()) throw new Error(`"${path}" is not a regular file`)
      const page = await this.cutWorkspaceFilePage(file, offset, limit, signal, path)
      if (page.text.includes(String.fromCharCode(0))) throw new Error(`"${path}" is not text`)
      return { ...this.workspaceFileStat(target, info), offset, text: page.text, lines: page.lines, eof: page.eof }
    } finally {
      await file.close()
    }
  }

  private async readAllWorkspaceFileAtRoot(rootPath: string, path: string, signal: AbortSignal): Promise<WorkspaceFileBytes> {
    const { root, target } = await this.locateWorkspaceFile(rootPath, path, signal)
    const limit = this.config.workspaceFiles.maxFileBytes
    const { file, info } = await this.openWorkspaceFile(root, target, signal)
    try {
      if (!info.isFile()) throw new Error(`"${path}" is not a regular file`)
      if (info.size > BigInt(limit)) throw new Error(`"${path}" exceeds the ${limit} byte file cap`)
      const bytes = Buffer.allocUnsafe(limit + 1)
      let bytesRead = 0
      while (bytesRead < bytes.length) {
        signal.throwIfAborted()
        const result = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead)
        if (result.bytesRead === 0) break
        bytesRead += result.bytesRead
      }
      if (bytesRead > limit) throw new Error(`"${path}" exceeds the ${limit} byte file cap`)
      return { ...this.workspaceFileStat(target, info), offset: 0,
        data: bytes.subarray(0, bytesRead).toString('base64'), eof: true }
    } finally {
      await file.close()
    }
  }

  private async readAllWorkspaceFile(id: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileBytes> {
    return this.readAllWorkspaceFileAtRoot(await this.workspaceFileRoot(id, signal), path, signal)
  }

  private async readRelatedWorkspaceFile(
    id: SessionId, path: string, relativePath: string, signal: AbortSignal,
  ): Promise<WorkspaceFileBytes> {
    const rootPath = await this.workspaceFileRoot(id, signal)
    const basePath = workspaceFilePath(path)
    const relatedPath = workspaceFilePath(relativePath)
    const fs = this.requireFileSystem()
    const { root, target } = await this.locateWorkspaceFile(rootPath, basePath, signal)
    const resolved = posix.normalize(posix.join(posix.dirname(workspacePathOf(fs, root, target)), relatedPath))
    return this.readAllWorkspaceFileAtRoot(rootPath, resolved, signal)
  }

  private async workspaceFileRequest(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
    if (endpoint === 'session/files/list') {
      const request = nativeWorkspaceFileList.parse(payload)
      return this.listWorkspaceFiles(sessionId(request.sessionId), request.path, signal)
    }
    if (endpoint === 'session/files/stat') {
      const request = nativeWorkspaceFilePath.parse(payload)
      return this.statWorkspaceFile(sessionId(request.sessionId), request.path, signal)
    }
    if (endpoint === 'session/files/read') {
      const request = nativeWorkspaceFileRead.parse(payload)
      const range: WorkspaceFileRange = {
        ...request.range.offset === undefined ? {} : { offset: request.range.offset },
        ...request.range.limit === undefined ? {} : { limit: request.range.limit },
      }
      return this.readWorkspaceFile(sessionId(request.sessionId), request.path, range, signal)
    }
    if (endpoint === 'session/files/read-all') {
      const request = nativeWorkspaceFilePath.parse(payload)
      return this.readAllWorkspaceFile(sessionId(request.sessionId), request.path, signal)
    }
    if (endpoint === 'session/files/read-related') {
      const request = nativeWorkspaceFileRelated.parse(payload)
      return this.readRelatedWorkspaceFile(sessionId(request.sessionId), request.path, request.relativePath, signal)
    }
    if (endpoint === 'session/files/search') {
      const request = nativeWorkspaceFileSearch.parse(payload)
      return this.searchWorkspaceFiles(sessionId(request.sessionId), request.query, signal)
    }
    throw new Error('native Session workspace file endpoint is unsupported')
  }

  /** Read only an image already recorded in this Program's workspace Session.
   * @param request - authenticated image lookup with Session and attachment identities.
   * @returns verified raster bytes; caller-supplied paths and references are never accepted.
   */
  async image(request: Request): Promise<Response> {
    return this.controls.run(request.signal, async (signal) => {
      const fields = z.strictObject({ sessionId: z.string().min(1).max(256), attachmentId: z.string().min(1) }).parse(await request.json())
      const id = sessionId(fields.sessionId)
      const attachments = this.selections.attachments
      if (attachments === undefined) return new Response(null, { status: 404 })
      const history = await readNativeSessionHistory(id, {
        active: this.active, persistence: this.persistence, maxHistoryEvents: this.config.maxHistoryEvents,
        label: 'native web image', onCleanupFailure: (error) => { this.controls.recordCleanupFailure(error) },
      }, signal)
      const workspace = this.workspaceForSession(id)
      if (history.header.cwd !== this.config.cwd && history.header.cwd !== workspace?.path) return new Response(null, { status: 403 })
      const image = history.events.flatMap(event => isAppendSurfaceEvent(event) ? deriveEventMessage(event)?.content ?? [] : [])
        .flatMap(block => block.type === 'tool-result' ? block.content : [block])
        .find(block => block.type === 'image' && block.attachment.attachmentId === fields.attachmentId)
      if (image?.type !== 'image') return new Response(null, { status: 404 })
      if (image.attachment.bytes > attachments.imageLimits.maxImageBytes) return new Response(null, { status: 413 })
      const stored = await attachments.readImage(image.attachment, signal)
      signal.throwIfAborted()
      return new Response(new Uint8Array(stored.data), { headers: {
        'Content-Type': stored.ref.mediaType, 'Content-Length': String(stored.data.byteLength), 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      } })
    })
  }

  private canOpenPath(): boolean {
    return this.config.nativeOpen ?? canOpenNativePath()
  }

  /**
   * Report the serving desktop's file-open capability for Declared files.
   * @returns Host name, availability, and the platform file manager.
   */
  presentHost(): Response {
    const fileManager = nativeFileManager()
    return Response.json({ name: hostname(), available: fileManager !== null && this.canOpenPath(), fileManager },
      { headers: { 'cache-control': 'no-store' } })
  }

  /**
   * Open or reveal one file declared by a durable `deliverables/presented` event.
   *
   * Coordinates come from the browser and are re-read from the Session log: the
   * request never supplies the path itself. The resolved target must stay inside
   * the Session workspace and name a regular file.
   * @param request - authenticated POST with Session, event sequence, index, and action.
   * @returns 204 after the desktop opener accepts the path, or a typed refusal.
   */
  async presentOpen(request: Request): Promise<Response> {
    return this.controls.run(request.signal, async (signal) => {
      const query = new URL(request.url).searchParams
      const action = query.get('action') ?? 'open'
      const idText = query.get('sessionId')
      const seqText = query.get('seq')
      const indexText = query.get('index')
      if ((action !== 'open' && action !== 'reveal') || idText === null || seqText === null || indexText === null
        || !/^\d+$/.test(seqText) || !/^\d+$/.test(indexText)) {
        return new Response('Invalid declared-file action.', { status: 400 })
      }
      const seq = Number(seqText)
      const index = Number(indexText)
      if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(index)) return new Response('Invalid declared-file coordinates.', { status: 400 })
      if (!this.canOpenPath()) return new Response('Host desktop unavailable.', { status: 409 })
      const fs = this.fileSystem
      if (fs === undefined) return new Response('Host desktop unavailable.', { status: 409 })
      const reader = await this.persistence.open(sessionId(idText), 'read', { signal })
      let header: { readonly cwd?: string }
      let events: readonly SessionEvent[]
      try {
        header = reader.header
        events = (await reader.read(0, undefined, { signal })).events
      } finally {
        await reader.close()
      }
      signal.throwIfAborted()
      const event = events.find(candidate => candidate.seq === seq)
      if (event?.type !== 'deliverables/presented') return new Response('Declared file not found in this Session.', { status: 404 })
      const file = event.data.files[index]
      if (file === undefined || file.path.trim().length === 0) return new Response('Declared file not found in this Session.', { status: 404 })
      const root = header.cwd ?? this.config.cwd
      let hostPath: string | undefined
      try {
        const rootTarget = await fs.resolve(root, { signal })
        const target = await fs.resolve(file.path, { cwd: root, signal })
        if (!fs.contains(rootTarget, target)) return new Response('Declared file is outside the Session workspace.', { status: 422 })
        const info = await fs.stat(target, signal)
        if (info?.type !== 'file') return new Response('Declared file is unavailable.', { status: 404 })
        hostPath = fs.hostPathFor(fs.processPath(target))
      } catch (error: unknown) {
        signal.throwIfAborted()
        return new Response(error instanceof Error ? error.message : 'Declared file is unavailable.', { status: 404 })
      }
      if (hostPath === undefined) return new Response('Declared file has no Host path.', { status: 422 })
      try {
        if (action === 'reveal') await revealNativePath(hostPath, signal)
        else await openNativePath(hostPath, signal)
      } catch (error: unknown) {
        signal.throwIfAborted()
        return new Response(error instanceof Error ? error.message : 'Could not open declared file.', { status: 500 })
      }
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
    })
  }

  private async settle(payload: unknown, signal: AbortSignal): Promise<unknown> {
    const fields = object(payload)
    for (const key of Object.keys(fields)) if (!['sessionId', 'admissionId'].includes(key)) throw new Error('native web session: unexpected settlement field')
    const id = sessionId(fields.sessionId)
    const turn = this.turns.get(id)
    if (turn === undefined || fields.admissionId !== turn.admissionId || turn.settlement !== undefined) {
      throw new Error('native web session: unavailable turn settlement')
    }
    const settlement = new AbortController()
    turn.settlement = settlement
    try {
      return await this.settlements.run(signal, async (accepted) => {
        let abort!: () => void
        const disconnected = new Promise<never>((_resolve, reject) => {
          abort = (): void => { reject(accepted.reason instanceof Error ? accepted.reason
            : new Error(String(accepted.reason), { cause: accepted.reason })) }
          accepted.addEventListener('abort', abort, { once: true })
          if (accepted.aborted) abort()
        })
        let detach!: () => void
        const detached = new Promise<never>((_resolve, reject) => {
          detach = (): void => { reject(settlement.signal.reason instanceof Error ? settlement.signal.reason
            : new Error(String(settlement.signal.reason), { cause: settlement.signal.reason })) }
          settlement.signal.addEventListener('abort', detach, { once: true })
          if (settlement.signal.aborted) detach()
        })
        try { return await Promise.race([turn.done, disconnected, detached]) }
        finally {
          accepted.removeEventListener('abort', abort)
          settlement.signal.removeEventListener('abort', detach)
          if (accepted.aborted && turn.settlement === settlement) turn.orphaned = true
        }
      })
    } finally {
      if (signal.aborted && turn.settlement === settlement) turn.orphaned = true
      if (this.turns.get(id) === turn && turn.settlement === settlement) {
        turn.settlement = undefined
        // Keep a settled turn whose follow stream was never taken: the Client sends follow and
        // settlement as separate requests, so settlement can finish first. `follow` retires it.
        if (turn.settled && (turn.feed === undefined || turn.following || signal.aborted)) this.turns.delete(id)
      }
    }
  }

  private subagentHostDeps(): NativeWebSubagentHostDeps {
    return {
      active: this.active,
      persistence: this.persistence,
      subagents: this.selections.subagents,
      attachments: this.selections.attachments,
      executionFor: this.selections.executionFor,
      maxHistoryEvents: this.config.maxHistoryEvents,
      maxPromptChars: this.config.maxPromptChars,
      onCleanupFailure: (error) => { this.requests.recordCleanupFailure(error) },
      routeForSession: (id, signal, header) => this.routeForSession(id, signal, header),
      fork: (request, signal) => this.executor.rootExecution.fork(request, signal),
      executeSessionOperation: (request, operation, signal) => this.executor.executeSessionOperation(request, operation, signal),
    }
  }

  private readonly contextTokenPrices = (provider: string, model: string): LlmTokenPrices | undefined =>
    this.selections.directory?.tokenPrices?.(provider, model)

  private payloadHasSubagentAddress(payload: unknown): boolean {
    return payload !== null && typeof payload === 'object' && !Array.isArray(payload) && Object.hasOwn(payload, 'address')
  }

  private isSubagentControl(endpoint: string, payload: unknown): boolean {
    if (endpoint === 'session/fork' || endpoint === 'subagents/list' || endpoint === 'subagents/prompt'
      || endpoint === 'subagents/interruptByParent') return true
    return ['session/history', 'session/context', 'session/context-detail'].includes(endpoint) && this.payloadHasSubagentAddress(payload)
  }

  private async performSubagentControl(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
    const deps = this.subagentHostDeps()
    if (endpoint === 'session/fork') return forkNativeWebSession(deps, payload, signal)
    if (endpoint === 'subagents/list') return listNativeSubagents(deps, payload, signal)
    if (endpoint === 'subagents/prompt') return promptNativeSubagent(deps, payload, signal)
    if (endpoint === 'subagents/interruptByParent') return interruptNativeSubagent(deps, payload, signal)
    if (endpoint === 'session/history') return readAddressedSubagentHistory(deps, payload, signal)
    if (endpoint === 'session/context') {
      const { address, ...page } = contextChildPage.parse(payload)
      const history = await readAddressedSubagentHistory(deps, { address }, signal)
      return inspectNativeContext(history.events, history.inheritedEventCount, true, page, this.contextTokenPrices)
    }
    const { address, ...detail } = contextChildDetail.parse(payload)
    const history = await readAddressedSubagentHistory(deps, { address }, signal)
    return nativeContextDetail(history.events, detail)
  }

  private async subagentControl(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ConnectionRpcResult<unknown>> {
    try {
      const value = await this.requests.run(signal, accepted => this.performSubagentControl(endpoint, payload, accepted))
      return { ok: true, value }
    } catch (error: unknown) {
      if (signal.aborted) signal.throwIfAborted()
      if (error instanceof NativeHostControlError) {
        return { ok: false, error: { code: error.code, message: error.message, details: error.details } }
      }
      return { ok: false, error: { code: 'native/session', message: 'Session request failed.', details: {} } }
    }
  }

  private beginSubagentFeed(childId: SessionId, lastSeq: number, events: readonly SessionEvent[], signal: AbortSignal): Response {
    this.followers++
    const feed = new NativeSessionFeed(this.config.maxFollowBufferBytes, () => {})
    const childOwner = this.active.owners().find(owner => owner.session.id === childId)
    const removeEvent = childOwner?.onEvent((event) => { feed.push({ type: 'event', event }) }) ?? (() => {})
    const removeDetached = this.active.onDetached((owner) => {
      if (owner.session.id !== childId) return Promise.resolve()
      removeEvent()
      feed.finish()
      return Promise.resolve()
    })
    const release = (): void => {
      removeEvent()
      void removeDetached()
      this.followers--
    }
    try {
      feed.setBaseline(childId, lastSeq, events.slice(lastSeq + 1))
      if (childOwner === undefined) feed.finish()
    } catch (error: unknown) {
      release()
      throw error
    }
    return feed.response(signal, release)
  }

  /**
   * Follow one addressed subagent Session without acquiring its parent turn.
   * An invalid body is HTTP 409 before `maxFollowers` is consulted.
   * A parsed follow is HTTP 429 at that limit and does not read child history.
   * @param request - authenticated Fetch body with parent, child, mode, and cursor.
   * @returns SSE history tail, or a fixed failure before a stream is admitted.
   */
  async followSubagent(request: Request): Promise<Response> {
    const signal = AbortSignal.any([request.signal, this.lifetime, this.shutdown.signal])
    try {
      signal.throwIfAborted()
      const fields = parseNativeSubagentFollow(await request.json())
      if (this.followers + this.listFeeds.size >= this.config.maxFollowers) {
        return new Response('native Session follow: capacity reached', { status: 429 })
      }
      const history = await authorizeSubagentHistory(this.subagentHostDeps(), {
        kind: 'subagent', parentSessionId: fields.parentSessionId, childSessionId: fields.childSessionId, mode: fields.mode,
      }, signal)
      if (!nativeHistoryCursorFits(history.events, fields.lastSeq)) {
        return subagentFollowFailure('subagent/not-found', 'Subagent follow cursor is outside history.', {})
      }
      return this.beginSubagentFeed(fields.childSessionId, fields.lastSeq, history.events, signal)
    } catch (error: unknown) {
      if (error instanceof NativeHostControlError) return subagentFollowFailure(error.code, error.message, error.details)
      if (signal.aborted) signal.throwIfAborted()
      return subagentFollowFailure('native/session', 'Session request failed.', {})
    }
  }

  /** Handle an authenticated decoded Connection request.
   * @param endpoint - owned Session endpoint.
   * @param payload - unknown wire fields.
   * @param signal - real carrier request cancellation.
   * @returns success after durable settlement, or an explicit failure.
   */
  async handle(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ConnectionRpcResult<unknown>> {
    // Subagent control returns its own RPC failure and rethrows cancellation.
    // handle's catch would report that cancellation as native/session.
    if (this.isSubagentControl(endpoint, payload)) return this.subagentControl(endpoint, payload, signal)
    try {
      if (endpoint.startsWith('feedback/')) {
        return { ok: true, value: await this.requests.run(signal, async (accepted) => {
          if (endpoint === 'feedback/session-record') {
            const service = this.selections.sessionFeedback
            if (service === undefined) throw new Error('native web session: Session feedback is unavailable')
            const request = nativeSessionFeedbackRecord.parse(payload)
            const id = SessionId(request.sessionId)
            const entry: FeedbackRecord = { ...(request.text === undefined ? {} : { text: request.text }),
              ...(request.category === undefined ? {} : { category: request.category }) }
            const route = await this.routeForSession(id, accepted)
            return this.executor.executeSessionOperation({ id, resume: true, route },
              owner => service.record(owner, entry, accepted), accepted)
          }
          const service = this.selections.messageFeedback
          if (service === undefined) throw new Error('native web session: message feedback is unavailable')
          if (endpoint === 'feedback/message-list') {
            const request = nativeMessageFeedbackList.parse(payload)
            return service.list({ sessionId: SessionId(request.sessionId) } satisfies MessageFeedbackListRequest, accepted)
          }
          if (endpoint === 'feedback/message-put') {
            const request = nativeMessageFeedbackPut.parse(payload)
            const typed: MessageFeedbackPutRequest = { sessionId: SessionId(request.sessionId), messageId: MessageId(request.messageId),
              rating: request.rating,
              ...(request.note === undefined ? {} : { note: request.note }),
              ...(request.category === undefined ? {} : { category: request.category }),
              ifVersion: request.ifVersion as MessageFeedbackPutRequest['ifVersion'] }
            return service.put(typed, accepted)
          }
          if (endpoint === 'feedback/message-delete') {
            const request = nativeMessageFeedbackDelete.parse(payload)
            const typed: MessageFeedbackDeleteRequest = { sessionId: SessionId(request.sessionId),
              messageId: MessageId(request.messageId), ifVersion: request.ifVersion as MessageFeedbackDeleteRequest['ifVersion'] }
            return service.delete(typed, accepted)
          }
          throw new Error(`native web session: unsupported feedback endpoint ${endpoint}`)
        }) }
      }
      if (endpoint.startsWith('agent-presets/')) {
        return { ok: true, value: await this.controls.run(signal, accepted => this.agentPresets(endpoint, payload, accepted)) }
      }
      if (endpoint.startsWith('fleet/')) {
        const fleet = this.selections.fleet
        if (fleet === undefined) throw new Error('Fleet settings are unavailable in this profile')
        return { ok: true, value: await this.controls.run(signal, accepted => fleet.handle(endpoint, payload, async (id, admission) => {
          if (this.workspaceForSession(id) === undefined && !this.active.owners().some(owner => owner.session.id === id && owner.invocation === 'root')) {
            throw new Error('Fleet Session is outside the selected Workspace')
          }
          await this.routeForSession(id, admission)
        }, accepted)) }
      }
      if (endpoint.startsWith('settings/') || endpoint.startsWith('credentials/')) {
        return { ok: true, value: await this.controls.run(signal, accepted => this.configuration(endpoint, payload, accepted)) }
      }
      if (endpoint.startsWith('session/files/')) {
        return { ok: true, value: await this.requests.run(signal, accepted => this.workspaceFileRequest(endpoint, payload, accepted)) }
      }
      if (endpoint === 'session/scm/status' || endpoint === 'session/scm/diff') {
        return { ok: true, value: await this.requests.run(signal, accepted => this.sourceControlRequest(endpoint, payload, accepted)) }
      }
      if (endpoint === 'session/start') return { ok: true, value: await this.start(payload, signal) }
      if (endpoint === 'session/await') return { ok: true, value: await this.settle(payload, signal) }
      if (endpoint === 'session/attach') {
        return { ok: true, value: await this.requests.run(signal, accepted => this.attach(payload, accepted)) }
      }
      if (endpoint === 'session/command') return { ok: true, value: await this.requests.run(signal, accepted => this.command(payload, accepted)) }
      if (endpoint === 'session/context-overview') {
        const { sessionIds } = z.strictObject({
          sessionIds: z.array(z.string().min(1).max(256)).min(1).max(NATIVE_CONTEXT_OVERVIEW_PAGE),
        }).parse(payload)
        return { ok: true, value: await this.requests.run(signal, accepted => this.contextOverview(sessionIds.map(sessionId), accepted)) }
      }
      if (endpoint === 'session/queue' || endpoint === 'session/steer') {
        const target = endpoint === 'session/queue' ? 'next-turn' : 'next-step'
        return { ok: true, value: await this.requests.run(signal, accepted => this.submit(payload, target, accepted)) }
      }
      if (endpoint === 'session/dequeue') {
        return { ok: true, value: await this.requests.run(signal, accepted => this.dequeue(payload, accepted)) }
      }
      if (endpoint === 'session/submission/edit') {
        return { ok: true, value: await this.requests.run(signal, accepted => this.editSubmission(payload, accepted)) }
      }
      if (endpoint === 'session/submission/promote') {
        return { ok: true, value: await this.requests.run(signal, accepted => this.promoteSubmission(payload, accepted)) }
      }
      if (endpoint === 'session/prompt') {
        const acknowledged = await this.start(payload, signal)
        return { ok: true, value: await this.settle({ sessionId: object(payload).sessionId, ...acknowledged }, signal) }
      }
      const admission = endpoint === 'session/cancel' || endpoint === 'session/status' || endpoint === 'session/answer-human'
        || endpoint === 'session/mode-controls' || endpoint === 'session/permission-controls' ? this.controls
        : endpoint === 'session/submissions' ? this.submissionReads : this.requests
      return { ok: true, value: await admission.run(signal, async (accepted) => {
        const fields = object(payload)
        const allowed = ['session/list', 'session/create', 'session/model-controls', 'agent-presets/list'].includes(endpoint) ? []
          : endpoint === 'session/search' ? ['query', 'cursor']
            : endpoint === 'session/select-model' ? ['sessionId', 'selected', 'expectedRevision']
              : endpoint === 'session/select-preset' ? ['sessionId', 'preset', 'expectedRevision']
                : endpoint === 'session/select-plan-mode' ? ['sessionId', 'active']
                  : endpoint === 'session/select-permission' ? ['sessionId', 'preset']
                    : endpoint === 'session/rename-title' ? ['sessionId', 'title']
                      : endpoint === 'session/refresh-title' ? ['sessionId']
                        : endpoint === 'session/answer-human' ? ['sessionId', 'admissionId', 'id', 'answer']
                          : endpoint === 'session/cancel' ? ['sessionId', 'admissionId']
                            : endpoint === 'session/context-detail' ? ['sessionId', ...Object.keys(contextDetailSelect.shape)]
                              : endpoint === 'session/context' ? ['sessionId', ...Object.keys(contextPage.shape)]
                                : endpoint === 'session/history' ? ['sessionId', 'afterSeq'] : ['sessionId']
        for (const key of Object.keys(fields)) if (!allowed.includes(key)) throw new Error(`native web session: unexpected field ${key}`)
        if (endpoint === 'agent-presets/list') return this.agentPresetsList()
        if (endpoint === 'session/model-controls') {
          const defaultSelection = this.selections.defaultModel?.() ?? {
            provider: this.config.provider, model: this.config.model,
            ...this.config.reasoningEffort === undefined ? {} : { reasoningEffort: this.config.reasoningEffort },
          }
          return {
            catalog: this.selections.directory === undefined ? null : await this.selections.directory.catalog(defaultSelection, accepted),
            canSelectModel: this.selections.models !== undefined,
            images: this.selections.directory === undefined ? undefined : this.selections.attachments?.imageLimits,
            presets: this.selections.presets?.list().map(({ id, name, description }) => ({ id, name,
              ...description === undefined ? {} : { description } })) ?? [],
          }
        }
        if (endpoint === 'session/mode-controls') {
          const id = sessionId(fields.sessionId)
          const delegated = this.delegatedOwner(id)
          if (delegated !== undefined) return this.delegatedModeControls(delegated)
          const route = await this.routeForSession(id, accepted)
          return await this.executor.executeSessionOperation({ id, resume: true, route }, async (owner, operationSignal) => {
            const events = await owner.readEvents({ signal: operationSignal })
            const facts = foldNativeAgentPresetFacts(owner.session.header, events)
            const presets = this.selections.presets?.list() ?? []
            const planMode = this.selections.planMode
            const planState = planMode?.state(owner)
            return {
              current: facts.preset,
              options: this.modePresetOptions(facts.preset, facts.locked),
              revision: facts.revision,
              locked: facts.locked,
              canSelect: presets.length > 0 && !facts.locked,
              planMode: { available: planMode !== undefined, ...(planState === undefined
                ? { active: false }
                : { active: planState.active, ...planState.pending === undefined ? {} : { pending: planState.pending } }) },
            }
          }, accepted, { admission: 'shared-read' })
        }
        if (endpoint === 'session/permission-controls') {
          const id = sessionId(fields.sessionId)
          if (this.delegatedOwner(id) !== undefined) return { available: false, currentValue: null, options: [] }
          const route = await this.routeForSession(id, accepted)
          const permissions = this.selections.permissionPresets
          if (permissions === undefined) return { available: false, currentValue: null, options: [] }
          const controls = await this.executor.executeSessionOperation({ id, resume: true, route },
            (owner, operationSignal) => permissions.controls(owner, operationSignal), accepted)
          return { available: true, ...controls }
        }
        if (endpoint === 'session/select-plan-mode') {
          const id = sessionId(fields.sessionId)
          if (typeof fields.active !== 'boolean') throw new TypeError('native web session: plan mode must be boolean')
          const planMode = this.selections.planMode
          if (planMode === undefined) throw new Error('native web session: plan mode is unavailable')
          const route = await this.routeForSession(id, accepted)
          return await this.executor.executeSessionOperation({ id, resume: true, route },
            (owner, operationSignal) => planMode.select(owner, fields.active as boolean, operationSignal), accepted)
        }
        if (endpoint === 'session/select-permission') {
          const id = sessionId(fields.sessionId)
          if (typeof fields.preset !== 'string' || fields.preset.length === 0) throw new TypeError('native web session: invalid permission preset')
          const permissions = this.selections.permissionPresets
          if (permissions === undefined) throw new Error('native web session: permission presets are unavailable')
          const route = await this.routeForSession(id, accepted)
          await this.executor.executeSessionOperation({ id, resume: true, route },
            (owner, operationSignal) => permissions.apply(owner, fields.preset as string, operationSignal), accepted)
          return { changed: true }
        }
        if (endpoint === 'session/list') return this.listSessions(accepted)
        if (endpoint === 'session/search') return this.searchSessions(payload, accepted)
        if (endpoint === 'session/archive') {
          const registry = this.selections.workspaceRegistry
          if (registry === undefined) throw new Error('session archive is unsupported by this Host')
          const archiveId = sessionId(fields.sessionId)
          await registry.archiveSession(archiveId, accepted)
          accepted.throwIfAborted()
          this.publishListChange(archiveId)
          return { archived: true }
        }
        if (endpoint === 'session/create') {
          const id = SessionId(randomUUID())
          await this.executor.executeSessionOperation({ id, resume: false }, () => Promise.resolve(undefined), accepted)
          return { sessionId: id }
        }
        const id = sessionId(fields.sessionId)
        if (endpoint === 'session/rename-title' || endpoint === 'session/refresh-title') {
          const titles = this.selections.titles
          const route = await this.routeForSession(id, accepted)
          if (titles === undefined || !this.canManageTitle(id, route)) throw new Error('native web session: title changes are unavailable for this Session owner')
          if (endpoint === 'session/rename-title') {
            if (typeof fields.title !== 'string') throw new TypeError('native web session: title must be a string')
            await this.executor.executeSessionOperation({ id, resume: true, route },
              async (owner) => { await titles.rename(owner, fields.title as string) }, accepted)
          } else {
            await this.executor.executeSessionOperation({ id, resume: true, route },
              async (owner) => { await titles.refresh(owner, accepted) }, accepted)
          }
          return { changed: true }
        }
        if (endpoint === 'session/select-model' || endpoint === 'session/select-preset') {
          this.releaseFinishedTurn(id)
          if (this.turns.has(id)) throw new Error('native web session: selection requires an idle Session')
          const route = await this.routeForSession(id, accepted)
          const expectedRevision = fields.expectedRevision === null ? null
            : typeof fields.expectedRevision === 'number' ? SessionSeq(fields.expectedRevision)
              : (() => { throw new TypeError('native web session: invalid selection revision') })()
          if (endpoint === 'session/select-model') {
            const selection = this.selections.models
            if (selection === undefined) throw new Error('native web session: model selection is unavailable')
            const parsed = modelSelectionInput.parse(fields.selected)
            const selected = { provider: parsed.provider, model: parsed.model,
              ...parsed.reasoningEffort === undefined ? {} : { reasoningEffort: parsed.reasoningEffort } }
            await this.executor.executeSessionOperation({ id, resume: true, route },
              (owner, effective) => {
                const execution = selection.executionFor(owner.agent)
                const commit = (signal: AbortSignal) => selection.selection.select(owner, { selected, expectedRevision }, signal)
                // Cold operations hold maintenance already; retained owners need idle admission.
                return execution.status === 'maintenance' ? commit(effective)
                  : execution.runMaintenance(signal => commit(AbortSignal.any([effective, signal])))
              }, accepted)
          } else {
            if (this.selections.presets === undefined) throw new Error('native web session: preset selection is unavailable')
            if (typeof fields.preset !== 'string' || fields.preset.length === 0) throw new TypeError('native web session: invalid preset')
            await this.executor.rootExecution.selectPreset({ id, preset: fields.preset, expectedRevision,
              route }, accepted)
          }
          return { changed: true }
        }
        if (endpoint === 'session/history' || endpoint === 'session/context' || endpoint === 'session/context-detail') {
          const page = endpoint === 'session/context' ? contextPage.parse(fields) : undefined
          const detail = endpoint === 'session/context-detail' ? contextDetailSelect.parse(fields) : undefined
          const afterSeq = endpoint === 'session/history' ? fields.afterSeq : undefined
          if (afterSeq !== undefined && (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
            throw new TypeError('native web session: invalid history cursor')
          }
          const history = await readNativeSessionHistory(id, {
            active: this.active, persistence: this.persistence, maxHistoryEvents: this.config.maxHistoryEvents,
            label: 'native web session', onCleanupFailure: (error) => { this.requests.recordCleanupFailure(error) },
          }, accepted)
          if (page !== undefined) {
            return inspectNativeContext(history.events, history.inheritedEventCount, true, page, this.contextTokenPrices)
          }
          if (detail !== undefined) return nativeContextDetail(history.events, detail)
          if (afterSeq !== undefined) {
            if (history.events[afterSeq]?.seq !== afterSeq) {
              throw new Error('native web session: history cursor is outside the exact Session history')
            }
            return { ...history, afterSeq, events: history.events.slice(afterSeq + 1) }
          }
          return history
        }
        if (endpoint === 'session/commands') return this.commandCatalog(id, accepted)
        if (endpoint === 'session/submissions') return this.pendingSubmissions(id, accepted)
        if (endpoint === 'session/answer-human') {
          accepted.throwIfAborted()
          const turn = this.turns.get(id)
          const owner = this.active.owners().find(owner => owner.session.id === id && owner.invocation === 'root' && owner.writerAvailable)
          if (turn === undefined || turn.settled || turn.controller.signal.aborted || fields.admissionId !== turn.admissionId
            || owner === undefined || typeof fields.id !== 'string' || fields.id.length === 0) throw new Error('native Web human answer has no matching active root admission')
          this.executor.rootExecution.capture(owner)
          this.human.answer(brandString<NativeWebHumanId>(fields.id), owner.agent, fields.answer)
          return { answered: true }
        }
        if (endpoint === 'session/status') {
          const exists = this.turns.has(id) || await this.persistence.stat(id, { signal: accepted }) !== undefined
          return { status: this.turns.get(id)?.settled === false ? 'running' : exists ? 'idle' : 'unknown' }
        }
        if (endpoint === 'session/cancel') {
          const turn = this.turns.get(id)
          if (turn === undefined || turn.settled || fields.admissionId !== undefined && fields.admissionId !== turn.admissionId) {
            return { cancelled: false }
          }
          turn.controller.abort({ kind: 'user' })
          await turn.done
          return { cancelled: true }
        }
        throw new Error('native web session: unsupported endpoint')
      }) }
    } catch (error: unknown) {
      if (endpoint.startsWith('agent-presets/')) {
        if (error instanceof NativeAgentPresetError) {
          return { ok: false, error: { code: error.code, message: error.message, details: error.details } }
        }
        return { ok: false, error: {
          code: endpoint === 'agent-presets/open-directory' ? 'native/agent-presets-directory' : 'native/agent-presets',
          message: endpoint === 'agent-presets/open-directory' ? 'Could not open Agent preset folder.' : 'Agent preset request failed.',
          details: {},
        } }
      }
      if (endpoint.startsWith('settings/') || endpoint.startsWith('credentials/')) {
        const settingsRequest = endpoint.startsWith('settings/')
        const conflict = settingsRequest ? settingsConflictDetails(error) : undefined
        return { ok: false, error: {
          code: conflict === undefined ? settingsRequest ? 'native/settings' : 'native/credentials' : 'native/settings-conflict',
          message: conflict === undefined ? settingsRequest ? 'Settings request failed.' : 'Credentials request failed.'
            : 'Settings changed since it was loaded.',
          details: conflict ?? {},
        } }
      }
      if (endpoint.startsWith('session/files/')) {
        return { ok: false, error: { code: 'native/session-files', message: 'Session workspace file request failed.', details: {} } }
      }
      if (endpoint === 'session/scm/status' || endpoint === 'session/scm/diff') {
        return { ok: false, error: { code: 'native/session-scm', message: 'Session source control request failed.', details: {} } }
      }
      if (endpoint === 'session/list' || endpoint === 'session/search' || endpoint === 'session/archive') {
        return { ok: false, error: { code: 'native/sessions', message: 'Session request failed.', details: {} } }
      }
      const carriesLlmFailure = (candidate: unknown): candidate is Error => candidate instanceof Error
        && candidate.name === 'LlmError' && Object.hasOwn(candidate, 'failure')
      const modelError = carriesLlmFailure(error) ? error
        : error instanceof AggregateError ? error.errors.find(carriesLlmFailure) : undefined
      const modelErrorCode = modelError === undefined ? undefined : normalizeLlmFailure(modelError).code
      return { ok: false, error: { code: modelErrorCode ?? (isImageAdmissionError(error) ? 'native/image' : 'native/session'),
        message: errorMessage(error), details: submissionErrorDetails(endpoint, payload) } }
    }
  }

  private agentPresetsList(): {
    readonly default: string | null
    readonly presets: readonly NativeAgentPresetListRow[]
  } {
    const service = this.selections.presets
    if (service === undefined) return { default: null, presets: [] }
    const catalog = service.catalog()
    const standing = service.list()
    const folders = new Map(catalog.folders.map(folder => [folder.id, folder]))
    const registered = new Set(standing.map(preset => preset.id))
    const presets: NativeAgentPresetListRow[] = standing.map((preset) => {
      const folder = folders.get(preset.id)
      // A folder that cannot supply the composition — a legacy Cordis one, or
      // an unreadable directory — is not what this row runs or what Duplicate
      // would copy, so the profile keeps ownership of the row.
      return { id: preset.id, name: preset.name,
        ...preset.description === undefined ? {} : { description: preset.description },
        source: folder?.status === 'ready' ? folder.trust : 'profile', status: 'ready' as const }
    })
    for (const folder of catalog.folders) {
      if (registered.has(folder.id) || folder.trust === 'system' && retiredSystemBuiltInPreset(folder.id)) continue
      presets.push({ id: folder.id, name: folder.name,
        ...folder.description === undefined ? {} : { description: folder.description },
        source: folder.trust, status: folder.status,
        ...folder.problem === undefined ? {} : { problem: folder.problem } })
    }
    return { default: catalog.default, presets }
  }

  private async agentPresets(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
    if (endpoint === 'agent-presets/list') {
      nativeAgentPresetEmpty.parse(payload)
      return this.agentPresetsList()
    }
    if (endpoint === 'agent-presets/can-open-directory') {
      nativeAgentPresetEmpty.parse(payload)
      return this.canOpenPath()
    }
    if (endpoint === 'agent-presets/read') {
      const { id } = nativeAgentPresetId.parse(payload)
      return await this.agentPresetService(id).read(id)
    }
    if (endpoint === 'agent-presets/copy') {
      const { from, id, name } = nativeAgentPresetCopy.parse(payload)
      await this.agentPresetService(from).copy(from, id, name)
      this.notifyAgentPresetsUpdated()
      return { updated: true }
    }
    if (endpoint === 'agent-presets/delete') {
      const { id } = nativeAgentPresetId.parse(payload)
      await this.agentPresetService(id).delete(id)
      this.notifyAgentPresetsUpdated()
      return { updated: true }
    }
    if (endpoint === 'agent-presets/open-directory') {
      const { id } = nativeAgentPresetId.parse(payload)
      const path = this.agentPresetService(id).directory(id)
      if (!this.canOpenPath()) return { opened: false, path }
      await openNativePath(path, signal)
      return { opened: true }
    }
    throw new Error('agent-presets: unsupported endpoint')
  }

  private agentPresetService(id: string): NativeAgentPresetOperations {
    const service = this.selections.presets
    if (service === undefined) throw new NativeAgentPresetError('agent-preset/not-found',
      'this deployment composes no agent presets', { agentPreset: id, available: [] })
    return service
  }

  /**
   * List interactive workspace Session candidates for the schedule manager.
   * @param signal - cancellation for the storage listing.
   * @param planOwners - optional identities from existing scheduled plans, including older workspace associations.
   * @returns Session ids and workspace paths in descending creation order.
   */
  async scheduledTaskOwners(signal: AbortSignal, planOwners?: ReadonlySet<SessionId>):
  Promise<readonly { readonly id: SessionId; readonly workspace: string }[]> {
    const owners = this.active.owners()
    const stored = await this.persistence.list({ signal })
    signal.throwIfAborted()
    const scheduled = new Set(owners.filter(owner => owner.rootOrigin === 'scheduled').map(owner => owner.session.id))
    const headers = new Map(stored.map(({ header }) => [header.id, header]))
    for (const owner of owners) {
      if (owner.invocation === 'root' && owner.rootOrigin !== 'scheduled') headers.set(owner.session.id, owner.session.header)
    }
    const registry = this.selections.workspaceRegistry
    const archived = new Set(registry?.archivedSessionIds ?? [])
    const inWorkspace = new Set(registry?.list().flatMap(workspace => workspace.sessionIds))
    return [...headers.values()]
      .filter(header => header.origin !== 'subagent' && !scheduled.has(header.id) && (planOwners === undefined
        ? !header.id.startsWith('scheduled-') && !archived.has(header.id) && (registry === undefined || inWorkspace.has(header.id))
        : planOwners.has(header.id)))
      .sort((left, right) => right.createdAt - left.createdAt)
      .flatMap(({ id, cwd }) => cwd === undefined ? [] : [{ id, workspace: cwd }])
  }

  /**
   * Admit an operation on an existing interactive root through its normal workspace route.
   * @param id - stored Session id.
   * @param operation - work that requires the Session owner.
   * @param signal - cancellation for route admission and the operation.
   * @returns the operation result after the Program settles any writes.
   */
  async withInteractiveRoot<T>(id: SessionId, operation: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>,
    signal: AbortSignal): Promise<T> {
    const owner = this.active.owners().find(candidate => candidate.session.id === id)
    const header = owner?.session.header ?? (await this.persistence.stat(id, { signal }))?.header
    if (header === undefined || header.origin === 'subagent' || (owner !== undefined && owner.invocation !== 'root')) {
      throw new Error('The owning conversation is unavailable.')
    }
    const route = await this.routeForSession(id, signal, header)
    return this.executor.executeSessionOperation({ id, resume: true, route }, async (activeOwner, accepted) => {
      if (activeOwner.rootOrigin === 'scheduled' || activeOwner.invocation !== 'root') {
        throw new Error('Task management requires an interactive workspace conversation.')
      }
      return operation(activeOwner, accepted)
    }, signal)
  }

  /**
   * Associate a scheduler-verified receipt Session with the plan's workspace for normal navigation.
   * @param owner - admitted interactive Session that owns the plan.
   * @param runSessionId - Session recorded in that plan's persisted receipt.
   * @param signal - cancellation for checking the stored Session.
   */
  async linkScheduledReceipt(owner: NativeActiveSessionOwner, runSessionId: SessionId, signal: AbortSignal): Promise<void> {
    if (runSessionId === owner.session.id) return
    const route = this.executor.rootExecution.capture(owner)
    const stored = await this.persistence.stat(runSessionId, { signal })
    signal.throwIfAborted()
    if (stored === undefined || stored.header.cwd !== route.configuration.cwd) {
      throw new Error('The scheduled run conversation is unavailable in this workspace.')
    }
    if (route.workspaceId === undefined) return
    const workspace = this.selections.workspaceRegistry?.get(route.workspaceId)
    if (workspace === undefined) throw new Error('The scheduled run workspace is unavailable.')
    await workspace.attachSession(runSessionId)
  }

  private async listSessions(signal: AbortSignal): Promise<NativeSessionListItem[]> {
    const stored = await this.persistence.list({ signal })
    signal.throwIfAborted()
    const projection = this.listProjectionContext()
    const sessions = new Map(stored.map(snapshot => [snapshot.header.id, snapshot.header]))
    for (const owner of projection.owners) sessions.set(owner.session.id, owner.session.header)
    const headers = [...sessions.values()].filter(header => !projection.archived.has(header.id))
    const result = new Map<SessionId, NativeSessionListItem>()
    let cursor = 0
    const readNext = async (): Promise<void> => {
      for (;;) {
        signal.throwIfAborted()
        const header = headers[cursor++]
        if (header === undefined) return
        const item = await this.projectSession(header.id, projection, signal)
        if (item !== undefined) result.set(header.id, item)
      }
    }
    const readers = Array.from({ length: Math.min(sessionTitleReadConcurrency, headers.length) }, () => readNext())
    const settlements = await Promise.allSettled(readers)
    signal.throwIfAborted()
    const unexpected = settlements.find(settlement => settlement.status === 'rejected')
    if (unexpected?.status === 'rejected') throw unexpected.reason
    return headers.map(header => result.get(header.id)).filter((item): item is NativeSessionListItem => item !== undefined)
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  private listProjectionContext(): NativeSessionListContext {
    const owners = this.active.owners()
    const ownerBySession = new Map(owners.map(owner => [owner.session.id, owner]))
    const runningSubagentCount = new Map<SessionId, number>()
    for (const owner of owners) {
      const active = this.selections.executionFor?.(owner.agent).status === 'running'
      if (!active) continue
      const parent = owner.session.header.parentSession
      if (parent !== undefined) runningSubagentCount.set(parent, (runningSubagentCount.get(parent) ?? 0) + 1)
    }
    const workspaceBySession = new Map<SessionId, WorkspaceId>()
    for (const workspace of this.selections.workspaceRegistry?.list() ?? []) {
      for (const id of workspace.sessionIds) workspaceBySession.set(id, workspace.id)
    }
    return {
      owners, ownerBySession, runningSubagentCount, workspaceBySession,
      archived: new Set(this.selections.workspaceRegistry?.archivedSessionIds ?? []),
    }
  }

  private async projectSession(id: SessionId, context: NativeSessionListContext,
    signal: AbortSignal): Promise<NativeSessionListItem | undefined> {
    if (context.archived.has(id)) return undefined
    const owner = context.ownerBySession.get(id)
    const header = owner?.session.header ?? (await this.persistence.stat(id, { signal }))?.header
    if (header === undefined) return undefined
    let history: Awaited<ReturnType<typeof readNativeSessionHistory>> | undefined
    try {
      history = await readNativeSessionHistory(id, {
        active: this.active, persistence: this.persistence, maxHistoryEvents: this.config.maxHistoryEvents,
        label: 'native web Session list', onCleanupFailure: (error) => { this.requests.recordCleanupFailure(error) },
      }, signal)
    } catch {
      if (signal.aborted) signal.throwIfAborted()
      // An unreadable history affects this row's projections, not the rest of the list.
    }
    const title = history === undefined ? undefined : foldSessionTitle(history.events)
    const turn = history === undefined ? undefined : latestTurnState(history.events)
    const currentOwner = this.active.owners().find(candidate => candidate.session.id === id)
    const execution = currentOwner === undefined ? undefined : this.selections.executionFor?.(currentOwner.agent)
    const running = execution?.status === 'running' || this.turns.get(id)?.settled === false
      || this.selections.executionFor === undefined && (turn?.running ?? false)
    const rootOwner = currentOwner?.invocation === 'root' ? currentOwner : undefined
    const pendingKind = rootOwner === undefined ? undefined : this.human.pendingKind(rootOwner.agent)
    const canManageTitle = !this.turns.has(id) && this.canManageTitle(id)
    const workspaceId = context.workspaceBySession.get(id)
    return {
      header: history?.header ?? header,
      titleProjection: history === undefined ? { status: 'unavailable' }
        : title === undefined ? { status: 'absent' } : { status: 'resolved', title: title.title },
      titleActions: { rename: canManageTitle, refresh: canManageTitle },
      updatedAt: history?.events.reduce((latest, event) => Math.max(latest, event.time), history.header.createdAt) ?? header.createdAt,
      blank: history === undefined ? false : !history.events.some(startsSessionConversation), running,
      completed: !running && (turn?.completed ?? false),
      runningSubagentCount: context.runningSubagentCount.get(id) ?? 0,
      ...(pendingKind === undefined ? {} : { pendingInteraction: { kind: pendingKind } }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      hasActiveSchedule: history === undefined ? false
        : hasFoldedActiveSchedule(history.events, history.inheritedEventCount),
    }
  }

  private async contextOverview(ids: readonly SessionId[], signal: AbortSignal): Promise<{
    readonly items: readonly { sessionId: SessionId; summary?: NativeContextSummary }[]
  }> {
    const archived = new Set(this.selections.workspaceRegistry?.archivedSessionIds ?? [])
    const items: { sessionId: SessionId; summary?: NativeContextSummary }[] = []
    for (const id of new Set(ids)) {
      signal.throwIfAborted()
      let summary: NativeContextSummary | undefined
      if (!archived.has(id)) {
        try {
          const history = await readNativeSessionHistory(id, {
            active: this.active, persistence: this.persistence, maxHistoryEvents: this.config.maxHistoryEvents,
            label: 'native web context overview', onCleanupFailure: (error) => { this.requests.recordCleanupFailure(error) },
          }, signal)
          summary = boundedContextOverview(inspectNativeContext(
            history.events, history.inheritedEventCount, false, {}, this.contextTokenPrices,
          ).summary)
        } catch {
          // Unavailable history is local to this requested row.
          signal.throwIfAborted()
        }
      }
      items.push({ sessionId: id, ...summary === undefined ? {} : { summary } })
    }
    return { items }
  }

  private async searchSessions(payload: unknown, signal: AbortSignal): Promise<NativeSessionSearchPage> {
    const request = nativeSessionSearch.parse(payload)
    const start = request.cursor === undefined ? 0 : Number(request.cursor)
    if (!Number.isSafeInteger(start)) throw new TypeError('native Session search cursor is invalid')
    const stored = await this.persistence.list({ signal })
    const context = this.listProjectionContext()
    const sessions = new Map(stored.map(snapshot => [snapshot.header.id, snapshot.header]))
    for (const owner of context.owners) sessions.set(owner.session.id, owner.session.header)
    const headers = [...sessions.values()].filter(header => header.origin !== 'subagent' && !context.archived.has(header.id))
    if (start > headers.length) throw new TypeError('native Session search cursor is outside the current list')
    const end = Math.min(headers.length, start + sessionSearchScanLimit)
    const normalized = request.query.toLowerCase()
    const items: NativeSessionSearchItem[] = []
    let next = end
    for (let index = start; index < end; index++) {
      signal.throwIfAborted()
      const header = headers[index]
      if (header === undefined) break
      const history = await readNativeSessionHistory(header.id, {
        active: this.active, persistence: this.persistence, maxHistoryEvents: this.config.maxHistoryEvents,
        label: 'native web Session search', onCleanupFailure: (error) => { this.requests.recordCleanupFailure(error) },
      }, signal)
      const title = foldSessionTitle(history.events)?.title ?? ''
      const titleMatched = title.toLowerCase().includes(normalized)
      const match = titleMatched ? undefined : searchSnippet(history.events, normalized)
      if (titleMatched || match !== undefined) {
        const workspaceId = context.workspaceBySession.get(header.id)
        items.push({ sessionId: header.id, title,
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
          ...(match === undefined ? {} : { snippet: match }),
        })
        if (items.length === sessionSearchResultLimit) { next = index + 1; break }
      }
    }
    return { items, ...(next < headers.length ? { cursor: String(next) } : {}) }
  }

  /** Whether the selected root route can operate on this stored or attached Session. */
  private canManageTitle(id: SessionId, route?: NativeRootRouteId): boolean {
    if (this.selections.titles === undefined) return false
    const roots = this.executor.rootExecution
    const owner = this.active.owners().find(candidate => candidate.session.id === id && candidate.invocation === 'root')
    const workspace = this.workspaceForSession(id)
    const owners = this.active.owners().filter(owner => owner.session.id === id)
    if (owners.some(owner => owner.invocation === 'delegated')) return false
    if (owner === undefined && workspace !== undefined && route === undefined) return true
    try {
      const selectedRoute = route
        ?? (owner === undefined ? workspace === undefined
          ? this.titleRoute()
          : roots.workspaceRoutes().find(candidate => candidate.workspaceId === workspace.id)?.id
          : roots.capture(owner).id)
      if (selectedRoute === undefined) return false
      roots.resolve(selectedRoute)
      const root = owners.find(candidate => candidate.invocation === 'root')
      return root === undefined || root.writerAvailable && roots.capture(root).id === selectedRoute
    } catch {
      return false
    }
  }

  private delegatedOwner(id: SessionId): NativeActiveSessionOwner | undefined {
    return this.active.owners().find(candidate => candidate.session.id === id && candidate.invocation === 'delegated')
  }

  private modePresetOptions(current: string | null, locked: boolean): readonly { id: string; name: string; description?: string }[] {
    const service = this.selections.presets
    const selectable = service?.list() ?? []
    const rows = [...selectable]
    if (locked && current !== null && service !== undefined && !rows.some(preset => preset.id === current)) {
      const standing = service.resolvePreset({ fresh: false, facts: { preset: current, revision: null, locked: true } })
      if (standing !== null) rows.push(standing)
    }
    return rows.map(({ id, name, description }) => ({ id, name, ...description === undefined ? {} : { description } }))
  }

  /** A running child is not a root owner. Do not admit it or read its writer while its turn is live. */
  private delegatedModeControls(owner: NativeActiveSessionOwner) {
    const current = owner.session.header.agentPreset ?? null
    return {
      current,
      options: this.modePresetOptions(current, true),
      revision: null,
      locked: true,
      canSelect: false,
      planMode: { available: this.selections.planMode !== undefined, active: false },
    }
  }

  private async routeForSession(id: SessionId, signal: AbortSignal, knownHeader?: SessionHeader,
    seen: ReadonlySet<SessionId> = new Set()): Promise<NativeRootRouteId> {
    const owner = this.active.owners().find(candidate => candidate.session.id === id && candidate.invocation === 'root')
    if (owner !== undefined) return this.executor.rootExecution.capture(owner).id
    const parentId = knownHeader !== undefined ? knownHeader.parentSession
      : this.delegatedOwner(id)?.session.header.parentSession
        ?? (await this.persistence.stat(id, { signal }))?.header.parentSession
    if (parentId !== undefined && parentId !== id && !seen.has(id)) {
      return this.routeForSession(parentId, signal, undefined, new Set([...seen, id]))
    }
    const workspace = this.workspaceForSession(id)
    if (workspace === undefined) return this.titleRoute()
    const route = this.executor.rootExecution.workspaceRoutes().find(candidate => candidate.workspaceId === workspace.id)
    if (route !== undefined) return route.id
    return (await this.executor.rootExecution.selectWorkspace({ baseRoute: this.titleRoute(), workspaceId: workspace.id,
      trusted: this.selections.workspaceTrusted?.(workspace.path) ?? false }, signal)).id
  }

  private workspaceForSession(id: SessionId) {
    return this.selections.workspaceRegistry?.list().find(workspace => workspace.sessionIds.includes(id))
  }

  private titleRoute(): NativeRootRouteId {
    return this.config.rootRouteId ?? brandString<NativeRootRouteId>('root')
  }

  private async configuration(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
    if (endpoint === 'settings/describe') {
      if (Object.keys(object(payload)).length !== 0) throw new TypeError('native settings: describe takes no fields')
      const settings = this.selections.settings
      return {
        hasDocument: settings?.documentPath !== undefined,
        namespaces: settings === undefined ? [] : settings.describe(),
        limits: {
          maxCredentialRefsPerRead: this.config.maxCredentialRefsPerRead,
          maxSettingsOperations: this.config.maxSettingsOperations,
        },
      }
    }
    if (endpoint === 'settings/open-document') {
      if (Object.keys(object(payload)).length !== 0) throw new TypeError('native settings: open-document takes no fields')
      const path = this.settings().documentPath
      if (path === undefined) throw new Error('native settings: no local settings document')
      await openNativeTextFile(path, signal)
      return { opened: true }
    }
    if (endpoint === 'settings/mutate') {
      const request = nativeSettingsMutation.parse(payload)
      if (request.ops.length > this.config.maxSettingsOperations) {
        throw new TypeError('native settings: mutation exceeds configured operation limit')
      }
      const settings = this.settings()
      if (!settings.describe().some(row => row.namespace === request.ns)) {
        throw new Error(`native settings: namespace "${request.ns}" is not exposed to the native page`)
      }
      await settings.mutate(request.ns, request.ops as NativeSettingsPathOp[], request.expectedRevision)
      signal.throwIfAborted()
      const next = settings.describe().find(row => row.namespace === request.ns)
      if (next === undefined) throw new Error(`native settings: namespace "${request.ns}" was disposed after the write`)
      return next
    }
    if (endpoint === 'credentials/describe') {
      const { refs } = credentialRefsRequest(this.config.maxCredentialRefsPerRead).parse(payload)
      const allowed = this.acceptedCredentialRefs()
      for (const ref of refs) if (!allowed.has(ref)) {
        throw new Error(`native credentials: reference "${ref}" is not declared by an active settings schema`)
      }
      const credentials = this.credentials()
      const entries = await Promise.all([...new Set(refs)].map(async ref =>
        [ref, projectCredentialInfo(await credentials.describe(credentialRef(ref)))] as const))
      signal.throwIfAborted()
      return Object.fromEntries(entries)
    }
    if (endpoint === 'credentials/set') {
      const { ref, value } = nativeCredentialSet.parse(payload)
      await this.credentials().set(credentialRef(this.acceptedCredentialRef(ref)), value)
      signal.throwIfAborted()
      return { updated: true }
    }
    if (endpoint === 'credentials/unset') {
      const { ref } = nativeCredentialUnset.parse(payload)
      await this.credentials().unset(credentialRef(this.acceptedCredentialRef(ref)))
      signal.throwIfAborted()
      return { updated: true }
    }
    throw new Error(`native web session: unsupported endpoint "${endpoint}"`)
  }

  private settings(): NativeSettingsService {
    if (this.selections.settings === undefined) throw new Error('native settings: this composition has no settings service')
    return this.selections.settings
  }

  private credentials(): NativeCredentials {
    if (this.selections.credentials === undefined) throw new Error('native credentials: this composition has no credential provider')
    return this.selections.credentials
  }

  private acceptedCredentialRefs(): Set<string> {
    return new Set(this.settings().describe().flatMap(row => row.credentialRefs))
  }

  private acceptedCredentialRef(ref: string): string {
    if (!this.acceptedCredentialRefs().has(ref)) {
      throw new Error(`native credentials: reference "${ref}" is not declared by an active settings schema`)
    }
    return ref
  }

  /** Close requests, dispose the Session executor, and drain title follow tasks.
   * @returns completion including accepted request and executor cleanup failures.
   */
  async close(): Promise<void> {
    this.human.close()
    this.shutdown.abort(new Error('native Session follow: disposed'))
    for (const stop of this.listFeeds.values()) stop()
    await Promise.all([this.removeAttached(), this.removeDetached()])
    for (const remove of this.ownerEvents.values()) remove()
    this.ownerEvents.clear()
    const results = await Promise.allSettled([
      this.requests.close(), this.controls.close(), this.submissionReads.close(), this.settlements.close(),
    ])
    const executor = await Promise.allSettled([this.executor.dispose()])
    while (this.followTasks.size > 0) await Promise.allSettled([...this.followTasks])
    this.turns.clear()
    const errors = [...results, ...executor].flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
    if (errors.length > 0) throw new AggregateError(errors, 'native web session: request and executor cleanup failed')
  }
}

/** Project Host installation states for the Plugins page without configuration or failure messages. */
function pluginInventory(inventory: NativePluginInventory | undefined, payload: unknown): ConnectionRpcResult<unknown> {
  try {
    if (Object.keys(object(payload)).length !== 0) throw new TypeError('plugins/inventory takes no fields')
    const entries = (inventory?.list() ?? []).map(({ id, name, scope, state, failure }) => ({
      id, name, scope, state, ...failure === undefined ? {} : { failure },
    }))
    return { ok: true, value: { entries } }
  } catch {
    return { ok: false, error: { code: 'native/plugin-inventory', message: 'Plugin inventory request failed.', details: {} } }
  }
}

/** Native Host Session installer; the Web Host remains the selected application. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-native-web-session-controller', targets: ['host'],
  requires: ['hostConnection', 'fs', 'sessionPersistence', 'modelExecution', 'agents', 'sessionExecution', 'activeSessions', 'workspaceRegistry'],
  optional: ['tools', 'promptSections', 'sandboxPolicy', 'approval', 'codeRuntime', 'timeContext', 'tmuxContext', 'modelSelection', 'modelDirectory', 'modelSettings', 'agentPresets', 'planMode', 'permissionPresets', 'agentInstructions', 'userQuestions', 'attachments', 'settings', 'credentials', 'authorization', 'accounts', 'sessionTitles', 'commands', 'pluginInventory', 'requestContexts', 'sessionReference', 'sessionFeedback', 'messageFeedback', 'fileReferences', 'subagents'],
  provides: ['nativeWebSession', 'rootExecution'],
  resolve(input) {
    const config = resolveNativeWebSessionConfig(input)
    return (context) => {
      const { maxPendingRequests: _pending, maxHistoryEvents: _history, maxPromptChars: _prompt,
        maxFollowBufferBytes: _buffer, maxFollowers: _followers, maxPendingHumanRequests: _human,
        maxCredentialRefsPerRead: _credentialRefs, maxSettingsOperations: _settingsOperations,
        authorizationKeys: _authorizationKeys, authorizationHeartbeatMs: _authorizationHeartbeatMs,
        workspaceFiles: _workspaceFiles, nativeOpen: _nativeOpen, ...turn } = config
      const workspaceRegistry = context.require('workspaceRegistry')
      const settings = context.optional('settings')
      const subagents = context.optional('subagents')
      const fleet = settings === undefined || subagents?.providerName !== 'spawn' || subagents.registerFleetPolicy === undefined
        ? undefined : new NativeWebFleetSettings(settings, context.require('activeSessions'), context.require('sessionPersistence'))
      if (fleet !== undefined && subagents?.registerFleetPolicy !== undefined) {
        context.own(() => fleet.dispose())
        context.effect(subagents.registerFleetPolicy(fleet))
        registerWebFleetTools(context, subagents)
      }
      const defaultSettings = settings?.register<'agent-default-model', NativeDefaultModelSettings>(
        'agent-default-model', {}, resolveDefaultModelSettings,
      )
      if (defaultSettings !== undefined) context.own(() => { defaultSettings.dispose() })
      const conversationSettings = settings?.register<'ui-conversation', NativeUiConversationSettings>(
        'ui-conversation', { busyEnter: 'queue' }, resolveUiConversationSettings, undefined,
        { schema: nativeUiConversationSettingsSchema, applies: 'live' },
      )
      if (conversationSettings !== undefined) context.own(() => { conversationSettings.dispose() })
      const workspaceTrustSettings = settings?.register<'workspace-trust', NativeWorkspaceTrustSettings>(
        'workspace-trust', { paths: [] }, resolveNativeWorkspaceTrustSettings,
      )
      if (workspaceTrustSettings !== undefined) context.own(() => { workspaceTrustSettings.dispose() })
      const readDefaultModel = () => defaultModelSelection(defaultSettings)
      const executor = createNativeHeadlessApplication(context, turn, context.scope, {
        execution: context.require('sessionExecution'), active: context.require('activeSessions'),
        defaultModelSelection: readDefaultModel, workspaceRegistry,
      })
      const models = context.optional('modelSelection')
      const modelSettings = context.optional('modelSettings')
      const selectedAuthorization = context.optional('authorization')
      const selectedCredentials = context.optional('credentials')
      const providers = selectedAuthorization === undefined || selectedCredentials === undefined
        ? undefined : { authorization: selectedAuthorization, credentials: selectedCredentials }
      const authorization = new NativeWebAuthorization(providers, config.authorizationKeys.map(parseCredentialKey),
        context.signal, config.authorizationHeartbeatMs)
      const accounts = new NativeWebAccounts(context.optional('accounts'), config.authorizationKeys.map(parseCredentialKey))
      const modelEndpoints = new NativeWebModels(context.optional('modelDirectory'), context.optional('modelSettings'), context.signal)
      context.own(() => modelEndpoints.close())
      const settingsEvents = new NativeWebSettingsEvents(context)
      context.own(() => settingsEvents.close())
      const workspaceService = new NativeWebWorkspaceService(context, workspaceRegistry, executor,
        context.require('sessionPersistence'), context.require('activeSessions'),
        config.rootRouteId ?? brandString<NativeRootRouteId>('root'), workspaceTrustSettings,
        config.maxHistoryEvents, config.maxFollowers)
      context.own(() => workspaceService.close())
      const directoryService = new NativeWebDirectoryService(context.signal)
      let defaultModelInitialization: Promise<void> | undefined
      const initializeDefaultModel = (): Promise<void> => {
        if (defaultSettings === undefined || modelSettings === undefined) return Promise.resolve()
        if (defaultModelInitialization !== undefined) return defaultModelInitialization
        const operation = (async () => {
          if (readDefaultModel() !== undefined) return
          const selection = await modelSettings.firstAvailableAccountModel(context.signal)
          if (selection === undefined || readDefaultModel() !== undefined) return
          await defaultSettings.replace(selection, defaultSettings.revision)
        })()
        defaultModelInitialization = operation.finally(() => { defaultModelInitialization = undefined })
        return defaultModelInitialization
      }
      context.on('authorization/settled', async (key, settlement) => {
        if (settlement !== 'authorized' || key !== CODEX_ACCOUNT_KEY && key !== DEEPSEEK_ACCOUNT_KEY) return
        await initializeDefaultModel()
      })
      const service = new NativeWebSessionService(executor, context.require('sessionPersistence'), context.require('activeSessions'), config, context.signal,
        { directory: context.optional('modelDirectory'), defaultModel: readDefaultModel,
          presets: context.optional('agentPresets'), attachments: context.optional('attachments'),
          planMode: context.optional('planMode'), permissionPresets: context.optional('permissionPresets'),
          settings, fleet, credentials: context.optional('credentials'), titles: context.optional('sessionTitles'),
          commands: context.optional('commands'), commandScope: context.scope,
          sessionFeedback: context.optional('sessionFeedback'), messageFeedback: context.optional('messageFeedback'),
          fileReferences: context.optional('fileReferences'),
          subagents,
          workspaceRegistry, workspaceTrusted: path => workspaceService.trusted(path),
          executionFor: agent => context.require('agents').execution(agent),
          models: models === undefined ? undefined : { selection: models, executionFor: agent => context.require('agents').execution(agent) } },
        () => { settingsEvents.agentPresetsUpdated() }, context.require('fs'))
      context.on('fs/observed', (target, observation) => { service.observeWorkspaceFile(target, observation) })
      service.bindHuman(context, context.optional('approval'), context.optional('userQuestions'))
      context.own(() => service.close())
      context.own(context.require('hostConnection').rpc.intercept('/api', endpoint => endpoints.has(endpoint),
        (endpoint, payload, signal) => endpoint.startsWith('authorization/')
          ? authorization.handle(endpoint, payload)
          : endpoint.startsWith('accounts/') ? accounts.handle(endpoint, payload, signal)
            : endpoint.startsWith('models/') ? modelEndpoints.handle(endpoint, payload, signal)
              : endpoint.startsWith('workspaces/') ? workspaceService.handle(endpoint, payload, signal)
                : endpoint.startsWith('directories/') ? directoryService.handle(endpoint, payload, signal)
                  : endpoint === 'plugins/inventory' ? Promise.resolve(pluginInventory(context.optional('pluginInventory'), payload))
                    : service.handle(endpoint, payload, signal)))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/workspaces/follow', methods: ['POST'], requestBody: 'buffered',
        fetch: request => workspaceService.follow(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/follow', methods: ['POST'], requestBody: 'buffered',
        fetch: request => service.follow(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/subagent-follow', methods: ['POST'], requestBody: 'buffered',
        fetch: request => service.followSubagent(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/file-upload', methods: ['POST'], requestBody: 'streaming',
        fetch: request => service.uploadFile(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/list-follow', methods: ['POST'], requestBody: 'buffered',
        fetch: request => service.followList(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/files-follow', methods: ['POST'], requestBody: 'buffered',
        fetch: request => service.followWorkspaceFiles(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/image', methods: ['POST'], requestBody: 'buffered',
        fetch: request => service.image(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/authorization', methods: ['POST'], requestBody: 'buffered',
        fetch: request => authorization.frames(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/native-session/settings-events', methods: ['POST'], requestBody: 'buffered',
        fetch: request => settingsEvents.stream(request) }))
      context.own(context.require('hostConnection').fetch.register({ path: PRESENT_HOST_PATH, methods: ['GET'], requestBody: 'buffered',
        fetch: () => Promise.resolve(service.presentHost()) }))
      context.own(context.require('hostConnection').fetch.register({ path: PRESENT_OPEN_PATH, methods: ['POST'], requestBody: 'buffered',
        fetch: request => service.presentOpen(request) }))
      context.provide('nativeWebSession', service)
      context.provide('rootExecution', executor.rootExecution)
    }
  },
}
