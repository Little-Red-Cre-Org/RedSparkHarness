/** Recommend focused local checks from a change-scope report. */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderChangeScope } from './change-scope.ts'

interface ScopePaths {
  readonly committed: readonly string[]
  readonly staged: readonly string[]
  readonly unstaged: readonly string[]
  readonly untracked: readonly string[]
}

/**
 * Map changed repository paths to the smallest useful local checks.
 * @param paths - Committed and worktree paths reported by change-scope.
 * @returns Deterministic pnpm commands; quick checks do not replace required CI.
 */
export function recommendChecks(paths: ScopePaths): string[] {
  const changed = [...new Set([
    ...paths.committed,
    ...paths.staged,
    ...paths.unstaged,
    ...paths.untracked,
  ])].sort()
  if (changed.length === 0) return ['pnpm run doctor']

  const checks = new Set<string>(['pnpm run doctor'])
  const has = (pattern: RegExp): boolean => changed.some(path => pattern.test(path))
  if (has(/\.md$/u) || has(/^\.agents\/notes\//u)) checks.add('pnpm run test:docs')
  if (has(/^rsh\/.*\.[cm]?[jt]sx?$/u)) {
    checks.add('pnpm run typecheck')
    checks.add('pnpm run lint')
  }
  if (has(/^package\.json$/u) || has(/^pnpm-lock\.yaml$/u) || has(/^rsh\/Scripts\//u)) checks.add('pnpm run constraints')
  if (has(/^rsh\/Programs\/Desktop\//u)) checks.add('pnpm exec vitest run rsh/Programs/Desktop/tests')
  if (has(/^rsh\/Tests\/benchmarks\//u)) checks.add('pnpm run test:bench')
  if (has(/^\.github\/workflows\//u)) checks.add('pnpm run check:ci:static')
  return [...checks].sort()
}

/**
 * Render change-scope arguments and append recommended local commands.
 * @param args - Arguments forwarded to change-scope, including --base.
 * @param cwd - Repository directory used for Git inspection.
 * @returns Human-readable recommendations with a trailing newline.
 */
export function renderRecommendedChecks(args: string[], cwd: string): string {
  const report = JSON.parse(renderChangeScope(args, cwd)) as { paths: ScopePaths }
  const checks = recommendChecks(report.paths)
  return [
    'Recommended local checks (quick feedback; required CI still applies):',
    ...checks.map(command => `- ${command}`),
    '',
  ].join('\n')
}

const entryPath = process.argv[1]
if (entryPath !== undefined && resolve(entryPath) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    process.stdout.write(renderRecommendedChecks(args[0] === '--' ? args.slice(1) : args, process.cwd()))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`check:scope: ${message}\n`)
    process.exitCode = 1
  }
}
