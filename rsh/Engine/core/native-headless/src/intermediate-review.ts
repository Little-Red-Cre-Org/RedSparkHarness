/** Host-configured checkpoint instructions and bounded validation of one CLI review report. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, realpathSync, type BigIntStats } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type {} from '@redspark/rsh-session/types'
import type { ContextSnapshotSection, ToolCallId } from '@redspark/rsh-llm/native'
import { observeArtifact, resolveDeliveryChecks, type ArtifactCheck, type ArtifactObservation } from './delivery-checks.ts'

const REPORT_BYTE_LIMIT = 64 * 1024

/** An ordered set of review instructions and a workspace-relative report destination. */
export interface IntermediateReview {
  readonly reportPath: string
  readonly checkpoints: readonly {
    readonly id: string
    readonly instruction: string
    readonly requireComparison: boolean
    readonly evidence: readonly ArtifactCheck[]
  }[]
  readonly beforeTools: ReadonlyMap<string, readonly string[]>
}

/** Bounded report rejection reason and optional configured checkpoint ID. */
export type ReviewFailure = {
  readonly reason: 'missing' | 'preexisting' | 'non-canonical' | 'not-regular-file' | 'inaccessible' | 'changed'
    | 'too-large' | 'malformed-json' | 'invalid-report' | 'missing-checkpoint' | 'unexpected-checkpoint' | 'invalid-checkpoint'
    | 'comparison-required' | 'evidence-failed' | 'evidence-unavailable' | 'turn-not-completed'
  readonly checkpoint?: string
  readonly checkId?: string
}

/** One bounded check observed against a checkpoint's actual workspace artifact. */
export type EvidenceObservation = ArtifactObservation & { readonly checkpoint: string; readonly id: string; readonly path: string }

/** Report and artifact facts observed before a named tool or successful CLI delivery. */
export type ReviewEvidenceCheck = {
  readonly reportFailure?: ReviewFailure
  readonly observations: readonly EvidenceObservation[]
} & ({ readonly phase: 'tool'; readonly tool: string; readonly callId: ToolCallId } | { readonly phase: 'delivery'; readonly attempt?: number })

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /** Records checkpoint report validation and artifact check results with digests at admission or delivery. */
    'headless/review-evidence': ReviewEvidenceCheck
  }
}

function workspaceMatches(workspace: string, identity: BigIntStats): boolean {
  try {
    return realpathSync.native(workspace) === workspace && sameIdentity(identity, lstatSync(workspace, { bigint: true }))
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('code' in error)) throw error
    return false
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasFields(value: Record<string, unknown>, ...fields: string[]): boolean {
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function hasOptionalFields(value: Record<string, unknown>, required: readonly string[], optional: readonly string[]): boolean {
  return required.every(field => Object.hasOwn(value, field))
    && Object.keys(value).every(field => required.includes(field) || optional.includes(field))
}

/**
 * Parse an optional trusted Headless app review configuration.
 * @param value - the profile's intermediateReview field.
 * @returns the validated settings, if configured.
 */
export function resolveIntermediateReview(value: unknown): IntermediateReview | undefined {
  if (value === undefined) return undefined
  if (!object(value) || !hasOptionalFields(value, ['reportPath', 'checkpoints'], ['beforeTools'])) {
    throw new Error('native-headless: intermediateReview requires reportPath and checkpoints')
  }
  const { reportPath, checkpoints } = value
  if (!nonempty(reportPath) || /[\\:\0]/.test(reportPath)
    || reportPath.split('/').some(part => !nonempty(part) || part === '.' || part === '..' || /[. ]$/.test(part))) {
    throw new Error('native-headless: intermediateReview.reportPath requires a normalized workspace-relative file path')
  }
  if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
    throw new Error('native-headless: intermediateReview.checkpoints must be a nonempty array')
  }
  const ids = new Set<string>()
  const ordered = (checkpoints as readonly unknown[]).map((entry) => {
    if (!object(entry) || !hasOptionalFields(entry, ['id', 'instruction'], ['requireComparison', 'evidence'])
      || typeof entry.id !== 'string'
      || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(entry.id) || !nonempty(entry.instruction)) {
      throw new Error('native-headless: each intermediateReview checkpoint requires an identifier and a nonempty instruction')
    }
    if (entry.requireComparison !== undefined && typeof entry.requireComparison !== 'boolean') {
      throw new Error('native-headless: intermediateReview checkpoint requireComparison must be a boolean')
    }
    if (ids.has(entry.id)) throw new Error(`native-headless: duplicate intermediateReview checkpoint id "${entry.id}"`)
    ids.add(entry.id)
    const evidence = resolveDeliveryChecks(entry.evidence).map((check) => {
      if (check.kind === 'command' || check.path === reportPath) {
        throw new Error('native-headless: checkpoint evidence requires a JSON or CSV artifact separate from the review report')
      }
      return check
    })
    return { id: entry.id, instruction: entry.instruction, requireComparison: entry.requireComparison === true, evidence }
  })
  const smallestReport = { checkpoints: Object.fromEntries(ordered.map(({ id, requireComparison }) => [id, {
    method: 'x',
    evidence: 'x',
    comparison: requireComparison ? { status: 'compared', alternative: 'x', result: 'x' }
      : { status: 'not-applicable', reason: 'x' },
  }])) }
  if (Buffer.byteLength(JSON.stringify(smallestReport)) > REPORT_BYTE_LIMIT) {
    throw new Error(`native-headless: the smallest valid intermediateReview report exceeds ${REPORT_BYTE_LIMIT} bytes`)
  }
  const beforeTools = new Map<string, readonly string[]>()
  if (value.beforeTools !== undefined) {
    if (!object(value.beforeTools) || Object.keys(value.beforeTools).length === 0) {
      throw new Error('native-headless: intermediateReview.beforeTools must map exact tool names to checkpoint IDs')
    }
    for (const [tool, dependencies] of Object.entries(value.beforeTools)) {
      if (!nonempty(tool) || tool.trim() !== tool || !Array.isArray(dependencies) || dependencies.length === 0
        || new Set(dependencies).size !== dependencies.length || !dependencies.every(id =>
        ordered.some(checkpoint => checkpoint.id === id && checkpoint.evidence.length > 0))) {
        throw new Error(`native-headless: intermediateReview.beforeTools requires distinct evidence checkpoints for "${tool}"`)
      }
      beforeTools.set(tool, dependencies as string[])
    }
  }
  return { reportPath, checkpoints: ordered, beforeTools }
}

/** Name of the recorded runtime-context section for the one-shot review. */
export const INTERMEDIATE_REVIEW_SECTION = 'delivery:intermediate-review'

/**
 * Render the review instructions into the Session's runtime-context snapshot.
 * @param review - trusted configuration for this fresh CLI turn.
 * @returns the section recorded before model sampling.
 */
export function intermediateReviewSection(review: IntermediateReview): ContextSnapshotSection {
  const instructions = review.checkpoints.map(({ id, instruction, requireComparison }) =>
    `- ${id}: ${instruction}${requireComparison ? ' (Comparison required.)' : ''}`)
  return { name: INTERMEDIATE_REVIEW_SECTION, text: [
    'Intermediate result review is required for this turn. Plan the checkpoints in order. Collect and review their evidence before committing to expensive work or steps that depend on the result.',
    'Follow choices the task specifies. For material assumptions it leaves open, compare plausible alternatives using available evidence before choosing. If a comparison is inapplicable, explain why.',
    ...instructions,
    ...review.checkpoints.flatMap(({ id, evidence }) => evidence.map(check => `- Required evidence for ${id}: ${JSON.stringify(check)}`)),
    ...[...review.beforeTools].map(([tool, checkpoints]) =>
      `- Tool ${JSON.stringify(tool)} requires valid report entries and evidence for ${JSON.stringify(checkpoints)} before it can run.`),
    `As each checkpoint completes, write or update its entry in the JSON report at the workspace-relative path ${JSON.stringify(review.reportPath)} (maximum ${REPORT_BYTE_LIMIT} bytes). Save the entry before starting work that depends on that checkpoint, retain completed entries, and finish the report before the final answer.`,
    'Use one top-level "checkpoints" object keyed by exactly the listed IDs. For each ID provide nonempty "method" and "evidence" strings and a "comparison" object. Describe the chosen method and the concrete observations or results supporting it.',
    'Use {"status":"compared","alternative":"...","result":"..."} to identify a plausible alternative and report what the comparison showed. If comparison is inapplicable and the checkpoint does not require it, use {"status":"not-applicable","reason":"..."} with a concrete reason.',
  ].join('\n') }
}

function checkpointComparisonStatus(value: unknown): 'compared' | 'not-applicable' | undefined {
  if (!object(value) || !hasFields(value, 'method', 'evidence', 'comparison')
    || !nonempty(value.method) || !nonempty(value.evidence) || !object(value.comparison)) return undefined
  const comparison = value.comparison
  switch (comparison.status) {
    case 'compared':
      return hasFields(comparison, 'status', 'alternative', 'result') && nonempty(comparison.alternative) && nonempty(comparison.result)
        ? comparison.status : undefined
    case 'not-applicable':
      return hasFields(comparison, 'status', 'reason') && nonempty(comparison.reason) ? comparison.status : undefined
    default:
      return undefined
  }
}

function validateReport(value: unknown, review: IntermediateReview, selected?: ReadonlySet<string>): ReviewFailure | undefined {
  if (!object(value) || !hasFields(value, 'checkpoints') || !object(value.checkpoints)) return { reason: 'invalid-report' }
  for (const { id, requireComparison } of review.checkpoints) {
    if (selected !== undefined && !selected.has(id)) continue
    if (!Object.hasOwn(value.checkpoints, id)) return { reason: 'missing-checkpoint', checkpoint: id }
    const status = checkpointComparisonStatus(value.checkpoints[id])
    if (status === undefined) return { reason: 'invalid-checkpoint', checkpoint: id }
    if (requireComparison && status !== 'compared') return { reason: 'comparison-required', checkpoint: id }
  }
  if (Object.keys(value.checkpoints).some(id => !review.checkpoints.some(checkpoint => checkpoint.id === id))) {
    return { reason: 'unexpected-checkpoint' }
  }
  return undefined
}

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function reportEntry(path: string, workspace: string): { entry?: BigIntStats } | ReviewFailure {
  for (let current = path; ; current = dirname(current)) {
    let entry: BigIntStats
    try {
      entry = lstatSync(current, { bigint: true })
    } catch (error: unknown) {
      if (absent(error) && current !== workspace) continue
      return { reason: 'inaccessible' }
    }
    if (entry.isSymbolicLink() || realpathSync.native(current) !== current) return { reason: 'non-canonical' }
    if (current === path) return { entry }
    return entry.isDirectory() ? {} : { reason: 'non-canonical' }
  }
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function sameVersion(left: BigIntStats, right: BigIntStats): boolean {
  return sameIdentity(left, right) && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs
}

function readReport(review: IntermediateReview, workspace: string, identity: BigIntStats,
  selected?: ReadonlySet<string>): ReviewFailure | undefined {
  const path = resolve(workspace, review.reportPath)
  try {
    if (realpathSync.native(workspace) !== workspace || !sameIdentity(identity, lstatSync(workspace, { bigint: true }))) {
      return { reason: 'changed' }
    }
    const candidate = reportEntry(path, workspace)
    if ('reason' in candidate) return candidate
    if (candidate.entry === undefined) return { reason: 'missing' }
    if (!candidate.entry.isFile()) return { reason: 'not-regular-file' }
    if (candidate.entry.nlink !== 1n) return { reason: 'non-canonical' }
    const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const fd = openSync(path, flags)
    try {
      const opened = fstatSync(fd, { bigint: true })
      if (!opened.isFile() || opened.nlink !== 1n || !sameVersion(opened, candidate.entry)) return { reason: 'changed' }
      if (process.platform === 'linux' && readlinkSync(`/proc/self/fd/${fd}`) !== path) return { reason: 'non-canonical' }
      if (opened.size > BigInt(REPORT_BYTE_LIMIT)) return { reason: 'too-large' }
      const buffer = Buffer.alloc(REPORT_BYTE_LIMIT + 1)
      let length = 0
      while (length < buffer.length) {
        const count = readSync(fd, buffer, length, buffer.length - length, null)
        if (count === 0) break
        length += count
      }
      if (length > REPORT_BYTE_LIMIT) return { reason: 'too-large' }
      const current = reportEntry(path, workspace)
      if ('reason' in current) return current
      if (current.entry === undefined || !sameVersion(opened, current.entry)
        || !sameVersion(opened, fstatSync(fd, { bigint: true }))
        || !sameIdentity(identity, lstatSync(workspace, { bigint: true }))) return { reason: 'changed' }
      let value: unknown
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))) as unknown
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error
        return { reason: 'malformed-json' }
      }
      return validateReport(value, review, selected)
    } finally {
      closeSync(fd)
    }
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('code' in error)) throw error
    return { reason: 'inaccessible' }
  }
}

/**
 * Require an unused report path before sampling and capture the workspace for the final read.
 * @param review - trusted configuration for this invocation.
 * @param cwd - configured CLI workspace.
 * @returns a preflight failure or a closure that validates the settled report.
 */
export function prepareIntermediateReview(review: IntermediateReview, cwd: string): ReviewFailure | {
  matchesWorkspace: (path: string) => boolean
  report: (selected?: ReadonlySet<string>) => ReviewFailure | undefined
  evidence: (selected?: ReadonlySet<string>) => readonly EvidenceObservation[]
} {
  try {
    const workspace = realpathSync.native(cwd)
    const identity = lstatSync(workspace, { bigint: true })
    if (!identity.isDirectory()) return { reason: 'non-canonical' }
    const candidate = reportEntry(resolve(workspace, review.reportPath), workspace)
    if ('reason' in candidate) return candidate
    if (candidate.entry !== undefined) return { reason: 'preexisting' }
    return {
      matchesWorkspace: path => path === workspace && workspaceMatches(workspace, identity),
      report: selected => readReport(review, workspace, identity, selected),
      evidence: (selected) => {
        const available = workspaceMatches(workspace, identity)
        const observations = review.checkpoints.flatMap(checkpoint => selected === undefined || selected.has(checkpoint.id)
          ? checkpoint.evidence.map(check => ({
            checkpoint: checkpoint.id, id: check.id, path: check.path,
            ...available ? observeArtifact(check, workspace) : { status: 'error' as const, reason: 'artifact-io' as const },
          })) : [])
        return available && !workspaceMatches(workspace, identity)
          ? observations.map(({ checkpoint, id, path }) => ({ checkpoint, id, path, status: 'error', reason: 'artifact-io' }))
          : observations
      },
    }
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('code' in error)) throw error
    return { reason: 'inaccessible' }
  }
}
