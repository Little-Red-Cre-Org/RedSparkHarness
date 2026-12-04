/**
 * Test helper: drive `ctx.llm.stream()` through a `BlockAssembler` and return
 * the assembled message + usage + finish reason. This exercises the streaming model interface used by the Agent.
 */

import { BlockAssembler, normalizeLlmFailure } from '@redspark/rsh-llm/native'
import type { FinishReason, GenerateOptions, Message, StreamChunk, TokenUsage } from '@redspark/rsh-llm/native'

export interface AssembledResult {
  message: Message
  usage?: TokenUsage
  finish: FinishReason
}

export async function assemble(ctx: { llm: { stream(options: GenerateOptions): AsyncIterable<StreamChunk> } }, options: Omit<GenerateOptions, 'provider'> & { provider?: string }): Promise<AssembledResult> {
  const assembler = new BlockAssembler()
  const request = { provider: 'deepseek', ...options }
  try {
    for await (const chunk of ctx.llm.stream(request)) assembler.push(chunk)
  } catch (error: unknown) {
    const failure = normalizeLlmFailure(error)
    assembler.push({ type: 'finish', reason: request.signal?.aborted || failure.code === 'ABORTED'
      ? { kind: 'aborted', failure }
      : { kind: 'error', failure } })
  }
  return {
    message: assembler.message({
      kind: 'model',
      provider: request.provider,
      model: request.model,
      ...assembler.replayState === undefined ? {} : { replayState: assembler.replayState },
    }),
    ...assembler.usage !== undefined ? { usage: assembler.usage } : {},
    finish: assembler.finish,
  }
}
