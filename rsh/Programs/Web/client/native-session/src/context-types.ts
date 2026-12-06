/** Wire values for Native Session context inspection. */
import { z } from 'zod'
import { brandString } from '@redspark/rsh-brand'
import type { SessionId } from '@redspark/rsh-session/types'
import type { WorkflowRunId } from '@redspark/rsh-workflow/types'

const count = z.number().int().nonnegative()
const composition = z.strictObject({
  system: count, tools: count, user: count, injected: count, skills: count,
  reasoning: count, answers: count, toolCalls: count, toolResults: count,
})

const attachment = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('image'), name: z.string().optional(), bytes: count, mediaType: z.string(), width: count, height: count }),
  z.strictObject({ type: z.literal('file'), name: z.string(), bytes: count }),
])
const evidenceItem = z.strictObject({
  category: composition.keyof(), name: z.string().optional(), text: z.string(),
  attachments: z.array(attachment).optional(), clipped: z.literal(true).optional(),
})
const requestEvidence = z.strictObject({
  input: z.array(evidenceItem), reply: z.array(evidenceItem),
  inputClipped: z.literal(true).optional(), replyClipped: z.literal(true).optional(), replyUnavailable: z.literal(true).optional(),
  changes: z.array(z.strictObject({ category: composition.keyof(), tokens: z.number().int() })).optional(),
})

const namedCount = z.strictObject({ name: z.string(), count })

const usage = z.strictObject({
  input: count, output: count, total: count, cacheRead: count.optional(),
  cacheWrite: count.optional(), reasoning: count.optional(),
  estimatedUsd: z.number().nonnegative().optional(), unpriced: count, incomplete: count,
})

/** Compact Session-list metadata. Days index exact usage by UTC epoch day. */
export const nativeContextSummarySchema = z.strictObject({
  days: z.array(z.strictObject({ day: count, turns: count, steps: count, tools: count,
    usage: usage.optional(), missingUsage: count,
    activeMs: count.optional(), cacheHit: z.strictObject({ readTokens: count, promptTokens: count }).optional(),
    missingCacheHit: count.optional(),
    programs: z.array(namedCount), skills: z.array(namedCount), toolNames: z.array(namedCount), composition })),
  composition, totals: usage.optional(), missingUsage: count,
  pressure: count.optional(), capacity: count.optional(), ledgersTruncated: z.boolean().optional(),
})

/** A stored Session's compact context metadata. */
export type NativeContextSummary = z.infer<typeof nativeContextSummarySchema>

/** Mutually exclusive categories of reconstructed prompt and tool schema content. */
export type NativeContextCategory = keyof z.infer<typeof composition>

const step = z.strictObject({
  seq: count, fromSeq: count, throughSeq: count, turn: count, step: count, attempt: count, time: count, composition,
  model: z.string().optional(), provider: z.string().optional(), capacity: count.optional(),
  usage: usage.optional(), modelMs: count.optional(), toolMs: count.optional(), durationMs: count.optional(),
})
const activityKind = z.enum(['compaction', 'pruning', 'injection', 'skill', 'model', 'command', 'file', 'agent', 'task', 'message'])
const workflow = z.strictObject({
  runId: z.string().transform(brandString<WorkflowRunId>), name: z.string().optional(),
  member: count.optional(), phase: z.string().optional(),
  status: z.enum(['started', 'dispatched', 'completed', 'failed', 'cancelled', 'interrupted']),
})
const activity = z.strictObject({
  seq: count, time: count, kind: activityKind,
  label: z.string(), text: z.string().optional(), durationMs: count.optional(),
  exitCode: z.number().int().optional(), filePath: z.string().optional(),
  addedLines: count.optional(), removedLines: count.optional(), participant: z.string().optional(), target: z.string().optional(),
  senderSessionId: z.string().min(1).transform(brandString<SessionId>).optional(),
  delegated: z.literal(true).optional(),
  teamId: z.string().optional(), taskId: z.string().optional(), dependencies: z.array(z.string()).optional(),
  taskStatus: z.enum(['pending', 'in_progress', 'completed', 'deleted']).optional(),
  state: z.enum(['ok', 'failed', 'pending', 'background', 'timedOut']).optional(),
  workflow: workflow.optional(),
})

/** Bounded inspection with excerpts of the first owned request and the latest completed output. */
export const nativeContextSchema = z.strictObject({
  summary: nativeContextSummarySchema, steps: z.array(step), activity: z.array(activity),
  purpose: z.string().max(320).optional(),
  completedOutput: z.string().max(2048).optional(),
  pending: z.boolean(), olderSteps: count.optional(), olderActivity: count.optional(),
})

/** Context inspection snapshot and attempt timeline. */
export type NativeContextSnapshot = z.infer<typeof nativeContextSchema>

/** One diagnostic or tool activity record in a Session. */
export type NativeContextActivity = z.infer<typeof activity>

/** One provider call in the Session's attempt timeline. */
export type NativeContextStep = z.infer<typeof step>

/** One complete or bounded preview of an admitted model-facing item. */
export const nativeContextDetailSchema = z.strictObject({
  items: z.array(z.strictObject({
    category: composition.keyof(), name: z.string().optional(), sequence: count.optional(),
    text: z.string(), tokens: count, entry: count, nextOffset: count.optional(), attachments: z.array(attachment).optional(),
  })),
  cursor: count.optional(), cut: count, evidence: requestEvidence.optional(),
})

/** A page of request composition items in model-facing order. */
export type NativeContextDetail = z.infer<typeof nativeContextDetailSchema>

/** Prompt selection and continuation for one previously admitted context cut. */
export interface NativeContextDetailRequest {
  readonly seq?: number | undefined
  readonly cursor?: number | undefined
  readonly cut?: number | undefined
  readonly entry?: number | undefined
  readonly offset?: number | undefined
}

/** Max number of Session summaries in one Native overview request. */
export const NATIVE_CONTEXT_OVERVIEW_PAGE = 16

/** Exclusive upper sequence bounds for one archived attempt or event page. */
export interface NativeContextPage {
  readonly stepsBefore?: number | undefined
  readonly activityBefore?: number | undefined
}
