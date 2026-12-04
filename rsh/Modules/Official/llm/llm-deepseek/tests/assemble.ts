/** Assemble a Native model stream into its accepted blocks, usage and terminal reason. */

import { BlockAssembler } from '@redspark/rsh-llm/native'
import type { FinishReason, GenerateOptions, Message, TokenUsage } from '@redspark/rsh-llm/native'
import { NativeModelExecution, type NativeModel } from '@redspark/rsh-native-model-execution'

export interface AssembledResult {
  message: Message
  usage?: TokenUsage
  finish: FinishReason
}

export async function assemble(model: Pick<NativeModel, 'stream'>, options: Omit<GenerateOptions, 'provider'> & { provider?: string }): Promise<AssembledResult> {
  const assembler = new BlockAssembler()
  const request = { provider: 'deepseek-official', ...options }
  for await (const chunk of model.stream(request)) assembler.push(chunk)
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

/** Assemble a stream using the same model-control preparation as a Native Program.
 * @param model - selected Provider.
 * @param options - messages, exact route and explicit request controls.
 * @returns the assembled response and terminal facts.
 */
export async function assemblePrepared(model: NativeModel, options: Parameters<typeof assemble>[1]): Promise<AssembledResult> {
  const execution = new NativeModelExecution(model)
  const step = await execution.prepareStep({ provider: 'deepseek-official', ...options }, options.signal)
  return assemble(model, { ...options, ...step.config })
}
