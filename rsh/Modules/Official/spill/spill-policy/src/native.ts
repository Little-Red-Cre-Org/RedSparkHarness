/** Spill oversized plain-text tool results and durable program-dispatch copies. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeToolExecution, NativeToolResult } from '@redspark/rsh-native-tools'
import type { ContentBlock } from '@redspark/rsh-llm/types'
import type { ToolCallId } from '@redspark/rsh-llm/brand'
import type { SessionId } from '@redspark/rsh-session/types'
import type { Omitted } from '@redspark/rsh-output-retention'
import { TextRetainer } from '@redspark/rsh-output-retention'
import type { SaveTextSpill, SpillRef } from '@redspark/rsh-spill/native'
import type { AttachmentOperations, FileAttachmentRef } from '@redspark/rsh-attachment/native'
export type {} from '@redspark/rsh-attachment/native'
import { attachForegroundSpill, foregroundRenderRecord } from '@redspark/rsh-shell/native'
import { formatSpillNotice } from './notice.ts'

/** Provider configuration. */
export interface NativeSpillPolicyConfig {
  /**
   * The model-facing context cap for a plain-text tool result, in UTF-8 bytes.
   * Omitted disables the policy entirely.
   */
  readonly maxInlineBytes?: number
  /**
   * Lower per-tool caps. Each value is a UTF-8 byte count no greater than `maxInlineBytes`.
   * A named tool uses its cap only after its full text is saved as an admitted file.
   * Without that file, and for every other tool, the cap stays `maxInlineBytes`.
   */
  readonly toolInlineBytes?: Readonly<Record<string, number>>
}

interface ResolvedSpillPolicy {
  readonly cap: number
  readonly tools: ReadonlyMap<string, number>
}

function resolveSpillPolicy(input: unknown): ResolvedSpillPolicy | undefined {
  if (input === undefined) return undefined
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('spill-policy: configuration must be an object')
  }
  const fields = input as Record<string, unknown>
  for (const key of Object.keys(fields)) {
    if (key !== 'maxInlineBytes' && key !== 'toolInlineBytes') {
      throw new Error(`spill-policy: unknown configuration field ${key}`)
    }
  }
  const maxInlineBytes = fields.maxInlineBytes
  if (maxInlineBytes === undefined) {
    if (fields.toolInlineBytes !== undefined) throw new Error('spill-policy: toolInlineBytes requires maxInlineBytes')
    return undefined
  }
  if (typeof maxInlineBytes !== 'number' || !Number.isInteger(maxInlineBytes) || maxInlineBytes < 0) {
    const detail = typeof maxInlineBytes === 'number' || typeof maxInlineBytes === 'string' || typeof maxInlineBytes === 'boolean'
      ? JSON.stringify(maxInlineBytes)
      : typeof maxInlineBytes
    throw new Error(`spill-policy: maxInlineBytes must be a non-negative integer (got ${detail})`)
  }
  const overrides = fields.toolInlineBytes
  const tools = new Map<string, number>()
  if (overrides !== undefined) {
    if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
      throw new Error('spill-policy: toolInlineBytes must be an object')
    }
    for (const [name, cap] of Object.entries(overrides as Record<string, unknown>)) {
      if (name.length === 0) throw new Error('spill-policy: toolInlineBytes names must be non-empty')
      if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 0 || cap > maxInlineBytes) {
        throw new Error(`spill-policy: toolInlineBytes.${name} must be an integer from 0 through maxInlineBytes`)
      }
      tools.set(name, cap)
    }
  }
  return { cap: maxInlineBytes, tools }
}


/** All-text content flattened to one UTF-8 string, or undefined if any block is non-text. */
function flattenPlainText(content: readonly ContentBlock[]): string | undefined {
  let text = ''
  for (const block of content) {
    if (block.type !== 'text') return undefined
    text += block.text
  }
  return text
}

/** Build the bounded head/tail preview for `text`, splitting `budget` bytes across both ends. */
function preview(text: string, budget: number): { text: string; omitted: Omitted } {
  const retainer = new TextRetainer({
    kind: 'headTail', headBytes: Math.ceil(budget / 2), tailBytes: Math.floor(budget / 2),
  })
  retainer.push(text)
  const kept = retainer.finish()
  return { text: kept.text, omitted: kept.omittedBytes }
}

/** Keep `hold` inside `cap` when a head/tail split would drop it. */
function clipToBytes(text: string, cap: number): string {
  let result = text
  while (Buffer.byteLength(result, 'utf8') > cap) result = result.slice(0, -1)
  return result
}

/**
 * Preview `text` inside `cap` without dropping `hold`.
 * @param text - pristine rendered text.
 * @param cap - maximum UTF-8 bytes.
 * @param hold - collector-loss notice that must remain visible.
 * @returns the bounded preview.
 */
function previewRetaining(text: string, cap: number, hold: string): string {
  if (hold.length === 0) return preview(text, cap).text
  const generic = preview(text, cap).text
  if (generic.includes(hold) && Buffer.byteLength(generic, 'utf8') <= cap) return generic
  const trailerBytes = Buffer.byteLength(hold, 'utf8') + 1
  if (trailerBytes > cap) return clipToBytes(hold, cap)
  const body = preview(text, cap - trailerBytes).text
  if (body.includes(hold)) return body
  const combined = body.length > 0 ? `${body}\n${hold}` : hold
  return Buffer.byteLength(combined, 'utf8') <= cap ? combined : clipToBytes(hold, cap)
}


/**
 * Save one named-tool result for later read admission.
 * A missing store or a failed save returns undefined so the caller keeps `maxInlineBytes`.
 * @param attachments - session attachment store, when the profile installs one.
 * @param text - complete formatted tool text.
 * @param toolName - canonical tool name used as the file name.
 * @returns the durable file reference, or undefined when it cannot be saved.
 */
async function saveNamedToolFile(
  attachments: AttachmentOperations | undefined,
  text: string,
  toolName: string,
): Promise<FileAttachmentRef | undefined> {
  if (attachments === undefined) return undefined
  try {
    return await attachments.saveFile({ data: Buffer.from(text, 'utf8'), name: `${toolName}.txt` })
  } catch {
    // saveFile failed. The model-facing result keeps maxInlineBytes instead of a shorter spill preview.
    return undefined
  }
}

/** Native spill policy Provider. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-spill-policy',
  targets: ['host'],
  requires: ['tools'],
  optional: ['spillStore', 'attachments'],
  provides: [],
  resolve(input) {
    const resolved = resolveSpillPolicy(input)
    // An omitted cap registers no policy at all, which is the documented no-op.
    if (resolved === undefined) return () => {}
    const policy = resolved
    return (context) => {
      const tools = context.require('tools')

      /**
       * Spill `text` and build the bounded replacement, or undefined when the
       * original must be kept. Shared verbatim by both arms so the model-facing
       * and log projections stay byte-identical.
       */
      async function spillReplacement(
        text: string,
        totalBytes: number,
        sessionId: SessionId,
        toolName: string,
        callId: ToolCallId,
        label: 'result' | 'dispatch',
        signal: AbortSignal,
        cap: number,
      ): Promise<string | undefined> {
        const spillStore = context.optional('spillStore')
        if (spillStore === undefined) return undefined
        const save: SaveTextSpill = {
          owner: { sessionId },
          source: { kind: 'tool', toolName, callId, label },
          suggestedName: `${toolName}.txt`,
          content: text,
        }
        let ref: SpillRef
        try {
          ref = await spillStore.saveText(save, signal)
        } catch {
          // A storage failure must never fail the call or hide the content.
          return undefined
        }
        // Reserve the notice inside the cap, priced at the worst-case omission
        // count so the reserved size upper-bounds the real one.
        const reserve = Buffer.byteLength(formatSpillNotice({ kind: 'exact', count: totalBytes }, ref), 'utf8') + 2
        const { text: previewText, omitted } = preview(text, Math.max(0, cap - reserve))
        const notice = formatSpillNotice(omitted, ref)
        const replaced = previewText.length > 0 ? `${previewText}\n\n${notice}` : notice
        // Invariant: never emit a replacement larger than the cap.
        if (Buffer.byteLength(replaced, 'utf8') > cap) return undefined
        return replaced
      }

      context.own(tools.postResult(async (call: NativeToolExecution, _original: Readonly<NativeToolResult>, next) => {
        // Delegate first so a downstream policy settles the result; whatever it
        // accepts is what this arm bounds.
        const selected = await next()
        if (call.parent !== undefined || call.name === 'read') return selected
        const text = flattenPlainText(selected.content)
        if (text === undefined) return selected
        const totalBytes = Buffer.byteLength(text, 'utf8')
        const namedCap = policy.tools.get(call.name)
        const attachments = context.optional('attachments')
        const record = foregroundRenderRecord(_original.value)
        const pristine = record !== undefined && text === record.text
        if (namedCap !== undefined && totalBytes > namedCap && attachments !== undefined
          && (call.name === 'bash' || call.name === 'pwsh') && pristine) {
          const streamed = await attachForegroundSpill(_original.value, selected, namedCap,
            input => attachments.saveFileStream(input), call.signal, `${call.name}.txt`)
          if (streamed !== selected) return streamed
        }
        if (namedCap !== undefined && totalBytes > namedCap) {
          const attachment = await saveNamedToolFile(context.optional('attachments'), text, call.name)
          if (attachment !== undefined) {
            const hold = pristine && record !== undefined ? record.lossNotice : ''
            const previewText = hold.length > 0 ? previewRetaining(text, namedCap, hold) : preview(text, namedCap).text
            const content: ContentBlock[] = [
              ...previewText.length === 0 ? [] : [{ type: 'text' as const, text: previewText }],
              { type: 'file', attachment },
            ]
            return { ...selected, content }
          }
        }
        if (totalBytes <= policy.cap) return selected
        const replaced = await spillReplacement(
          text, totalBytes, call.session.header.id, call.name, call.callId, 'result', call.signal, policy.cap)
        if (replaced === undefined) return selected
        const content: ContentBlock[] = [{ type: 'text', text: replaced }]
        return { ...selected, content }
      }))

      // The log arm bounds the durable copy of a nested program dispatch; the
      // program's own value already crossed the worker boundary whole.
      context.own(tools.postPtcDispatchLog(async (call, _original, next, signal) => {
        const log = await next()
        const text = flattenPlainText(log.content)
        if (text === undefined) return log
        const totalBytes = Buffer.byteLength(text, 'utf8')
        // A named cap needs the admitted file on the model-facing result. This copy has none.
        if (totalBytes <= policy.cap) return log
        const replaced = await spillReplacement(
          text, totalBytes, call.session.header.id, call.name, call.callId, 'dispatch', signal, policy.cap)
        if (replaced === undefined) return log
        return { ...log, content: [{ type: 'text', text: replaced }] }
      }))
    }
  },
}
