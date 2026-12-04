/** Wire values for Native Session context inspection. */
import { z } from 'zod'

const count = z.number().int().nonnegative()
const composition = z.strictObject({
  system: count, tools: count, user: count, injected: count, skills: count,
  reasoning: count, answers: count, toolCalls: count, toolResults: count,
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
const activity = z.strictObject({
  seq: count, time: count, kind: activityKind,
  label: z.string(), text: z.string().optional(), durationMs: count.optional(),
  exitCode: z.number().int().optional(), filePath: z.string().optional(),
  addedLines: count.optional(), removedLines: count.optional(), participant: z.string().optional(), target: z.string().optional(),
  teamId: z.string().optional(), taskId: z.string().optional(), dependencies: z.array(z.string()).optional(),
  taskStatus: z.enum(['pending', 'in_progress', 'completed', 'deleted']).optional(),
  state: z.enum(['ok', 'failed', 'pending', 'background', 'timedOut']).optional(),
})

/** Bounded Session inspection snapshot. Prompt text is fetched through a separate operation. */
export const nativeContextSchema = z.strictObject({
  summary: nativeContextSummarySchema, steps: z.array(step), activity: z.array(activity),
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
    text: z.string(), tokens: count, entry: count, nextOffset: count.optional(),
  })),
  cursor: count.optional(), cut: count,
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
