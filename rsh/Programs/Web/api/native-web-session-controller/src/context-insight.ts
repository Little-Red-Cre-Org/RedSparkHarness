/** Read-only context and usage inspection over a Native Session's admitted log. */
import { diffLines } from 'diff'
import { z } from 'zod'
import { lastAssistantStreamChunk } from '@redspark/rsh-llm/native'
import type { LlmTokenPrices } from '@redspark/rsh-llm/native'
import { catalogTokenRates } from '@redspark/rsh-llm-pi-ai/native'
import type {} from '@redspark/rsh-compaction/native'
import type {} from '@redspark/rsh-native-tools/types'
import type {} from '@redspark/rsh-llm-retry/types'
import { parseExitStatus } from '@redspark/rsh-shell/native'
import type { ContentBlock, Message, TokenUsage } from '@redspark/rsh-llm/native'
import { deriveContextPressure, estimateContent, estimateMessage, estimateToolsTokens, ROLE_OVERHEAD } from '@redspark/rsh-token-meter/native'
import { SessionId, type EpochHeader, type RequestContext, type SessionEvent, type SurfaceEvent } from '@redspark/rsh-session/types'
import { deriveEventMessage, foldSurface, isReplacementSurfaceEvent, isSurfaceEvent } from '@redspark/rsh-session/surface'
import type {} from '@redspark/rsh-subagent-protocol'
import type {
  NativeContextActivity, NativeContextCategory, NativeContextDetail, NativeContextDetailRequest, NativeContextPage, NativeContextSnapshot,
  NativeContextStep, NativeContextSummary,
} from '@redspark/rsh-client-native-session/list-types'
import { ContextWorkflow } from './context-workflow.ts'

const dayMs = 86_400_000
const overviewDays = 56
const evidenceLimit = 256
const pageSize = 24
const textLimit = 2_048
const purposeTextLimit = 320
const requestPreviewItems = 6
const requestPreviewText = 320

type Composition = NativeContextSummary['composition']
type Day = NativeContextSummary['days'][number]
type Usage = NonNullable<Day['usage']>
type Item = Omit<NativeContextDetail['items'][number], 'entry' | 'nextOffset' | 'text'> & { text: () => string }
type Attachment = NonNullable<Item['attachments']>[number]
type Attempt = SessionEvent<'assistant/message' | 'assistant/attempt'>
type RequestEvidence = NonNullable<NativeContextDetail['evidence']>
type PreviewItem = RequestEvidence['input'][number]

const emptyComposition = (): Composition => ({
  system: 0, tools: 0, user: 0, injected: 0, skills: 0, reasoning: 0, answers: 0, toolCalls: 0, toolResults: 0,
})

function contentText(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
    case 'reasoning': return block.text
    case 'tool-call': return block.arguments
    case 'tool-result': return block.content.map(contentText).filter(Boolean).join('\n')
    default: return '' // Attachments and unrecognized extension blocks have no textual preview.
  }
}

function attachmentPreviews(blocks: readonly ContentBlock[], found: Attachment[] = []): Item['attachments'] {
  for (const block of blocks) {
    if (found.length === requestPreviewItems) break
    if (block.type === 'image') {
      const { name, mediaType, width, height, bytes } = block.attachment
      found.push({ type: 'image', name: name?.slice(0, requestPreviewText), mediaType, width, height, bytes })
    } else if (block.type === 'file') {
      const { name, bytes } = block.attachment
      found.push({ type: 'file', name: name.slice(0, requestPreviewText), bytes })
    } else if (block.type === 'tool-result') attachmentPreviews(block.content, found)
  }
  return found.length === 0 ? undefined : found
}

function categoryOf(event: Exclude<SurfaceEvent, { type: 'system/message' }>, block: ContentBlock): NativeContextCategory {
  switch (event.type) {
    case 'user/message': {
      const source = event.data.source
      if (source.kind === 'user') return 'user'
      return source.kind.startsWith('skill-') ? 'skills' : 'injected'
    }
    case 'assistant/message': {
      if (block.type === 'reasoning') return 'reasoning'
      if (block.type === 'tool-call') return 'toolCalls'
      return 'answers'
    }
    case 'tool/result': return 'toolResults'
  }
}

type PricedBlock = { category: NativeContextCategory; tokens: number; blocks: readonly ContentBlock[] }

function pricedBlocks(event: SurfaceEvent, message: Message | null, from = 0, to?: number): PricedBlock[] {
  if (message === null) return []
  if (event.type === 'system/message') return [{ category: 'system', tokens: estimateMessage(message), blocks: message.content }]
  return message.content.slice(from, to).map((block, index) => ({
    category: categoryOf(event, block), tokens: estimateContent([block]) + (from + index === 0 ? ROLE_OVERHEAD : 0),
    blocks: [block],
  }))
}

function messageItems(event: SurfaceEvent, message: Message, from: number, to: number): Item[] {
  return pricedBlocks(event, message, from, to).map(({ category, tokens, blocks }) => {
    const block = blocks[0]
    return {
      category, sequence: event.seq, tokens, text: () => blocks.map(contentText).filter(Boolean).join('\n'),
      attachments: attachmentPreviews(blocks),
      ...block?.type === 'tool-call' ? { name: block.name } : {},
    }
  })
}

function previewBlock(category: NativeContextCategory, block: ContentBlock): PreviewItem {
  const text = contentText(block)
  return { category, text: text.slice(0, requestPreviewText), attachments: attachmentPreviews([block]),
    ...text.length > requestPreviewText ? { clipped: true } : {}, ...block.type === 'tool-call' ? { name: block.name } : {} }
}

function retryBoundary(event: SessionEvent, preceding: SessionEvent | undefined, pending: Attempt | undefined): boolean {
  return event.type === 'llm/retry-started' || (pending?.type === 'assistant/attempt'
    && (preceding?.type === 'compaction/summary' || preceding?.type === 'compaction/prune') && isReplacementSurfaceEvent(event))
}

function sameAttemptStep(left: Attempt, right: Attempt): boolean {
  return left.data.turn === right.data.turn && left.data.step === right.data.step
}

function previousAttempt(prefix: readonly SessionEvent[], current: Attempt): Attempt | undefined {
  let prior: Attempt | undefined
  let pending: Attempt | undefined
  for (const event of prefix) {
    if (event.type === 'step/start' || event.type === 'step/end' || retryBoundary(event, prefix[event.seq - 1], pending)) {
      prior = pending ?? prior
      pending = undefined
    } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      if (pending !== undefined && !sameAttemptStep(pending, event)) prior = pending
      pending = event
    }
  }
  return pending === undefined || sameAttemptStep(pending, current) ? prior : pending
}

function requestEvidence(
  prefix: readonly SessionEvent[], nodes: ReturnType<typeof foldSurface>['nodes'], header: EpochHeader | undefined, attempt: Attempt,
): RequestEvidence {
  const previous = previousAttempt(prefix, attempt)
  const priorEvents = previous === undefined ? [] : prefix.slice(0, previous.seq)
  const priorNodes = new Set(foldSurface(priorEvents).nodes)
  const inputs: PreviewItem[] = []
  const supplemental: PreviewItem[] = []
  const delta = emptyComposition()
  let inputCount = 0
  for (const seq of nodes) {
    if (priorNodes.delete(seq)) continue
    const event = prefix[seq] as SurfaceEvent
    const message = deriveEventMessage(event)
    if (message === null) continue
    if (previous !== undefined) for (const block of pricedBlocks(event, message)) delta[block.category] += block.tokens
    for (const block of message.content) {
      const category = event.type === 'system/message' ? 'system' : categoryOf(event, block)
      inputCount++
      const previews = category === 'user' ? inputs : supplemental
      if (previews.length < requestPreviewItems) previews.push(previewBlock(category, block))
    }
  }
  for (const seq of priorNodes) {
    const event = priorEvents[seq] as SurfaceEvent
    for (const block of pricedBlocks(event, deriveEventMessage(event))) delta[block.category] -= block.tokens
  }
  const priorHeader = priorEvents.findLast(event => event.type === 'request/header')?.data.header
  delta.tools = header === priorHeader ? 0 : estimateToolsTokens(header) - estimateToolsTokens(priorHeader)
  const changes = (Object.keys(delta) as NativeContextCategory[]).filter(category => delta[category] !== 0)
    .map(category => ({ category, tokens: delta[category] }))
  const reply: PreviewItem[] = []
  let replyCount = 0
  if (attempt.type === 'assistant/message') for (const block of attempt.data.message.content) {
    if (block.type === 'reasoning') continue
    replyCount++
    if (reply.length < requestPreviewItems) reply.push(previewBlock(categoryOf(attempt, block), block))
  }
  return { input: [...inputs, ...supplemental].slice(0, requestPreviewItems), reply,
    ...inputCount > requestPreviewItems ? { inputClipped: true } : {},
    ...replyCount > requestPreviewItems ? { replyClipped: true } : {},
    ...attempt.type === 'assistant/attempt' ? { replyUnavailable: true } : {},
    ...previous === undefined ? {} : { changes } }
}

function toolItems(tools: NonNullable<EpochHeader['tools']>, total: number): Item[] {
  let consumed = 1
  let assigned = 0
  return tools.map((tool, index) => {
    const text = JSON.stringify(tool)
    consumed += text.length + 1
    const cumulative = index === tools.length - 1 ? total : Math.ceil(consumed / 4)
    const tokens = cumulative - assigned
    assigned = cumulative
    return { category: 'tools', name: tool.name, text: () => text, tokens }
  })
}

type ConfiguredTokenPrices = (provider: string, model: string) => LlmTokenPrices | undefined

function cacheCharge(tokens: number, rate: number | undefined): number | undefined {
  return tokens === 0 ? 0 : rate === undefined ? undefined : tokens * rate
}

function pricedCache(
  rates: LlmTokenPrices, cached: number, read: number | undefined, write: number | undefined,
): number | undefined {
  if (cached === 0) return 0
  if (read !== undefined && write !== undefined && read + write === cached) {
    const readCharge = cacheCharge(read, rates.cacheRead)
    const writeCharge = cacheCharge(write, rates.cacheWrite)
    return readCharge === undefined || writeCharge === undefined ? undefined : readCharge + writeCharge
  }
  return rates.cacheRead === rates.cacheWrite ? cacheCharge(cached, rates.cacheRead) : undefined
}

function observedUsage(
  sample: TokenUsage | undefined, route: Pick<RequestContext, 'provider' | 'model'> | undefined,
  configured: ConfiguredTokenPrices | undefined,
): Usage | undefined {
  if (sample === undefined) return undefined
  const { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite,
    reasoningTokens: reasoning, totalTokens } = sample
  const reported = input + output + (cacheRead ?? 0) + (cacheWrite ?? 0)
  const total = totalTokens ?? reported
  if (!Number.isSafeInteger(total) || total < reported) return undefined
  const exact = totalTokens !== undefined || cacheRead !== undefined && cacheWrite !== undefined
  const rates = !exact || route === undefined ? undefined
    : configured?.(route.provider, route.model) ?? catalogTokenRates(route.provider, route.model, total - output)
  const cached = total - input - output
  const read = cacheRead ?? (exact && cached === 0 ? 0 : exact && cacheWrite !== undefined ? cached - cacheWrite : undefined)
  const write = cacheWrite ?? (exact && cached === 0 ? 0 : exact && cacheRead !== undefined ? cached - cacheRead : undefined)
  const cacheCost = rates === undefined ? undefined : pricedCache(rates, cached, read, write)
  const estimatedUsd = rates === undefined || cacheCost === undefined ? undefined
    : (input * rates.input + output * rates.output + cacheCost) / 1_000_000
  return { input, output, total, unpriced: estimatedUsd === undefined ? 1 : 0, incomplete: exact ? 0 : 1,
    ...estimatedUsd === undefined ? {} : { estimatedUsd }, ...read === undefined ? {} : { cacheRead: read },
    ...write === undefined ? {} : { cacheWrite: write }, ...reasoning === undefined ? {} : { reasoning } }
}

function usageFrom(
  event: SessionEvent<'assistant/message' | 'assistant/attempt'>, route: RequestContext | undefined,
  configured: ConfiguredTokenPrices | undefined,
): Usage | undefined {
  const sample = event.type === 'assistant/message' ? event.data.usage : undefined
  return observedUsage(sample ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage,
    event.type === 'assistant/message' ? event.data.message.source : route, configured)
}

function combineUsage(left: Usage | undefined, right: Usage): Usage {
  if (left === undefined) return right
  return {
    input: left.input + right.input, output: left.output + right.output, total: left.total + right.total,
    unpriced: left.unpriced + right.unpriced, incomplete: left.incomplete + right.incomplete,
    ...(left.estimatedUsd === undefined && right.estimatedUsd === undefined ? {}
      : { estimatedUsd: (left.estimatedUsd ?? 0) + (right.estimatedUsd ?? 0) }),
    ...(left.cacheRead === undefined || right.cacheRead === undefined ? {} : { cacheRead: left.cacheRead + right.cacheRead }),
    ...(left.cacheWrite === undefined || right.cacheWrite === undefined ? {} : { cacheWrite: left.cacheWrite + right.cacheWrite }),
    ...(left.reasoning === undefined || right.reasoning === undefined ? {} : { reasoning: left.reasoning + right.reasoning }),
  }
}

function parseToolJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    // Failed tool admission can leave a malformed argument string in the Session log.
    return undefined
  }
}

type ToolArguments = { command?: unknown; path?: unknown; file_path?: unknown; pattern?: unknown; code?: unknown; program?: unknown }

function toolActivity(seq: number, time: number, name: string, value: unknown): NativeContextActivity | undefined {
  const args: ToolArguments = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  if (name === 'bash' || name === 'pwsh' || name === 'run_code') {
    const script = typeof args.command === 'string' ? args.command : typeof args.code === 'string' ? args.code : args.program
    return { seq, time, kind: 'command', label: name, state: 'pending',
      ...typeof script === 'string' ? { text: script.slice(0, textLimit) } : {} }
  }
  if (['read', 'read_file', 'write', 'write_file', 'edit', 'grep', 'glob', 'str_replace_editor', 'view_image'].includes(name)) {
    const path = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : args.pattern
    const operation = name === 'str_replace_editor' && typeof args.command === 'string' ? args.command : name
    const filePath = name === 'grep' || name === 'glob' ? undefined
      : typeof path === 'string' && path.length > 0 && path.length <= textLimit
        && !/^(?:[\/\\]|[a-z]:)/iu.test(path) ? path : undefined
    return { seq, time, kind: 'file', label: operation, state: 'pending',
      ...typeof path === 'string' ? { text: path.slice(0, textLimit) } : {},
      ...filePath === undefined ? {} : { filePath } }
  }
  return undefined
}

const fileDiffs = z.object({ diffs: z.array(z.object({ oldText: z.string().nullable(), newText: z.string() })) })

function applyDiff(entry: NativeContextActivity, meta: unknown): void {
  if (entry.kind !== 'file' || entry.state !== 'ok' || meta === undefined) return
  const parsed = fileDiffs.safeParse(meta)
  if (!parsed.success || parsed.data.diffs.length === 0) return
  let added = 0
  let removed = 0
  for (const hunk of parsed.data.diffs) for (const part of diffLines(hunk.oldText ?? '', hunk.newText)) {
    if (part.added) added += part.count
    if (part.removed) removed += part.count
  }
  entry.addedLines = added
  entry.removedLines = removed
}

function settleTool(entry: NativeContextActivity, time: number, failed: boolean, blocks: readonly ContentBlock[]): void {
  entry.durationMs = Math.max(0, time - entry.time)
  entry.state = failed ? 'failed' : 'ok'
  if (entry.kind !== 'command') return
  const first = blocks[0]
  if (first?.type !== 'text') return
  if (entry.label !== 'bash' && entry.label !== 'pwsh' || failed) return
  if (/^started background job [^\s]+$/u.test(first.text)) {
    entry.state = 'background'
    return
  }
  const status = parseExitStatus(first.text)
  if (/\n\[timed out after \d+ms\]$/u.test(status.body)) entry.state = 'timedOut'
  else if ('signal' in status) entry.state = 'failed'
  if ('exitCode' in status) {
    entry.exitCode = status.exitCode
    if (status.exitCode !== 0 && entry.state !== 'timedOut') entry.state = 'failed'
  }
}

function activeDuration(intervals: readonly (readonly [number, number])[]): number {
  let total = 0
  let end = 0
  for (const [start, until] of [...intervals].sort(([left], [right]) => left - right)) {
    total += Math.max(0, until - Math.max(start, end))
    end = Math.max(end, until)
  }
  return total
}

function topNames(names: ReadonlyMap<string, number> | undefined): Day['programs'] {
  return [...names ?? []].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 8).map(([name, count]) => ({ name, count }))
}

function incrementName(index: Map<number, Map<string, number>>, day: number, value: string): void {
  const name = value.slice(0, 96)
  if (name === '') return
  const counts = index.get(day) ?? new Map<string, number>()
  counts.set(name, (counts.get(name) ?? 0) + 1)
  index.set(day, counts)
}

const teamTask = z.object({ teamId: z.string(), task: z.object({
  id: z.string(), subject: z.string(), description: z.string(), ownerId: z.string().optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'deleted']), blockedBy: z.array(z.string()),
}) })
const teamMessage = z.object({ message: z.object({
  senderName: z.string(), targetId: z.string(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
}) })
const delegation = z.object({
  label: z.string().optional(), name: z.string().optional(), targetId: z.string().optional(),
  childSessionId: z.string().optional(), childId: z.string().optional(), id: z.string().optional(),
  error: z.string().optional(), mode: z.string().optional(), report: z.string().optional(), stopReason: z.string().optional(),
})
const childResult = z.object({ kind: z.literal('subagent'), childSessionId: z.string().min(1), stopReason: z.literal('completed') })

function teamText(content: readonly { type: string; text?: string | undefined }[]): { text?: string } {
  const text = content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
    .join('\n').slice(0, textLimit)
  return text === '' ? {} : { text }
}

function collaboration(event: SessionEvent): NativeContextActivity | undefined {
  const base = { seq: event.seq, time: event.time, label: event.type }
  const type: string = event.type
  if (type === 'team/task') {
    const parsed = teamTask.safeParse(event.data)
    if (!parsed.success) return undefined
    const { teamId, task } = parsed.data
    return { ...base, kind: 'task', teamId, taskId: task.id, label: task.subject.slice(0, textLimit),
      text: task.description.slice(0, textLimit), ...(task.ownerId === undefined ? {} : { participant: task.ownerId }),
      taskStatus: task.status, dependencies: task.blockedBy.slice(0, 16) }
  }
  if (type === 'team/message/queued') {
    const parsed = teamMessage.safeParse(event.data)
    if (!parsed.success) return undefined
    const { message } = parsed.data
    return { ...base, kind: 'message', participant: message.senderName, target: message.targetId, ...teamText(message.content) }
  }
  if (type.startsWith('team/message/')) return { ...base, kind: 'message' }
  if (type.startsWith('subagent/')) {
    const entry = delegation.safeParse(event.data)
    if (!entry.success) return { ...base, kind: 'agent' }
    const { label, name, targetId, childSessionId, childId, id, error, mode, report, stopReason } = entry.data
    const detail = error ?? report ?? mode ?? stopReason
    const target = targetId ?? childSessionId ?? childId ?? id
    return { ...base, kind: 'agent', label: (label ?? name ?? base.label).slice(0, textLimit),
      ...detail === undefined ? {} : { text: detail.slice(0, textLimit) },
      ...type === 'subagent/catalog' && label !== undefined && target !== undefined ? { delegated: true } : {},
      ...target === undefined ? {} : { target } }
  }
  return undefined
}

function diagnostic(event: SessionEvent): NativeContextActivity | undefined {
  const base = { seq: event.seq, time: event.time, label: event.type }
  switch (event.type) {
    case 'request/context': return { ...base, kind: 'model', text: `${event.data.provider} / ${event.data.model}` }
    case 'compaction/end': return { ...base, kind: 'compaction',
      state: event.data.error === undefined ? 'ok' : 'failed',
      ...event.data.error === undefined ? {} : { text: event.data.error.slice(0, textLimit) } }
    case 'compaction/prune': return { ...base, kind: 'pruning' }
    case 'tool/result': {
      const result = childResult.safeParse(event.data.meta)
      if (!result.success || event.data.message.content[0].isError) return undefined
      const preview = teamText(event.data.message.content[0].content)
      return preview.text === undefined ? undefined : { ...base, kind: 'message', label: 'subagent-output',
        senderSessionId: SessionId(result.data.childSessionId), ...preview }
    }
    case 'user/message': {
      const source = event.data.source
      if (source.kind === 'user') return undefined
      if (source.kind === 'agent-message' || source.kind === 'subagent-settled') {
        const content = source.kind === 'agent-message' ? event.data.content.slice(1) : event.data.content
        return { ...base, kind: 'message', label: source.kind, senderSessionId: source.senderSessionId, ...teamText(content) }
      }
      if (source.kind.startsWith('team-message')) {
        return { ...base, kind: 'message', ...teamText(event.data.content),
          ...'senderName' in source && typeof source.senderName === 'string' ? { participant: source.senderName } : {} }
      }
      const text = event.data.content.map(contentText).join('\n').slice(0, textLimit)
      return { ...base, kind: source.kind.startsWith('skill-') ? 'skill' : 'injection', label: source.kind, text }
    }
    default:
      // Optional coordination providers publish their own records.
      return collaboration(event)
  }
}

/**
 * Inspect a log cut. The inherited prefix contributes model context but no new activity or usage.
 * @param events - complete contiguous Session log as admitted by the history reader.
 * @param inheritedCount - first owned sequence.
 * @param inspection - also collect the attempt timeline and activity.
 * @param page - exclusive upper sequence bounds for older timeline and activity.
 * @param configured - saved provider prices for the exact route, when available.
 * @returns summary and, when requested, the most recent attempt and activity evidence.
 */
export function inspectNativeContext(
  events: readonly SessionEvent[], inheritedCount: number, inspection: boolean, page: NativeContextPage = {},
  configured?: ConfiguredTokenPrices,
): NativeContextSnapshot {
  const { replacements } = foldSurface(events)
  const replacementBySeq = new Map(replacements.map(replacement => [replacement.seq, replacement.shadowedSeqs]))
  const attached = new Map<number, readonly { category: NativeContextCategory; tokens: number }[]>()
  const composition = emptyComposition()
  const days = new Map<number, Day>()
  const steps: NativeContextStep[] = []
  const activity: NativeContextActivity[] = []
  let purpose: string | undefined
  let turnOutput: SessionEvent<'assistant/message'> | undefined
  let completedOutput: readonly ContentBlock[] | undefined
  const workflow = inspection ? new ContextWorkflow() : undefined
  const pendingTools = new Map<string, { time: number; activity?: NativeContextActivity }>()
  const nestedTools = new Map<string, NativeContextActivity | undefined>()
  const programs = new Map<number, Map<string, number>>()
  const skills = new Map<number, Map<string, number>>()
  const toolNames = new Map<number, Map<string, number>>()
  let route: RequestContext | undefined
  let attemptUsage: {
    event: SessionEvent<'assistant/message' | 'assistant/attempt'>
    time: number
    usage?: Usage
    cacheUsage?: Usage
    composition: Composition
  } | undefined
  let totals: Usage | undefined
  let missingUsage = 0
  let timing: { seq: number; time: number; attempt: number; toolIntervals: [number, number][]; row?: NativeContextStep } | undefined
  let activeStep: { turn: number; step: number; time: number } | undefined

  const keepLast = <T>(target: T[], value: T): void => {
    target.push(value)
    if (target.length > evidenceLimit * 2) target.splice(0, evidenceLimit)
  }
  const dayOf = (time: number): Day => {
    const day = Math.floor(time / dayMs)
    const existing = days.get(day)
    if (existing !== undefined) return existing
    const created: Day = {
      day, turns: 0, steps: 0, tools: 0, missingUsage: 0, programs: [], skills: [], toolNames: [], composition: emptyComposition(),
    }
    days.set(day, created)
    return created
  }
  const recordTool = (event: SessionEvent, name: string, args: unknown): NativeContextActivity | undefined => {
    const day = dayOf(event.time)
    day.tools++
    incrementName(toolNames, day.day, name)
    const entry = toolActivity(event.seq, event.time, name, args)
    if (name === 'bash' || name === 'pwsh') {
      const program = entry?.text?.trim().match(/^[a-z0-9_.\/\\-]+(?=\s|$)/iu)?.[0]
      if (program !== undefined) incrementName(programs, day.day, program)
    }
    return entry
  }
  const addUsage = (day: Day, usage: Usage | undefined): void => {
    if (usage === undefined) {
      day.missingUsage++
      missingUsage++
    } else {
      day.usage = combineUsage(day.usage, usage)
      totals = combineUsage(totals, usage)
    }
  }
  const addActiveTime = (start: number, end: number): void => {
    if (end < start) return
    if (start === end) {
      const day = dayOf(start)
      day.activeMs ??= 0
      return
    }
    const lastDay = Math.floor((end - 1) / dayMs)
    const firstDay = Math.max(Math.floor(start / dayMs), lastDay - overviewDays + 1)
    for (let day = firstDay; day <= lastDay; day++) {
      const midnight = day * dayMs
      const bucket = dayOf(midnight)
      bucket.activeMs = (bucket.activeMs ?? 0) + Math.min(end, midnight + dayMs) - Math.max(start, midnight)
    }
  }
  const flushAttempt = (): void => {
    if (attemptUsage === undefined) return
    if (attemptUsage.event.seq >= inheritedCount) {
      const day = dayOf(attemptUsage.time)
      const bucket = day.composition
      for (const category of Object.keys(bucket) as NativeContextCategory[]) bucket[category] += attemptUsage.composition[category]
      addUsage(day, attemptUsage.usage)
      if (attemptUsage.event.type === 'assistant/message') {
        const usage = attemptUsage.cacheUsage
        if (usage === undefined || usage.incomplete !== 0 || usage.cacheRead === undefined || usage.cacheWrite === undefined
          || usage.input + usage.cacheRead + usage.cacheWrite !== usage.total - usage.output) {
          day.missingCacheHit = (day.missingCacheHit ?? 0) + 1
        } else {
          const cacheHit = day.cacheHit ?? { readTokens: 0, promptTokens: 0 }
          cacheHit.readTokens += usage.cacheRead
          cacheHit.promptTokens += usage.total - usage.output
          day.cacheHit = cacheHit
        }
      }
    }
    attemptUsage = undefined
  }
  for (const event of events) {
    const owned = event.seq >= inheritedCount
    if (inspection && owned && purpose === undefined && event.type === 'user/message' && event.data.source.kind === 'user') {
      // A delegated prompt can append a separate runtime instruction block after the task.
      const first = event.data.content.find(block => block.type === 'text' && block.text.trim() !== '')
      if (first?.type === 'text') purpose = first.text.trim().slice(0, purposeTextLimit)
    }
    const showsStep = inspection && owned && (page.stepsBefore === undefined || event.seq < page.stepsBefore)
    const showsActivity = inspection && owned && (page.activityBefore === undefined || event.seq < page.activityBefore)
    if (retryBoundary(event, events[event.seq - 1], attemptUsage?.event)) {
      flushAttempt()
      if (timing !== undefined) timing = { seq: event.seq, time: event.time, attempt: timing.attempt + 1, toolIntervals: [] }
    }

    switch (event.type) {
      case 'turn/start':
        if (owned) dayOf(event.time).turns++
        turnOutput = undefined
        activeStep = undefined
        break
      case 'turn/end':
        if (activeStep?.turn === event.data.turn) activeStep = undefined
        if (owned && event.data.reason.kind === 'completed' && turnOutput?.data.turn === event.data.turn) {
          completedOutput = turnOutput.data.message.content
        }
        turnOutput = undefined
        break
      case 'step/start':
        flushAttempt()
        if (owned) dayOf(event.time).steps++
        activeStep = owned ? { ...event.data, time: event.time } : undefined
        timing = { seq: event.seq, time: event.time, attempt: 1, toolIntervals: [] }
        break

      case 'step/end':
        flushAttempt()
        if (activeStep?.turn === event.data.turn && activeStep.step === event.data.step) {
          addActiveTime(activeStep.time, event.time)
          activeStep = undefined
        }
        if (timing?.row !== undefined) {
          timing.row.throughSeq = event.seq
          timing.row.durationMs = Math.max(0, event.time - timing.time)
          timing.row.toolMs = activeDuration(timing.toolIntervals)
        }
        timing = undefined
        break
      case 'request/context':
        route = event.data
        break
      case 'request/header':
        composition.tools = estimateToolsTokens(event.data.header)
        break
      case 'compaction/summary':
        if (owned && (event.data.usage !== undefined || event.data.llmStreamCall === true)) {
          addUsage(dayOf(event.time), observedUsage(event.data.usage, event.data, configured))
        }
        break
      case 'assistant/message':
      case 'assistant/attempt': {
        if (inspection && owned && event.type === 'assistant/message' && event.data.message.content.length !== 0) turnOutput = event
        const previous = attemptUsage?.event
        if (previous !== undefined && (!sameAttemptStep(previous, event)
          || previous.seq < inheritedCount && owned)) flushAttempt()
        const observed = usageFrom(event, route, configured)
        const usage = observed ?? attemptUsage?.usage
        const time = timing !== undefined && timing.seq >= inheritedCount ? timing.time : event.time
        attemptUsage = { event, time, composition: { ...composition }, ...usage === undefined ? {} : { usage },
          ...observed === undefined ? {} : { cacheUsage: observed } }
        if (!showsStep && timing?.row !== undefined) {
          steps.pop()
          delete timing.row
        }
        if (showsStep && timing !== undefined) {
          const row: NativeContextStep = {
            seq: event.seq, fromSeq: timing.seq, throughSeq: event.seq, time: timing.time, turn: event.data.turn, step: event.data.step,
            attempt: timing.attempt, composition: { ...composition },
            ...route === undefined ? {} : { provider: route.provider, model: route.model },
            ...route?.contextWindow === undefined ? {} : { capacity: route.contextWindow },
            ...usage === undefined ? {} : { usage },
            modelMs: Math.max(0, event.time - timing.time),
          }
          if (timing.row === undefined) keepLast(steps, row)
          else steps[steps.length - 1] = row
          timing.row = row
        }
        break
      }
      case 'user/message': {
        const source = event.data.source
        if (owned && source.kind.startsWith('skill-invocation') && 'name' in source && typeof source.name === 'string') {
          incrementName(skills, dayOf(event.time).day, source.name)
        }
        break
      }
      case 'tool/call': {
        if (!owned) break
        const entry = recordTool(event, event.data.name, parseToolJson(event.data.arguments))
        if (inspection) {
          if (entry !== undefined && showsActivity) keepLast(activity, entry)
          pendingTools.set(event.data.callId, { time: event.time, ...entry === undefined ? {} : { activity: entry } })
        }
        break
      }
      case 'tool/result': {
        if (!inspection || !owned) break
        const result = event.data.message.content[0]
        const call = pendingTools.get(result.toolCallId)
        if (call !== undefined) {
          if (call.activity !== undefined) {
            settleTool(call.activity, event.time, result.isError === true, result.content)
            applyDiff(call.activity, event.data.meta)
          }
          timing?.toolIntervals.push([call.time, event.time])
          pendingTools.delete(result.toolCallId)
        }
        break
      }
      case 'tool/ptc-dispatch-start': {
        const entry = owned ? recordTool(event, event.data.name, event.data.arguments) : undefined
        nestedTools.set(event.data.subCallId, inspection ? entry : undefined)
        if (entry !== undefined && showsActivity) keepLast(activity, entry)
        break
      }
      case 'tool/ptc-dispatch': {
        const id = event.data.subCallId
        const entry = nestedTools.has(id) ? nestedTools.get(id)
          : owned ? recordTool(event, event.data.name, event.data.arguments) : undefined
        nestedTools.delete(id)
        if (inspection && entry !== undefined) {
          if (entry.seq === event.seq && showsActivity) keepLast(activity, entry)
          settleTool(entry, event.time, event.data.isError, event.data.content)
        }
        break
      }
      default:
        // This reader observes a narrow set of merge-extensible log facts.
        break
    }
    const workflowRecord = owned ? workflow?.observe(event, textLimit) : undefined
    if (showsActivity) {
      const record = workflowRecord ?? diagnostic(event)
      if (record !== undefined) keepLast(activity, record)
    }
    if (isSurfaceEvent(event)) {
      for (const seq of replacementBySeq.get(event.seq) ?? []) {
        for (const item of attached.get(seq) ?? []) composition[item.category] -= item.tokens
        attached.delete(seq)
      }
      const items = pricedBlocks(event, deriveEventMessage(event)).map(({ category, tokens }) => ({ category, tokens }))
      for (const item of items) composition[item.category] += item.tokens
      if (items.length > 0) attached.set(event.seq, items)
    }
  }
  flushAttempt()
  const pressure = deriveContextPressure(events)
  const stepPage = steps.slice(-evidenceLimit)
  const activityPage = activity.slice(-evidenceLimit)
  const olderSteps = steps.length > evidenceLimit ? stepPage[0]?.seq : undefined
  const olderActivity = activity.length > evidenceLimit ? activityPage[0]?.seq : undefined
  const recentDays = [...days.values()].sort((left, right) => left.day - right.day).slice(-overviewDays)
  const truncated = recentDays.some(({ day }) => [programs, skills, toolNames].some(index => (index.get(day)?.size ?? 0) > 8))
  return {
    summary: { days: recentDays
      .map(day => ({ ...day, programs: topNames(programs.get(day.day)), skills: topNames(skills.get(day.day)),
        toolNames: topNames(toolNames.get(day.day)) })),
    composition, missingUsage,
    ...totals === undefined ? {} : { totals },
    ...pressure.projectedTokens === undefined ? {} : { pressure: pressure.projectedTokens },
    ...pressure.contextWindow === undefined ? {} : { capacity: pressure.contextWindow },
    ...(truncated ? { ledgersTruncated: true } : {}),
    },
    steps: stepPage,
    activity: activityPage,
    ...purpose === undefined ? {} : { purpose },
    ...completedOutput === undefined ? {} : { completedOutput: teamText(completedOutput).text },
    ...olderSteps === undefined ? {} : { olderSteps },
    ...olderActivity === undefined ? {} : { olderActivity },
    pending: timing !== undefined,
  }
}

/**
 * Read a page of a prompt from an immutable log cut.
 * @param events - complete contiguous Session log.
 * @param request - an attempt or current prompt and a continuation position.
 * @returns bounded text previews or one item's next text segment.
 */
export function nativeContextDetail(events: readonly SessionEvent[], request: NativeContextDetailRequest): NativeContextDetail {
  const { seq, cursor = 0, cut: pinned, entry, offset = 0 } = request
  const attempt = seq === undefined ? undefined : events[seq]
  if (seq !== undefined && attempt?.type !== 'assistant/message' && attempt?.type !== 'assistant/attempt') {
    throw new RangeError('native context: the selected attempt is unavailable')
  }
  if (seq !== undefined && pinned !== undefined && pinned !== seq) throw new RangeError('native context: attempt cut changed')
  const cut = seq ?? pinned ?? events.length
  if (cut > events.length) throw new RangeError('native context: log cut is unavailable')
  const prefix = events.slice(0, cut)
  const header = prefix.findLast(event => event.type === 'request/header')?.data.header
  const surface = foldSurface(prefix)
  const start = entry ?? cursor
  const end = start + (entry === undefined ? pageSize : 1)
  const items: Item[] = []
  let length = 0
  for (const index of surface.nodes) {
    // The canonical fold admits only surface events and returns their sequences in this prefix.
    const event = prefix[index] as SurfaceEvent
    const message = deriveEventMessage(event)
    if (message === null) continue
    const count = event.type === 'system/message' ? 1 : message.content.length
    if (start < length + count && end > length) {
      items.push(...messageItems(event, message, Math.max(0, start - length), end - length))
    }
    length += count
    if (length > end) break
  }
  if (length <= end) {
    const tools = header?.tools ?? []
    const from = Math.max(0, start - length)
    if (from < tools.length && end > length) {
      items.push(...toolItems(tools, estimateToolsTokens(header)).slice(from, end - length))
    }
    length += tools.length
  }
  const segment = ({ text, ...item }: Item, index: number, from: number): NativeContextDetail['items'][number] => {
    const value = text()
    if (entry !== undefined && from >= value.length) throw new RangeError('native context: item segment is unavailable')
    const to = from + textLimit
    return { ...item, entry: index, text: value.slice(from, to), ...to >= value.length ? {} : { nextOffset: to } }
  }
  if (entry !== undefined) {
    const item = items[0]
    if (item === undefined) throw new RangeError('native context: item segment is unavailable')
    return { cut, items: [segment(item, entry, offset)] }
  }
  if (cursor > length) throw new RangeError('native context: the item cursor is unavailable')
  const page = items.map((item, index) => segment(item, cursor + index, 0))
  const next = cursor + page.length
  const evidence = cursor === 0 && (attempt?.type === 'assistant/message' || attempt?.type === 'assistant/attempt')
    ? requestEvidence(prefix, surface.nodes, header, attempt) : undefined
  return { cut, items: page, ...next >= length ? {} : { cursor: next }, ...evidence === undefined ? {} : { evidence } }
}
