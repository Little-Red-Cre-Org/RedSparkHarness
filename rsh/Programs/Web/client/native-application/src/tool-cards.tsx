/** Tool presentation derived solely from accepted, durable Session facts. */
import { NativePresentRow } from '@redspark/rsh-client-ui-deliverables/native'
import { NativeSkillRow } from '@redspark/rsh-client-ui-skill/native'
import { NativeAskQuestionRow, NativeToolCard, type NativeToolCardProps, type ToolCallBlock, type RunningToolCall } from '@redspark/rsh-client-ui-tool/native'
import type { SessionEvent } from '@redspark/rsh-session/types'
import type {} from '@redspark/rsh-native-tools/types'

interface ToolCardRecord { readonly seq: number; readonly block: ToolCallBlock }

/**
 * Pair root Tool calls with persisted result content, errors and presentation metadata.
 * @param events - accepted live or restored Session events, in durable order.
 * @returns one record per root call; result-only history retains its available facts.
 */
export function toolCardRecords(events: readonly SessionEvent[]): readonly ToolCardRecord[] {
  const calls = new Map<string, { seq: number; call: RunningToolCall }>()
  const cards = new Map<string, ToolCardRecord>()
  const children = new Map<string, ToolCallBlock[]>()
  const subCalls = new Map<string, RunningToolCall>()
  for (const event of events) {
    if (event.type === 'tool/call') {
      const call: RunningToolCall = { callId: event.data.callId, name: event.data.name, argsRaw: event.data.arguments,
        turn: event.data.turn, step: event.data.step, time: event.time, subCalls: [] }
      calls.set(call.callId, { seq: event.seq, call })
      cards.set(call.callId, { seq: event.seq, block: call })
    } else if (event.type === 'tool/result') {
      const id = event.data.message.source.callId
      const previous = calls.get(id)
      const result = event.data.message.content[0]
      cards.set(id, { seq: previous?.seq ?? event.seq, block: {
        kind: 'tool-result', seq: event.seq, time: event.time, callId: id,
        call: previous === undefined ? null : { name: previous.call.name, argsRaw: previous.call.argsRaw },
        callTime: previous?.call.time ?? null, content: result.content, isError: result.isError === true,
        ...event.data.error === undefined ? {} : { error: event.data.error },
        ...event.data.meta === undefined ? {} : { meta: event.data.meta }, subCalls: [],
      } })
    } else if (event.type === 'tool/ptc-dispatch-start') {
      const parentCallId = String(event.data.parentCallId)
      const parent = calls.get(parentCallId)?.call ?? subCalls.get(parentCallId)
      const call: RunningToolCall = {
        callId: String(event.data.subCallId), parentCallId, name: event.data.name,
        argsRaw: JSON.stringify(event.data.arguments), turn: parent?.turn ?? 0,
        step: parent?.step ?? 0, time: event.time, subCalls: [],
      }
      subCalls.set(call.callId, call)
      const siblings = children.get(parentCallId) ?? []
      children.set(parentCallId, [...siblings, call])
    } else if (event.type === 'tool/ptc-dispatch') {
      const parentCallId = String(event.data.parentCallId)
      const callId = String(event.data.subCallId)
      const previous = subCalls.get(callId)
      const settled: ToolCallBlock = {
        kind: 'tool-result', seq: event.seq, time: event.time, callId, parentCallId,
        call: { name: event.data.name, argsRaw: JSON.stringify(event.data.arguments) },
        callTime: previous?.time ?? null, content: event.data.content, isError: event.data.isError,
        subCalls: [],
      }
      subCalls.delete(callId)
      const siblings = children.get(parentCallId) ?? []
      const index = siblings.findIndex(child => child.callId === callId)
      children.set(parentCallId, index === -1
        ? [...siblings, settled]
        : siblings.map((child, childIndex) => childIndex === index ? settled : child))
    }
  }
  const project = (block: ToolCallBlock): ToolCallBlock => {
    const nested = children.get(block.callId) ?? block.subCalls
    return nested.length === 0 ? block : { ...block, subCalls: nested.map(project) }
  }
  return [...cards.values()].map(record => ({ ...record, block: project(record.block) }))
}

/**
 * Render a paired root call without offering unavailable Host file or trajectory actions.
 * `skill`, `present`, and `ask_user_question` calls use their dedicated rows; a skill's children use this same wrapper.
 * @param props - accepted call material and the selected locale and working directory.
 * @returns the skill row or the shared result card, with recorded failure and metadata.
 */
export function ToolCard({ block, locale, cwd, renderImages }: Pick<NativeToolCardProps, 'block' | 'locale' | 'cwd' | 'renderImages'>) {
  const toolName = 'kind' in block ? block.call?.name ?? block.callId : block.name
  if (toolName === 'skill') {
    return <>
      <NativeSkillRow block={block} locale={locale} />
      {block.subCalls.map(child => <ToolCard key={child.callId} block={child} locale={locale} cwd={cwd} renderImages={renderImages} />)}
    </>
  }
  if (toolName === 'present') return <NativePresentRow block={block} locale={locale} />
  if (toolName === 'ask_user_question') return <NativeAskQuestionRow block={block} locale={locale} />
  return <NativeToolCard block={block} toolName={toolName} locale={locale} cwd={cwd} renderImages={renderImages} />
}
