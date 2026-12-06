/**
 * Model-facing result rendering for the bash tool.
 *
 * @module @redspark/rsh-tool-bash/render
 */

import {
  collectorLossNotice, rememberForegroundRender, streamTruncationNotice,
  type CollectedOutput, type ShellProcessRead, type ShellRunResult, type ShellSandboxInfo,
} from '@redspark/rsh-shell/native'
import type { SandboxMode } from '@redspark/rsh-sandbox/native'
import { escalationHintMarker, sandboxDenialMarker } from '@redspark/rsh-sandbox/native'

/** Append the truncation notice (with the full-output spill path) to a stream's text. */
function streamText(output: CollectedOutput): string {
  if (!output.truncated) return output.text
  return `${output.text}\n${streamTruncationNotice(output.spillPath)}`
}

/**
 * Format the exit, signal, timeout, and sandbox markers for one finished run.
 * @param result - completed command status. Output text is ignored.
 * @param escalationModes - escalation targets advertised by this composition.
 * @returns the marker lines without a leading newline, or an empty string.
 */
export function renderExitSuffix(
  result: Pick<ShellRunResult, 'exitCode' | 'signal' | 'timedOut' | 'timeoutMs' | 'sandbox'>,
  escalationModes: readonly SandboxMode[] = [],
): string {
  const markers: string[] = []
  if (result.sandbox?.denied) {
    markers.push(sandboxDenialMarker(result.sandbox.mode))
    if (escalationModes.length > 0) markers.push(escalationHintMarker('command'))
  }
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`)
  if (result.signal !== null) markers.push(`[killed by signal: ${result.signal}]`)
  else if (result.exitCode !== 0) markers.push(`[exit code: ${result.exitCode}]`)
  return markers.join('\n')
}

/**
 * Shape one finished run into the text the model sees: stdout, then a marked
 * stderr section, then exit-status markers. Non-zero exits are reported, not
 * errored — the model decides how to react; only infrastructure failures
 * (spawn errors, aborts) surface as isError results.
 * @param result - the completed foreground run from the executor.
 * @param escalationModes - the escalation targets this composition advertises;
 *   non-empty adds the same-turn escalation hint after a denial marker
 *   (default `[]`: no hint).
 * @returns the model-facing text: output body (or `(no output)`), then any timeout/signal/exit markers, each on its own line.
 */

export function renderResult(
  result: ShellRunResult,
  escalationModes: readonly SandboxMode[] = [],
): string {
  const out = streamText(result.stdout)
  const err = streamText(result.stderr)

  let body = out
  if (err.length > 0) {
    // Single newline between sections (stdout usually ends with one already).
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'

  const suffix = renderExitSuffix(result, escalationModes)
  if (suffix.length === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return body + suffix
}

/**
 * Shape one background-process read into the `job_output` delta the model
 * sees: the incremental delta, plus the lossy-read notice (with full-stream
 * spill paths) when in-memory truncation dropped unread bytes. Empty-delta
 * rendering (`(no new output)`) is the generic job controller's job.
 * @param read - one incremental read from the process handle.
 * @param sandbox - settled sandbox facts, when this was a confined process.
 * @param escalationModes - escalation targets advertised by this composition.
 * @returns the delta text with any loss or sandbox notice appended.
 */
export function renderProcessRead(
  read: ShellProcessRead,
  sandbox?: ShellSandboxInfo,
  escalationModes: readonly SandboxMode[] = [],
): string {
  const notices: string[] = []
  if (read.lossy) {
    const paths = [read.stdoutSpillPath, read.stderrSpillPath].filter((path): path is string => path !== undefined)
    notices.push(`[some output was dropped from memory; full output: ${paths.length > 0 ? paths.join(', ') : '(unavailable)'}]`)
  }
  if (sandbox?.runnerFailed) {
    notices.push(`[sandbox: the sandbox runner itself failed under ${sandbox.mode} mode — the command did not run; this is a sandbox problem, not a command failure]`)
  } else if (sandbox?.denied) {
    notices.push(sandboxDenialMarker(sandbox.mode))
    if (escalationModes.length > 0) {
      notices.push(escalationHintMarker('command'))
    }
  }
  if (notices.length === 0) return read.delta
  return `${read.delta}${read.delta.length > 0 && !read.delta.endsWith('\n') ? '\n' : ''}${notices.join('\n')}`
}

/**
 * The exit-status parse is the shared marker-contract half of the shell-tool
 * rendering story, owned by `@redspark/rsh-shell` so `dsh-tool-pwsh` reuses
 * it (its renderer emits the same markers). Re-exported here to keep
 * `render.ts` a single import root for bash-tool consumers.
 */
/**
 * Render one foreground result and record it on that canonical object.
 * @param canonical - detached canonical result retained as the tool value.
 * @param escalationModes - escalation targets advertised by this composition.
 * @returns the model-facing text.
 */
export function presentForegroundResult(
  canonical: object & ShellRunResult,
  escalationModes: readonly SandboxMode[] = [],
): string {
  const text = renderResult(canonical, escalationModes)
  rememberForegroundRender(canonical, {
    text,
    suffix: renderExitSuffix(canonical, escalationModes),
    lossNotice: collectorLossNotice(canonical),
  })
  return text
}

export { parseExitStatus, type ParsedExitStatus } from '@redspark/rsh-shell/native'
