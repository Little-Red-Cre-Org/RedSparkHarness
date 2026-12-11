/** Host settings and filesystem checks for one-shot CLI delivery. */
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { writableRoots } from '@redspark/rsh-sandbox/roots'
import { resolveIntermediateReview, type IntermediateReview } from './intermediate-review.ts'
import { resolveDeliveryChecks, type DeliveryCheck } from './delivery-checks.ts'

/** Delivery settings parsed separately from reusable Session execution settings. */
export interface HeadlessDelivery {
  readonly allowWorkspaceFileMutations: boolean
  readonly reportRunResult: boolean
  readonly additionalWritableRoots: readonly string[]
  readonly requiredOutputPaths: readonly string[]
  readonly intermediateReview?: IntermediateReview
  readonly deliveryChecks: readonly DeliveryCheck[]
}

function pathList(value: unknown, field: string): readonly string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`native-headless: ${field} must be an array of absolute paths`)
  const paths = new Set<string>()
  for (const path of value as readonly unknown[]) {
    if (typeof path !== 'string' || path.includes('\0') || !isAbsolute(path) || resolve(path) !== path || dirname(path) === path) {
      throw new Error(`native-headless: ${field} requires normalized absolute paths below a filesystem root: ${JSON.stringify(path)}`)
    }
    paths.add(path)
  }
  return Object.freeze([...paths])
}

/**
 * Parse trusted profile values before model execution. Output files may still be absent.
 * @param fields - the app installation's one-shot delivery fields.
 * @param workspaceRoot - configured CLI workspace, which must be disjoint from the additional roots.
 * @returns validated settings, or undefined when no option is enabled.
 */
export function resolveHeadlessDelivery(fields: Readonly<Record<string, unknown>>, workspaceRoot: string): HeadlessDelivery | undefined {
  const allowWorkspaceFileMutations = fields.allowWorkspaceFileMutations
  if (allowWorkspaceFileMutations !== undefined && typeof allowWorkspaceFileMutations !== 'boolean') {
    throw new Error('native-headless: allowWorkspaceFileMutations must be a boolean')
  }
  const reportRunResult = fields.reportRunResult
  if (reportRunResult !== undefined && typeof reportRunResult !== 'boolean') {
    throw new Error('native-headless: reportRunResult must be a boolean')
  }
  const additionalWritableRoots = pathList(fields.additionalWritableRoots, 'additionalWritableRoots')
  const requiredOutputPaths = pathList(fields.requiredOutputPaths, 'requiredOutputPaths')
  const intermediateReview = resolveIntermediateReview(fields.intermediateReview)
  const deliveryChecks = resolveDeliveryChecks(fields.deliveryChecks)
  if (additionalWritableRoots.length > 0 && process.platform !== 'linux') {
    throw new Error(`native-headless: additionalWritableRoots is unsupported on ${process.platform}`)
  }
  if (additionalWritableRoots.length > 0) writableRoots({ mode: 'workspace-write', workspaceRoot, additionalWritableRoots })
  if (allowWorkspaceFileMutations !== true && reportRunResult !== true && additionalWritableRoots.length === 0
    && requiredOutputPaths.length === 0 && intermediateReview === undefined && deliveryChecks.length === 0) return undefined
  return { allowWorkspaceFileMutations: allowWorkspaceFileMutations === true, reportRunResult: reportRunResult === true,
    additionalWritableRoots, requiredOutputPaths, deliveryChecks,
    ...intermediateReview === undefined ? {} : { intermediateReview } }
}

/**
 * Limit automatic workspace approval to absolute filesystem paths outside Git metadata.
 * @param path - backend path before or after symlink resolution.
 * @returns whether the path is eligible for workspace file authorization.
 */
export function eligibleWorkspaceFilePath(path: string): boolean {
  return isAbsolute(path) && !path.split(sep).some(part => process.platform === 'win32'
    ? /^\.git(?:[ .]*)(?::.*)?$/i.test(part) : part.toLowerCase() === '.git')
}

type OutputFailure = 'missing' | 'not-regular-file' | 'non-canonical' | 'inaccessible'

function outputFailure(path: string): OutputFailure | undefined {
  try {
    const entry = lstatSync(path)
    if (entry.isSymbolicLink() || realpathSync.native(path) !== path) return 'non-canonical'
    return entry.isFile() ? undefined : 'not-regular-file'
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'inaccessible'
  }
}

/**
 * Check required regular files at the end of the one-shot invocation.
 * @param paths - absolute output paths declared by the Host.
 * @returns unsatisfied paths and their failure reasons in declaration order.
 */
export function undeliveredOutputs(paths: readonly string[]): readonly { path: string; reason: OutputFailure }[] {
  return paths.flatMap((path) => {
    const reason = outputFailure(path)
    return reason === undefined ? [] : [{ path, reason }]
  })
}
