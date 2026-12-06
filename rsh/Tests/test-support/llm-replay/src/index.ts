/**
 * Keyless snapshot-test LLM replay. It derives one model-call script per
 * recorded session from v3 embedded Assistant streams and explicitly marked local
 * compaction calls, then binds fresh live sessions to parent/child scripts by
 * first-call order. Throw and hang cases require an explicit override because
 * a session log cannot reconstruct them alone.
 * @module @redspark/rsh-llm-replay
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type {} from '@redspark/rsh-compaction/types'
import { SESSION_FORMAT_VERSION, SessionLogOffset, type SessionEvent } from '@redspark/rsh-session/native'
import type { SessionLogOffset as SessionLogOffsetType } from '@redspark/rsh-session/native'
import {
  SessionFormatUnsupportedMigrationError,
  sessionFormatCatalog,
} from '@redspark/rsh-session-format-catalog'
import type {
  ContentBlock,
  GenerateOptions,
  ModelModality,
  RetryPolicyConfig,
  StreamChunk,
  SystemPromptUpdate,
  TokenUsage,
} from '@redspark/rsh-llm/native'
import { LlmError, expandAssistantStream } from '@redspark/rsh-llm/native'
import { assertNever } from '@redspark/rsh-util-values'

const PACKED_CHUNK_ROW_TYPES = new Set(['text-chunks', 'reasoning-chunks', 'tool-call-chunks'])

if (sessionFormatCatalog.currentVersion !== SESSION_FORMAT_VERSION) {
  throw new Error(
    `llm-replay: format catalog v${sessionFormatCatalog.currentVersion} `
    + `does not match Session v${SESSION_FORMAT_VERSION}`,
  )
}

interface ParsedSessionFixture {
  readonly id: string
  readonly createdAt: number
  readonly inheritedEventCount: SessionLogOffsetType
  readonly events: SessionEvent[]
  readonly artifact: ReturnType<ReturnType<typeof sessionFormatCatalog.createRestore>['finish']>
  readonly sourceHeader: Readonly<Record<string, unknown>>
}

/**
 * One recorded model call. `throw` may replay prefix chunks before failing;
 * `hang` models cancellation. Derived chunk entries come from ordinary model
 * streams and complete outputs of explicitly marked local compaction calls;
 * an override sidecar can supply any variant.
 */
export type ReplayEntry =
  | {
    kind: 'chunks'
    chunks: StreamChunk[]
    /** Wait until this file exists, or the caller cancels, before yielding {@link chunks}. */
    waitFile?: string
  }
  | { kind: 'throw'; chunks: StreamChunk[]; message: string; code: string; accepted?: boolean }
  | {
    kind: 'hang'
    /** Optional marker written after the prefix chunks are consumed and before the stream waits for cancellation. */
    readyFile?: string
  }

/** One model exposed by a replay-only provider catalog. */
export interface ReplayModelConfig {
  /** Model id used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Optional selector description. */
  description?: string
  /** Optional positive integer context capacity published by the replay adapter. */
  contextWindow?: number
  /** Optional declared input modalities, so a scenario can exercise capability gates (e.g. image-capable `read_image`). */
  inputModalities?: readonly ModelModality[]
  /**
   * Optional per-request output cap the replay route materializes when callers
   * omit one, so replay reconstructs the request header a live catalog produced.
   */
  defaultMaxTokens?: number
  /**
   * Optional flat visual-token price the replay route declares for every
   * retained request image, so keyless scenarios exercise route-priced
   * request pressure; each occurrence is priced at this value plus its
   * request-preview handle text. Requires {@link inputModalities} to include
   * `image` — a text-only route never sends visual tokens. Absent declares
   * no image pricing.
   */
  imageRequestTokens?: number
  /** Optional reasoning-effort ids the replay route accepts, in display order. */
  reasoningEfforts?: string[]
  /**
   * Optional effort materialized when callers omit one; must appear in
   * {@link reasoningEfforts} or call resolution rejects the route.
   */
  defaultReasoningEffort?: string
  /** Optional in-history system prompt replacement for a keyless replay route. */
  systemPromptUpdate?: SystemPromptUpdate
}

/** One provider route exposed by the replay adapter. */
export interface ReplayProviderConfig {
  /** Provider route used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Advisory models exposed to replay scenarios that exercise discovery. */
  models?: ReplayModelConfig[]
  /** Optional provider-owned retry policy used by assembled recovery snapshots. */
  retryPolicy?: RetryPolicyConfig
}

/** Resolved plugin configuration. */
export interface ReplayConfig {
  /**
   * Path to the selected PRIMARY fixture (`session.jsonl` for v0 or
   * `session.vN.jsonl` for vN). For a single-session scenario this is the only
   * log; for a nested-agent scenario it is the parent, and child logs ride in
   * {@link childFiles}.
   */
  file: string
  /**
   * Optional sidecar for the PRIMARY session: a bare `ReplayEntry[]` replaces
   * the derived script; `{ patches }` keeps it and swaps the named call
   * indexes ({@link ReplayOverrideDoc}). Used by single-session scenarios not
   * expressible as a durable embedded stream (throw-before-chunk, cancel/hang,
   * injected transient failures). Absent for normal and nested scenarios.
   */
  overrideFile?: string
  /**
   * Additional recorded child-session logs (a nested-agent scenario's subagent
   * sessions). Each is derived independently; the full set is ordered by
   * `createdAt` so the parent (earliest) binds to the first live session. Empty
   * for a single-session scenario.
   */
  childFiles?: string[]
  /**
   * Optional sidecars aligned by index with {@link childFiles}. Each document
   * replaces or patches that child's derived script the same way {@link overrideFile}
   * does for the primary session.
   */
  childOverrideFiles?: string[]
  /**
   * Optional per-route model capabilities and retry policy.
   */
  providers?: ReplayProviderConfig[]
  /**
   * Optional per-chunk pacing delay in milliseconds: each replayed chunk waits
   * this long before yielding, so a downstream transport (e.g. the web SSE
   * mux observed by a browser) sees genuinely incremental delivery. A realism
   * knob only — correctness must never depend on it. Absent or `0` keeps
   * a synchronous burst yield. Must be a non-negative finite integer;
   * aborting mid-wait cancels the stream like any other abort.
   */
  paceMs?: number
}

/**
 * Recorded calls plus header facts used to order parent and child scripts.
 * Recorded ids are diagnostic; fresh live ids bind by ordered first use.
 */
export interface SessionScript {
  /** The recorded session id (diagnostics only — the live id differs). */
  recordedId: string
  /** Session creation time; the deterministic ordering key (parent < child). */
  createdAt: number
  /** The per-`stream()`-call replay entries, in recorded call order. */
  entries: ReplayEntry[]
  /**
   * Whether this is the PRIMARY (parent) session. Breaks a `createdAt` tie in
   * favor of the parent, which always issues the first model call.
   */
  primary: boolean
}

/**
 * Parse a projected session `.jsonl` buffer into current events. The first
 * non-empty line is the physical header. Body rows either all carry complete
 * persistence envelopes or all omit them; projected rows receive deterministic
 * dense sequences and zero timestamps. The build-static format catalog then
 * decodes and migrates the complete artifact before this function returns.
 * @param text - the raw `.jsonl` file contents.
 * @returns every migrated current event, in log order.
 */
export function parseSessionLog(text: string): SessionEvent[] {
  return parseSessionFixture(text).events
}

/** Parse, complete, decode, and migrate one projected snapshot artifact without writing its source. */
function parseSessionFixture(text: string): ParsedSessionFixture {
  let headerLineNumber: number | undefined
  let sourceHeader: Record<string, unknown> | undefined
  let restore: ReturnType<typeof sessionFormatCatalog.createRestore> | undefined
  const rowLines: number[] = []
  const eventLines: number[] = []
  let bodyKind: 'complete' | 'projected' | undefined
  let nextSeq = 0
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim().length === 0) continue
    let value: unknown
    try {
      value = JSON.parse(line) as unknown
    } catch (error) {
      throw new Error(`session snapshot line ${index + 1} contains invalid JSON`, { cause: error })
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`session snapshot line ${index + 1} must be a JSON object`)
    }
    const lineNumber = index + 1
    const recordValue = value as Record<string, unknown>
    if (restore === undefined) {
      headerLineNumber = lineNumber
      sourceHeader = recordValue
      try {
        restore = sessionFormatCatalog.createRestore(normalizeProjectedHeader(recordValue), {
          recovery: 'strict',
          validation: 'current',
        })
      } catch (error: unknown) {
        throw fixtureFormatError(error, lineNumber, [], [])
      }
      continue
    }
    const record = normalizeProjectedRow(recordValue)
    const packed = PACKED_CHUNK_ROW_TYPES.has(record.type as string)
    const seqKey = packed ? 'seq0' : 'seq'
    const timeKey = packed ? 'time0' : 'time'
    const hasSeq = Object.hasOwn(record, seqKey)
    const hasTime = Object.hasOwn(record, timeKey)
    if (hasSeq !== hasTime) {
      throw new Error(
        `session snapshot line ${lineNumber} must contain both ${seqKey} and ${timeKey}, or neither`,
      )
    }
    const currentKind = hasSeq ? 'complete' : 'projected'
    if (bodyKind !== undefined && currentKind !== bodyKind) {
      throw new Error(`session snapshot line ${lineNumber} cannot mix projected and complete body rows`)
    }
    bodyKind = currentKind
    if (currentKind === 'projected') {
      record[seqKey] = nextSeq
      record[timeKey] = 0
    }
    const cardinality = physicalRowCardinality(record)
    rowLines.push(lineNumber)
    eventLines.push(...Array.from({ length: cardinality }, () => lineNumber))
    nextSeq += cardinality
    try {
      restore.decodeRow(record)
    } catch (error: unknown) {
      throw fixtureFormatError(error, headerLineNumber as number, rowLines, eventLines, rowLines.length - 1)
    }
  }
  if (restore === undefined || sourceHeader === undefined || headerLineNumber === undefined) {
    throw new Error('session snapshot must start with a session header')
  }
  try {
    return parsedSessionFixture(restore.finish(), sourceHeader)
  } catch (error: unknown) {
    throw fixtureFormatError(error, headerLineNumber, rowLines, eventLines)
  }
}

/** Materialize the common replay view from a migrated artifact. */
function parsedSessionFixture(
  artifact: ParsedSessionFixture['artifact'],
  sourceHeader: Readonly<Record<string, unknown>>,
): ParsedSessionFixture {
  return {
    id: artifact.header.id,
    createdAt: artifact.header.createdAt,
    inheritedEventCount: SessionLogOffset(artifact.inheritedEventCount),
    events: [...artifact.events] as unknown as SessionEvent[],
    artifact,
    sourceHeader,
  }
}

/**
 * Convert one persisted or projected snapshot fixture to the current physical format in memory for expected-output comparison.
 * Projected cwd and request-tool tokens remain tokens for comparison with a fresh run.
 * @param text - one complete Session fixture.
 * @returns current-format JSONL with complete event envelopes; the input string and source file remain unchanged.
 */
export function prepareSessionSnapshotFixtureForComparison(text: string): string {
  const parsed = parseSessionFixture(text)
  return encodeCurrentSessionSnapshotFixture(text, parsed)
}

/** Restore fixture tokens materialized only to satisfy released-format validation. */
function restoreProjectedRequestHeader(
  target: Readonly<Record<string, unknown>>,
  source: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const targetData = target['data'] as Record<string, unknown>
  const sourceData = source['data'] as Record<string, unknown>
  const targetHeader = targetData['header'] as Record<string, unknown>
  const sourceHeader = sourceData['header'] as Record<string, unknown>
  const sourceTools = sourceHeader['tools']
  if (sourceTools !== '{{tools}}') return target
  return {
    ...target,
    data: {
      ...targetData,
      header: { ...targetHeader, tools: sourceTools },
    },
  }
}

/** Encode one migrated fixture while retaining projected cwd and request-tool tokens. */
function encodeCurrentSessionSnapshotFixture(text: string, parsed: ParsedSessionFixture): string {
  const header = {
    ...sessionFormatCatalog.encodeCurrentHeader(
      parsed.artifact.header,
      parsed.artifact.inheritedEventCount,
    ),
  }
  const sourceCwd = parsed.sourceHeader['cwd']
  if (typeof sourceCwd === 'string' && /^\{\{cwd\}\}(?:\/|$)/.test(sourceCwd)) header['cwd'] = sourceCwd
  const sourceRequests = text.split(/\r?\n/).filter(line => line.trim().length > 0).slice(1)
    .map(line => JSON.parse(line) as Record<string, unknown>)
    .filter(row => row['type'] === 'request/header')
  let requestIndex = 0
  const output = [
    JSON.stringify(header),
    ...parsed.artifact.events.map((event) => {
      const encoded = sessionFormatCatalog.encodeCurrentEvent(event)
      if (event.type !== 'request/header') return JSON.stringify(encoded)
      const source = sourceRequests[requestIndex++] as Record<string, unknown>
      return JSON.stringify(restoreProjectedRequestHeader(encoded, source))
    }),
  ].join('\n')
  return text.endsWith('\n') ? `${output}\n` : output
}

/** Omit exact request-tool sidecar tokens and materialize projected tool names for validation. */
function normalizeProjectedRow(source: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const record = { ...source }
  if (record['type'] !== 'request/header') return record
  const data = record['data']
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return record
  const header = (data as Record<string, unknown>)['header']
  if (header === null || typeof header !== 'object' || Array.isArray(header)) return record
  const tools = (header as Record<string, unknown>)['tools']
  const normalizedHeader = { ...header as Record<string, unknown> }
  if (tools === '{{tools}}') {
    delete normalizedHeader['tools']
  } else if (Array.isArray(tools) && tools.length > 0
    && tools.every((tool): tool is string => typeof tool === 'string' && tool.length > 0)) {
    normalizedHeader['tools'] = tools.map(name => ({ name, description: '', parameters: {} }))
  } else {
    return record
  }
  record['data'] = { ...data, header: normalizedHeader }
  return record
}

/** Materialize fixture-only header omissions and tokens before physical validation. */
function normalizeProjectedHeader(header: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const normalized = { ...header }
  if (normalized['version'] === 0 && !Object.hasOwn(header, 'delegationDepth')) {
    normalized['delegationDepth'] = 0
  }
  if (typeof header['cwd'] === 'string' && /^\{\{cwd\}\}(?:\/|$)/.test(header['cwd'])) {
    normalized['cwd'] = header['cwd'].replace('{{cwd}}', '/dsh-snapshot-cwd')
  }
  return normalized
}

/** Return how many logical events one physical row contributes for deterministic seq completion. */
function physicalRowCardinality(row: Readonly<Record<string, unknown>>): number {
  if (!PACKED_CHUNK_ROW_TYPES.has(row['type'] as string)) return 1
  const data = row['data']
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return 1
  const payload = (data as Record<string, unknown>)[row['type'] === 'tool-call-chunks' ? 'args' : 'texts']
  return Array.isArray(payload) && payload.length > 0 ? payload.length : 1
}

/** Attach the nearest physical source line while preserving unsupported-migration classification. */
function fixtureFormatError(
  error: unknown,
  headerLine: number,
  rowLines: readonly number[],
  eventLines: readonly number[],
  physicalRow?: number,
): Error {
  const detail = error instanceof Error ? error.message : String(error)
  const locationDetail = error instanceof Error && error.cause instanceof Error
    ? error.cause.message
    : detail
  const storedRow = /^released Session row (\d+)/.exec(locationDetail)
  const event = /Session event (\d+)/.exec(locationDetail)
    ?? / at seq (\d+)/.exec(locationDetail)
    ?? /inherited Session cut (\d+)/.exec(locationDetail)
  let line: number
  if (physicalRow !== undefined) line = rowLines[physicalRow] as number
  else if (storedRow !== null) line = rowLines[Number(storedRow[1])] ?? headerLine
  else if (event === null) line = headerLine
  else line = eventLines[Number(event[1])] ?? headerLine
  const message = `session snapshot line ${line}: ${detail}`
  if (error instanceof SessionFormatUnsupportedMigrationError) {
    return new SessionFormatUnsupportedMigrationError(message, { cause: error })
  }
  return new Error(message, { cause: error })
}

/**
 * Read replay identity, ordering, and fork-seed facts from the JSONL header.
 *
 * @param text - the raw `.jsonl` file contents; the complete artifact is validated and migrated.
 * @returns the migrated header's `id`, `createdAt`, and exact inherited-event count.
 */
export function parseSessionHeader(text: string): {
  id: string
  createdAt: number
  inheritedEventCount: SessionLogOffsetType
} {
  const parsed = parseSessionFixture(text)
  return {
    id: parsed.id,
    createdAt: parsed.createdAt,
    inheritedEventCount: parsed.inheritedEventCount,
  }
}

/**
 * Reconstruct the per-`stream()` replay script from a recorded session log.
 *
 * Reads one embedded stream from each Assistant settlement. A `compaction/summary` explicitly marked
 * as one local LLM-stream call becomes a canonical successful stream from its
 * complete `rawOutput` at the summary's log position. A
 * missing assistant terminator means the live stream threw, so derivation
 * rejects and the scenario must provide an explicit override. Multiple calls
 * may share one turn and step when the loop retries.
 * @param events - the recorded session's events.
 * @returns one `chunks` entry per recorded model call, in call order.
 */
export function deriveReplayScript(events: SessionEvent[]): ReplayEntry[] {
  const script: ReplayEntry[] = []
  const close = (key: string | undefined, chunks: StreamChunk[]): void => {
    if (chunks.length === 0) return
    if (chunks[chunks.length - 1]?.type !== 'finish') {
      throw new Error(
        `llm-replay: model call ${key} ended without a finish chunk (a thrown stream); `
        + 'this scenario needs a replay.override.json sidecar',
      )
    }
    script.push({ kind: 'chunks', chunks })
  }
  for (const event of events) {
    if (event.type === 'compaction/summary') {
      // JSONL decoding crosses an untyped durable boundary, so retain its wider
      // shape even though current in-process producers enforce this correlation.
      const persisted: {
        readonly llmStreamCall?: true
        readonly rawOutput?: ContentBlock[]
        readonly usage?: TokenUsage
      } = event.data
      if (persisted.llmStreamCall === true) {
        if (persisted.rawOutput === undefined) {
          throw new Error('llm-replay: compaction/summary marks an LLM stream call without rawOutput')
        }
        const chunks: StreamChunk[] = []
        for (const [index, block] of persisted.rawOutput.entries()) {
          chunks.push({ type: 'block-start', index, blockType: block.type })
          chunks.push({ type: 'block-end', index, block })
        }
        if (persisted.usage !== undefined) chunks.push({ type: 'usage', usage: persisted.usage })
        chunks.push({ type: 'finish', reason: { kind: 'stop' } })
        script.push({ kind: 'chunks', chunks })
      }
      continue
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
    const chunks = expandAssistantStream(event.data.stream).map(member => member.chunk)
    close(`${String(event.data.turn)}/${String(event.data.step)}`, chunks)
  }
  return script
}

/**
 * One positional patch in an augmentation sidecar: replaces the derived
 * entry at call index `at` (0-based) with `entry`, or appends when `at`
 * equals the derived length (an extra recorded-after-the-fact call, e.g. the
 * retry attempt following an injected transient throw).
 */
export interface ReplayOverridePatch {
  /** 0-based call index into the derived script; == length appends. */
  at: number
  /** The replacement (or appended) entry at that call position. */
  entry: ReplayEntry
}

/**
 * Override sidecar document: either a whole-script replacement (a
 * bare `ReplayEntry[]`) or the augmentation form `{ patches }`, which keeps
 * the JSONL-derived script and swaps only the named call indexes — the shape
 * for "turn N errors, everything else replays as recorded".
 */
export type ReplayOverrideDoc = ReplayEntry[] | { patches: ReplayOverridePatch[] }

const REPLAY_CHUNK_TYPES = new Set<StreamChunk['type']>([
  'block-start',
  'text-delta',
  'reasoning-delta',
  'tool-call-delta',
  'block-end',
  'usage',
  'finish',
])

const FROM_REQUEST_OPEN = '{{fromRequest:'
const FROM_REQUEST_CLOSE = '}}'

/** Collect every string leaf of one JSON-compatible value, in traversal order. */
function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out)
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out)
  }
}

/** Resolve one placeholder pattern against the request corpus; the LAST match wins. */
function resolveFromRequest(pattern: string, corpus: string): string {
  let regex: RegExp
  try {
    regex = new RegExp(pattern, 'g')
  } catch (error) {
    // RegExp construction only throws SyntaxError; String() carries its message.
    throw new Error(`llm-replay: fromRequest has an invalid pattern ${JSON.stringify(pattern)}: ${String(error)}`)
  }
  let last: RegExpExecArray | undefined
  for (const match of corpus.matchAll(regex)) last = match
  if (last === undefined) {
    throw new Error(`llm-replay: fromRequest pattern ${JSON.stringify(pattern)} matched nothing in the request`)
  }
  return last[1] ?? last[0]
}

/** Replace every `{{fromRequest:<pattern>}}` occurrence in one scripted string. */
function substituteString(text: string, corpus: string): string {
  let result = ''
  let cursor = 0
  while (true) {
    const open = text.indexOf(FROM_REQUEST_OPEN, cursor)
    if (open === -1) return result + text.slice(cursor)
    let close = text.indexOf(FROM_REQUEST_CLOSE, open + FROM_REQUEST_OPEN.length)
    if (close === -1) {
      throw new Error(`llm-replay: fromRequest placeholder is unterminated in ${JSON.stringify(text)}`)
    }
    // The last two braces of a consecutive `}` run terminate the placeholder,
    // so a pattern may end with a brace quantifier like `[0-9a-f]{4}`.
    while (text[close + FROM_REQUEST_CLOSE.length] === '}') close += 1
    const pattern = text.slice(open + FROM_REQUEST_OPEN.length, close)
    result += text.slice(cursor, open) + resolveFromRequest(pattern, corpus)
    cursor = close + FROM_REQUEST_CLOSE.length
  }
}

/** Deep-copy one JSON-compatible value with scripted placeholders resolved. */
function substituteValue(value: unknown, corpus: string): unknown {
  if (typeof value === 'string') {
    return value.includes(FROM_REQUEST_OPEN) ? substituteString(value, corpus) : value
  }
  if (Array.isArray(value)) return value.map(item => substituteValue(item, corpus))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteValue(item, corpus)]))
  }
  return value
}

/**
 * Bind recorded session roles from the live request, then resolve scripted placeholders.
 *
 * `{{session:N}}` becomes the live id of recorded role N. A `started subagent <id>`
 * leaf binds that id to the next unbound child role before the child calls the model.
 * `{{fromRequest:<regex>}}` then resolves against the same request.
 * @param entry - the scripted entry about to replay.
 * @param messages - the live request messages.
 * @param liveSessionIds - recorded-role slots; a learned background child id is written here.
 * @returns the entry with session tokens and request placeholders replaced.
 */
export function resolveReplayEntry(
  entry: ReplayEntry,
  messages: GenerateOptions['messages'],
  liveSessionIds: (string | undefined)[],
): ReplayEntry {
  inferStartedSubagents(messages, liveSessionIds)
  return resolveScriptedEntry(materializeSessionTokens(entry, liveSessionIds), messages)
}

/**
 * Resolve every `{{fromRequest:<regex>}}` placeholder in one scripted entry
 * against the live request. The corpus is every string leaf of the request
 * messages joined by newlines; the pattern's LAST corpus match wins and its
 * first capture group (or, without one, the whole match) substitutes in place.
 * Scenario sidecars use this to script arguments no static file can know,
 * such as a randomly minted goal id the model must echo back. A pattern that
 * matches nothing, an invalid pattern, and an unterminated placeholder each
 * fail loud. The last two braces of a consecutive `}` run terminate the
 * placeholder, so a pattern may end with a brace quantifier but cannot
 * contain `}}` followed by further pattern content. Derived entries pass
 * through the same resolution as sidecar entries.
 * @param entry - the scripted entry about to replay.
 * @param messages - the live request messages searched by the placeholders.
 * @returns the entry itself when no placeholder appears, else a resolved deep copy.
 */
export function resolveScriptedEntry(entry: ReplayEntry, messages: GenerateOptions['messages']): ReplayEntry {
  if (!JSON.stringify(entry).includes(FROM_REQUEST_OPEN)) return entry
  const leaves: string[] = []
  collectStrings(messages, leaves)
  return substituteValue(entry, leaves.join('\n')) as ReplayEntry
}

/** Replace typed recorded-session tokens with the live sessions bound at the same corpus indexes. */
function materializeSessionTokens(entry: ReplayEntry, liveSessionIds: readonly (string | undefined)[]): ReplayEntry {
  if (!JSON.stringify(entry).includes('{{session:')) return entry
  const replace = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value.replace(/\{\{session:([1-9]\d*)\}\}/g, (_token, ordinal: string) => {
        const live = liveSessionIds[Number(ordinal) - 1]
        if (live === undefined) {
          throw new Error(`llm-replay: session token {{session:${ordinal}}} was used before that recorded session bound`)
        }
        return live
      })
    }
    if (Array.isArray(value)) return value.map(replace)
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]))
    }
    return value
  }
  return replace(entry) as ReplayEntry
}

/** Learn a background child id from the stable tool-result text before that child reaches its first model call. */
function inferStartedSubagents(
  messages: GenerateOptions['messages'],
  liveSessionIds: (string | undefined)[],
): void {
  const leaves: string[] = []
  collectStrings(messages, leaves)
  for (const leaf of leaves) {
    for (const match of leaf.matchAll(/started subagent ([^\s"'<>]+)/g)) {
      const id = match[1]
      /* v8 ignore next -- the fixed regular expression always has capture group 1. */
      if (id === undefined || liveSessionIds.includes(id)) continue
      const index = liveSessionIds.findIndex((value, candidate) => candidate > 0 && value === undefined)
      if (index < 0) return
      liveSessionIds[index] = id
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function invalidOverride(file: string, location: string, detail: string): never {
  throw new Error(`llm-replay: invalid override ${file}: ${location} ${detail}`)
}

function readChunks(value: unknown, file: string, location: string): StreamChunk[] {
  if (!Array.isArray(value)) invalidOverride(file, location, 'chunks must be an array')
  for (const [index, chunk] of value.entries()) {
    if (!isRecord(chunk)
      || typeof chunk['type'] !== 'string'
      || !REPLAY_CHUNK_TYPES.has(chunk['type'] as StreamChunk['type'])) {
      invalidOverride(file, `${location}.chunks[${index}]`, 'must have a known StreamChunk type')
    }
  }
  return value as StreamChunk[]
}

function readReplayEntry(value: unknown, file: string, location: string): ReplayEntry {
  if (!isRecord(value)) invalidOverride(file, location, 'must be an object')
  switch (value['kind']) {
    case 'chunks': {
      const waitFile = value['waitFile']
      const keys = waitFile === undefined ? ['kind', 'chunks'] : ['kind', 'chunks', 'waitFile']
      if (!hasExactKeys(value, keys)) invalidOverride(file, location, 'has invalid chunks-entry fields')
      if (waitFile === undefined) {
        return { kind: 'chunks', chunks: readChunks(value['chunks'], file, location) }
      }
      if (typeof waitFile !== 'string' || waitFile.length === 0) {
        invalidOverride(file, location, 'waitFile must be a non-empty string')
      }
      return { kind: 'chunks', chunks: readChunks(value['chunks'], file, location), waitFile }
    }
    case 'throw': {
      const accepted = value['accepted']
      const keys = accepted === undefined
        ? ['kind', 'chunks', 'message', 'code']
        : ['kind', 'chunks', 'message', 'code', 'accepted']
      if (!hasExactKeys(value, keys)) {
        invalidOverride(file, location, 'has invalid throw-entry fields')
      }
      if (typeof value['message'] !== 'string' || value['message'].length === 0) {
        invalidOverride(file, location, 'message must be a non-empty string')
      }
      if (typeof value['code'] !== 'string' || value['code'].length === 0) {
        invalidOverride(file, location, 'code must be a non-empty string')
      }
      if (accepted !== undefined && typeof accepted !== 'boolean') {
        invalidOverride(file, location, 'accepted must be a boolean')
      }
      return {
        kind: 'throw',
        chunks: readChunks(value['chunks'], file, location),
        message: value['message'],
        code: value['code'],
        ...(accepted === undefined ? {} : { accepted }),
      }
    }
    case 'hang': {
      const readyFile = value['readyFile']
      const keys = readyFile === undefined ? ['kind'] : ['kind', 'readyFile']
      if (!hasExactKeys(value, keys)) invalidOverride(file, location, 'has invalid hang-entry fields')
      if (readyFile !== undefined && (typeof readyFile !== 'string' || readyFile.length === 0)) {
        invalidOverride(file, location, 'readyFile must be a non-empty string')
      }
      return { kind: 'hang', ...(readyFile === undefined ? {} : { readyFile }) }
    }
    default:
      return invalidOverride(file, location, `has unknown kind ${JSON.stringify(value['kind'])}`)
  }
}

function readOverrideDoc(value: unknown, file: string): ReplayOverrideDoc {
  if (Array.isArray(value)) return value.map((entry, index) => readReplayEntry(entry, file, `entry ${index}`))
  if (!isRecord(value) || !hasExactKeys(value, ['patches']) || !Array.isArray(value['patches'])) {
    return invalidOverride(file, 'document', 'must be a ReplayEntry[] or { patches: [...] }')
  }
  return {
    patches: value['patches'].map((value, index): ReplayOverridePatch => {
      const location = `patch ${index}`
      if (!isRecord(value) || !hasExactKeys(value, ['at', 'entry'])) {
        return invalidOverride(file, location, 'must contain exactly at and entry')
      }
      const at = value['at']
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) {
        return invalidOverride(file, location, 'at must be a non-negative safe integer')
      }
      return { at, entry: readReplayEntry(value['entry'], file, `${location}.entry`) }
    }),
  }
}

/**
 * Load the PRIMARY session's replay script: the sidecar override when present
 * (whole-script replacement or `{ patches }` augmentation over the derived
 * script), else the script derived from the session JSONL (fail-loud when the
 * fixture is missing).
 * @param config - the fixture paths; only `file` and `overrideFile` are consulted.
 * @returns the resolved primary-session script.
 */
export function loadReplayScript(config: ReplayConfig): ReplayEntry[] {
  const fixture = readPrimaryFixture(config)
  return resolveReplayScript(config, fixture)
}

/** Read a primary JSONL unless a whole-script sidecar intentionally occupies the same path. */
function readPrimaryFixture(config: ReplayConfig): ParsedSessionFixture | undefined {
  if (!existsSync(config.file) || config.file === config.overrideFile) return undefined
  return parseSessionFixture(readFileSync(config.file, 'utf8'))
}

/** Resolve an override or derive from one already validated and migrated fixture. */
function applyOverrideDoc(script: ReplayEntry[], doc: ReplayOverrideDoc, file: string): ReplayEntry[] {
  if (Array.isArray(doc)) return doc
  const derivedLength = script.length
  const seenIndexes = new Set<number>()
  for (const patch of doc.patches) {
    if (patch.at > derivedLength) {
      throw new Error(
        `llm-replay: override patch index ${String(patch.at)} out of range `
        + `(derived script has ${derivedLength} call(s); == length appends): ${file}`,
      )
    }
    if (seenIndexes.has(patch.at)) {
      throw new Error(`llm-replay: duplicate override patch index ${patch.at}: ${file}`)
    }
    seenIndexes.add(patch.at)
    script[patch.at] = patch.entry
  }
  return script
}

function resolveReplayScript(
  config: ReplayConfig,
  fixture: ParsedSessionFixture | undefined,
): ReplayEntry[] {
  if (config.overrideFile !== undefined && existsSync(config.overrideFile)) {
    const doc = readOverrideDoc(JSON.parse(readFileSync(config.overrideFile, 'utf8')) as unknown, config.overrideFile)
    if (Array.isArray(doc)) return doc
    return applyOverrideDoc(deriveScriptFromFixture(config.file, fixture), doc, config.overrideFile)
  }
  return deriveScriptFromFixture(config.file, fixture)
}

/** Derive a script from an already migrated fixture, failing loud when it is absent. */
function deriveScriptFromFixture(file: string, fixture: ParsedSessionFixture | undefined): ReplayEntry[] {
  if (fixture === undefined) {
    throw new Error(`llm-replay: fixture not found: ${file} — run \`pnpm run test:snapshot:record\` first`)
  }
  return deriveReplayScript(fixture.events)
}

/**
 * Load the primary and child scripts in bind order. Child derivation begins at
 * the v0 header's inherited-event cut so parent chunks are never replayed as child calls.
 *
 * @param config - the fixture paths: the primary log plus any recorded child logs.
 * @returns the primary script first, then the child scripts in bind order.
 */
export function loadSessionScripts(config: ReplayConfig): SessionScript[] {
  const primaryFixture = readPrimaryFixture(config)
  const primaryEntries = resolveReplayScript(config, primaryFixture)
  // The override path replaces the derived script but carries no header; read
  // the header off the JSONL when it exists, else use a stable default so an
  // override-only fixture (header-less) still orders first as the primary.
  const primaryHeader = primaryFixture ?? { id: '', createdAt: 0 }
  const primary: SessionScript = {
    recordedId: primaryHeader.id, createdAt: primaryHeader.createdAt, entries: primaryEntries, primary: true,
  }
  const childFiles = config.childFiles ?? []
  const childOverrideFiles = config.childOverrideFiles
  if (childOverrideFiles !== undefined && childOverrideFiles.length !== childFiles.length) {
    throw new Error(
      `llm-replay: childOverrideFiles length ${String(childOverrideFiles.length)} `
      + `must match childFiles length ${String(childFiles.length)}`,
    )
  }
  const children: SessionScript[] = []
  for (const [index, childFile] of childFiles.entries()) {
    if (!existsSync(childFile)) {
      throw new Error(`llm-replay: child fixture not found: ${childFile} — re-record the scenario`)
    }
    const text = readFileSync(childFile, 'utf8')
    const fixture = parseSessionFixture(text)
    // Derive the child's script from its own events only — events AT OR after the seed
    // boundary.
    const ownEvents = fixture.events.slice(fixture.inheritedEventCount)
    let entries = deriveReplayScript(ownEvents)
    const overridePath = childOverrideFiles?.[index]
    if (overridePath !== undefined) {
      if (!existsSync(overridePath)) throw new Error(`llm-replay: child override not found: ${overridePath}`)
      const doc = readOverrideDoc(JSON.parse(readFileSync(overridePath, 'utf8')) as unknown, overridePath)
      entries = applyOverrideDoc(entries, doc, overridePath)
    }
    children.push({
      recordedId: fixture.id,
      createdAt: fixture.createdAt,
      entries,
      primary: false,
    })
  }
  // Synchronous children start in creation order; the id only stabilizes timestamp ties.
  // XXX(concurrent-subagents): concurrent children need an explicit first-call ordinal.
  children.sort((a, b) => a.createdAt - b.createdAt || a.recordedId.localeCompare(b.recordedId))
  return [primary, ...children]
}

/**
 * Wait `paceMs` between chunk yields, aborting the wait (and the stream) the
 * moment the signal fires — a paced replay must cancel as promptly as a burst
 * one.
 */
function waitForFile(file: string, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('aborted'))
  if (existsSync(file)) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setInterval(() => {
      if (!existsSync(file)) return
      finish()
      resolve()
    }, 5)
    const onAbort = (): void => {
      finish()
      reject(new Error('aborted'))
    }
    const finish = (): void => {
      clearInterval(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function paceDelay(paceMs: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, paceMs)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Yield a recorded stream back, honoring abort like a real adapter.
 * @param entry - scripted call outcome.
 * @param signal - caller cancellation observed between chunks and during a hang.
 * @param paceMs - delay before each chunk; `0` streams without waiting.
 * @returns the recorded chunks, or a hang that ends only when the signal aborts.
 */
export async function* replayEntry(entry: ReplayEntry, signal: AbortSignal | undefined,
  paceMs: number): AsyncIterable<StreamChunk> {
  switch (entry.kind) {
    case 'chunks':
      if (entry.waitFile !== undefined) await waitForFile(entry.waitFile, signal)
      for (const chunk of entry.chunks) {
        if (signal?.aborted) throw new Error('aborted')
        if (paceMs > 0) await paceDelay(paceMs, signal)
        yield chunk
      }
      return
    case 'throw':
      // Replay the THROW branch of the LLM contract: emit whatever the adapter
      // streamed before it threw (so the loop sees the same partial output it
      // saw live), then throw the recorded error (e.g. a provider 401, or a
      // mid-stream STREAM_CLOSED after partial chunks).
      for (const chunk of entry.chunks) {
        if (signal?.aborted) throw new Error('aborted')
        if (paceMs > 0) await paceDelay(paceMs, signal)
        yield chunk
      }
      throw new LlmError(entry.message, entry.code)
    case 'hang':
      // Replay a stream that stalls until cancelled (mirrors MockAdapter): one
      // chunk, then wait for abort and surface it as the consumer expects.
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'partial' }
      if (entry.readyFile !== undefined) writeFileSync(entry.readyFile, '')
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) { reject(new Error('aborted')); return }
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
      /* v8 ignore next -- unreachable: the hang promise only ever rejects (on abort), never resolves; control never reaches here */
      return
    /* v8 ignore next -- sidecar entries are validated before they reach the closed local union. */
    default:
      return assertNever(entry, 'llm-replay replay entry')
  }
}
