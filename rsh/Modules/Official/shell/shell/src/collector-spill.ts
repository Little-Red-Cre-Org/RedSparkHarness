/**
 * Stream a foreground command's collector-owned spill into an attachment.
 *
 * The synchronous renderer keeps the retained tail. Finalization reads spill
 * paths only from the tool's validated canonical result, and only when the
 * path is a collector file. It does not use policy-selected values or call identity.
 * @module @redspark/rsh-shell/collector-spill
 */

import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import type { CollectedOutput, ShellRunResult } from './types.ts'

/** Bytes retained for each end of the model-facing preview. */
const PREVIEW_EDGE = 4096

/** Pristine Bash or PowerShell render for one detached canonical result. */
export interface ForegroundRenderRecord {
  /** Exact model-facing text from that render. */
  readonly text: string
  /** Suffix emitted by that renderer, including sandbox guidance. */
  readonly suffix: string
  /** Truncation notices for streams with no collector spill. Empty when none apply. */
  readonly lossNotice: string
}

const renders = new WeakMap<object, ForegroundRenderRecord>()

/**
 * Record the render against the detached canonical object the registry retains.
 * @param canonical - object passed to the Bash or PowerShell renderer.
 * @param record - pristine text, renderer suffix, and any collector-loss notice.
 */
export function rememberForegroundRender(canonical: object, record: ForegroundRenderRecord): void {
  renders.set(canonical, record)
}

/**
 * Read the render recorded for this exact canonical object.
 * @param canonical - candidate tool value.
 * @returns the recorded render, or undefined when this object was not rendered by Bash or PowerShell.
 */
export function foregroundRenderRecord(canonical: unknown): ForegroundRenderRecord | undefined {
  if (typeof canonical !== 'object' || canonical === null) return undefined
  return renders.get(canonical)
}

/**
 * Format the truncation line the shell renderers append to one stream.
 * @param spillPath - collector spill path, when this stream has one.
 * @returns the model-facing truncation line.
 */
export function streamTruncationNotice(spillPath?: string): string {
  return `[output truncated; full output: ${spillPath ?? '(unavailable)'}]`
}

/**
 * Collect truncation lines for streams that have no readable spill.
 * @param result - foreground stdout and stderr.
 * @returns those lines in stream order, or an empty string when every truncated stream has a spill.
 */
export function collectorLossNotice(result: { readonly stdout: CollectedOutput; readonly stderr: CollectedOutput }): string {
  const lines: string[] = []
  for (const stream of [result.stdout, result.stderr]) {
    if (!stream.truncated || (stream.spillPath !== undefined && stream.spillPath.length > 0)) continue
    lines.push(streamTruncationNotice(stream.spillPath))
  }
  return lines.join('\n')
}

/** One validated foreground command result. */
interface ForegroundResult extends ShellRunResult {
  readonly kind: 'foreground'
}

/**
 * Read the canonical foreground result when it still carries collector fields.
 * @param value - validated tool output, not a policy-selected replacement.
 * @returns the foreground result, or undefined when the value is not one.
 */
export function foregroundResult(value: unknown): ForegroundResult | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Partial<ForegroundResult>
  if (record.kind !== 'foreground') return undefined
  if (!isStream(record.stdout) || !isStream(record.stderr)) return undefined
  if (typeof record.exitCode !== 'number' && record.exitCode !== null) return undefined
  if (typeof record.timeoutMs !== 'number') return undefined
  return record as ForegroundResult
}

/**
 * Report whether a stream object has the collector's retained-text fields.
 * @param value - candidate stdout or stderr.
 * @returns true when the required fields are present.
 */
function isStream(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const stream = value as { text?: unknown; truncated?: unknown }
  return typeof stream.text === 'string' && typeof stream.truncated === 'boolean'
}

/**
 * Report whether this canonical result has a collector spill for finalization to stream.
 * @param value - validated foreground output.
 * @returns true when stdout or stderr names a collector spill file.
 */
export function hasCollectorSpill(value: unknown): boolean {
  const result = foregroundResult(value)
  if (result === undefined) return false
  return spillPath(result.stdout) !== undefined || spillPath(result.stderr) !== undefined
}

/**
 * Use the spill path recorded on this tool's canonical stream.
 * @param stream - stdout or stderr from the owning tool result.
 * @returns the path when this stream was truncated to a collector file.
 */
function spillPath(stream: { readonly truncated: boolean; readonly spillPath?: string }): string | undefined {
  if (!stream.truncated || stream.spillPath === undefined || stream.spillPath.length === 0) return undefined
  return stream.spillPath
}

/**
 * Read at most `bytes` from the start of a collector file.
 * @param path - owned collector spill.
 * @param bytes - maximum bytes to read.
 * @param signal - caller cancellation.
 * @returns the leading bytes.
 */
async function readHead(path: string, bytes: number, signal: AbortSignal): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    signal.throwIfAborted()
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * Decode a byte edge without publishing a split character.
 * @param buffer - exact bytes to decode.
 * @param edge - which side of a multibyte character to keep.
 * @returns the decoded text.
 */
function decodeEdge(buffer: Buffer, edge: 'start' | 'end'): string {
  const decoder = new StringDecoder('utf8')
  const text = decoder.write(buffer)
  return edge === 'end' ? text + decoder.end() : text
}

/**
 * Keep one preview piece within a byte budget.
 * @param text - candidate text.
 * @param bytes - maximum UTF-8 bytes.
 * @param edge - edge to preserve.
 * @returns the clipped text.
 */
function clip(text: string, bytes: number, edge: 'start' | 'end'): string {
  const buffer = Buffer.from(text)
  if (buffer.length <= bytes) return text
  const slice = edge === 'start' ? buffer.subarray(0, bytes) : buffer.subarray(buffer.length - bytes)
  return decodeEdge(slice, edge)
}

/** Every truncated stream must name a collector file. A tail mixed with a missing spill is not complete. */
function spillsAreComplete(result: ForegroundResult): boolean {
  let truncated = false
  for (const stream of [result.stdout, result.stderr]) {
    if (!stream.truncated) continue
    truncated = true
    if (spillPath(stream) === undefined) return false
  }
  return truncated
}

/**
 * Build a preview no larger than `cap` bytes from the spill head and retained tail.
 * @param result - canonical foreground result.
 * @param exitSuffix - exit markers without a leading newline.
 * @param signal - caller cancellation.
 * @param cap - maximum UTF-8 bytes, including the exit markers.
 * @returns the bounded preview.
 */
async function boundedPreview(result: ForegroundResult, exitSuffix: string, signal: AbortSignal, cap: number): Promise<string> {
  const stdoutPath = spillPath(result.stdout)
  const stdoutHead = stdoutPath === undefined
    ? result.stdout.text
    : decodeEdge(await readHead(stdoutPath, Math.min(PREVIEW_EDGE, cap), signal), 'start')
  const ending = result.stderr.text.length > 0 ? result.stderr.text : result.stdout.text
  const suffix = exitSuffix.length === 0 ? '' : `\n${exitSuffix}`
  const markerBytes = Buffer.byteLength(suffix, 'utf8') + Buffer.byteLength('\n…\n', 'utf8')
  const room = Math.max(0, cap - markerBytes)
  return `${clip(stdoutHead, Math.ceil(room / 2), 'start')}\n…\n${clip(ending, Math.floor(room / 2), 'end')}${suffix}`
}

/**
 * Yield one collector file in bounded chunks.
 * @param path - owned collector spill.
 * @param signal - caller cancellation.
 * @returns file chunks.
 */
async function* fileChunks(path: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const stream = createReadStream(path, { highWaterMark: 64 * 1024, signal })
  for await (const chunk of stream) yield chunk as Uint8Array
}

/**
 * Yield the formatted command output without retaining the whole stream.
 * @param result - canonical foreground result.
 * @param exitSuffix - exit markers without a leading newline.
 * @param signal - caller cancellation.
 * @returns chunks of the full formatted result.
 */
async function* formattedChunks(result: ForegroundResult, exitSuffix: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const encode = (text: string): Uint8Array => Buffer.from(text)
  const stdoutPath = spillPath(result.stdout)
  const stderrPath = spillPath(result.stderr)
  if (stdoutPath === undefined) yield encode(result.stdout.text)
  else yield* fileChunks(stdoutPath, signal)
  if (result.stderr.text.length > 0 || stderrPath !== undefined) {
    if (result.stdout.text.length > 0 && !result.stdout.text.endsWith('\n')) yield encode('\n')
    yield encode('[stderr]\n')
    if (stderrPath === undefined) yield encode(result.stderr.text)
    else yield* fileChunks(stderrPath, signal)
  }
  if (exitSuffix.length === 0) return
  const ending = result.stderr.text.length > 0 || stderrPath !== undefined ? result.stderr.text : result.stdout.text
  if (ending.length > 0 && !ending.endsWith('\n')) yield encode('\n')
  yield encode(exitSuffix)
}

/** Model-facing content block used by foreground shell settlement. */
interface PresentedBlock {
  readonly type: string
  readonly text?: string
}

/** Result selected by the tool policy chain. */
interface PresentedResult {
  readonly isError: boolean
  readonly content: readonly PresentedBlock[]
}

/**
 * Replace the recorded render with a capped preview and a streamed attachment.
 * A missing record, a rewritten presentation, or a truncated stream without a spill keeps `selected`.
 * @param canonical - detached canonical object recorded by the Bash or PowerShell renderer.
 * @param selected - result selected by the policy chain.
 * @param cap - maximum UTF-8 bytes of the preview, including the recorded suffix.
 * @param save - attachment store stream writer.
 * @param signal - caller cancellation.
 * @param name - display name stored with the attachment.
 * @returns `selected` when the collector stream cannot replace the presentation.
 */
export async function attachForegroundSpill<Result extends PresentedResult>(
  canonical: unknown,
  selected: Result,
  cap: number,
  save: (input: { data: AsyncIterable<Uint8Array>; signal: AbortSignal; name: string }) => Promise<{ readonly attachmentId: string }>,
  signal: AbortSignal,
  name: string,
): Promise<Result> {
  const record = foregroundRenderRecord(canonical)
  if (record === undefined) return selected
  const text = selected.isError || selected.content.some(block => block.type !== 'text')
    ? undefined
    : selected.content.map(block => block.text ?? '').join('')
  if (text !== record.text) return selected
  const result = foregroundResult(canonical)
  if (result === undefined || !spillsAreComplete(result)) return selected
  const exitSuffix = record.suffix
  try {
    const preview = await boundedPreview(result, exitSuffix, signal, cap)
    if (Buffer.byteLength(preview, 'utf8') > cap) return selected
    const attachment = await save({ data: formattedChunks(result, exitSuffix, signal), signal, name })
    return { ...selected, content: [
      { type: 'text', text: preview },
      { type: 'file', attachment },
    ] }
  } catch {
    // The collector stream or attachment write failed. Keep the policy-selected presentation.
    return selected
  }
}
