import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage, ToolCallId, ReasoningEffortId  } from '@redspark/rsh-llm/native'
import type { Message, ToolSchema } from '@redspark/rsh-llm/native'
import type { PiAiProviderProfile } from '@redspark/rsh-llm-pi-ai'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assemblePrepared } from '../../llm-deepseek/tests/assemble.ts'
import { nativeDeepSeekFixture } from '../../llm-deepseek/tests/native-fixture.ts'
import { assemble, type AssembledResult } from './assemble.ts'
import { startNativePiAi } from './native-fixture.ts'

/**
 * Real-API e2e for the pi-ai-backed adapter: V4 Flash defaults and
 * off/high/max reasoning. Mirrors the native adapter's StreamChunk contract
 * and exercises a replayed tool follow-up. Key-gated.
 */

const FLASH = 'deepseek-flash'
const hosts: Awaited<ReturnType<typeof startNativePiAi>>[] = []

async function harness(config: Partial<PiAiProviderProfile> = {}) {
  const host = await startNativePiAi({
    environment: { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY },
    config: {
      providers: {
        deepseek: {
          apiKeyEnv: 'DEEPSEEK_API_KEY',
          ...process.env.DEEPSEEK_BASE_URL === undefined ? {} : { baseURL: process.env.DEEPSEEK_BASE_URL },
          ...config,
        },
      },
    },
  })
  hosts.push(host)
  return { llm: host.current.model }
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.close()))
})

function ask(text: string): Message[] {
  return [createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'plugin', plugin: 'test' },
  })]
}

function textOf(result: AssembledResult): string {
  return result.message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}

function blockKinds(result: AssembledResult): string[] {
  return result.message.content.map(block => block.type)
}

const weatherTool: ToolSchema = {
  name: 'get_weather',
  description: 'Get the current weather for a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'City name' } },
    required: ['city'],
  },
}

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('llm-pi-ai e2e (real API)', () => {
  it(`${FLASH} + provider-default reasoning: plain text generation`, async () => {
    const ctx = await harness()
    const result = await assemble(ctx,{
      model: FLASH,
      messages: ask('Reply with exactly the word: pong'),
      maxTokens: 50,
    })
    expect(result.finish.kind).toBe('stop')
    expect(textOf(result).toLowerCase()).toContain('pong')
  })

  it('flash + reasoning off: plain text without reasoning blocks', async () => {
    const ctx = await harness()
    const result = await assemble(ctx,{
      model: FLASH,
      reasoningEffort: ReasoningEffortId('off'),
      messages: ask('Reply with exactly the word: pong'),
      maxTokens: 50,
    })
    expect(result.finish.kind).toBe('stop')
    expect(result.message.content.some(block => block.type === 'reasoning')).toBe(false)
    expect(textOf(result).toLowerCase()).toContain('pong')
  })

  it(`${FLASH} + reasoning high: reasoning blocks present`, async () => {
    const ctx = await harness()
    const result = await assemble(ctx,{
      model: FLASH,
      reasoningEffort: ReasoningEffortId('high'),
      messages: ask('Which is larger, 9.11 or 9.8? Answer with just the number.'),
      maxTokens: 2000,
    })
    expect(result.finish.kind).toBe('stop')
    expect(result.message.content.some(block => block.type === 'reasoning')).toBe(true)
    expect(textOf(result)).toContain('9.8')
  })

  it('flash + reasoning max: tool-call round trip', async () => {
    const ctx = await harness()

    const first = await assemble(ctx,{
      model: FLASH,
      reasoningEffort: ReasoningEffortId('max'),
      messages: ask('What is the weather in Paris right now? Use the get_weather tool.'),
      tools: [weatherTool],
      maxTokens: 2000,
    })
    expect(
      first.finish.kind,
      `pi-ai Flash tool-call turn finished as ${JSON.stringify(first.finish)}`,
    ).toBe('tool-calls')
    const call = first.message.content.find(block => block.type === 'tool-call')
    expect(call).toBeDefined()
    expect(call!.name).toBe('get_weather')
    expect(JSON.parse(call!.arguments)).toMatchObject({ city: expect.stringMatching(/paris/i) as string })

    const second = await assemble(ctx,{
      model: FLASH,
      reasoningEffort: ReasoningEffortId('max'),
      messages: [
        ...ask('What is the weather in Paris right now? Use the get_weather tool.'),
        first.message,
        createUserMessage({
          content: [{
            type: 'tool-result',
            toolCallId: ToolCallId(call!.id),
            content: [{ type: 'text', text: 'Sunny, 22°C' }],
          }],
          source: { kind: 'plugin', plugin: 'test' },
        }),
      ],
      tools: [weatherTool],
      maxTokens: 2000,
    })
    expect(
      second.finish.kind,
      `pi-ai Flash tool-result turn finished as ${JSON.stringify(second.finish)}`,
    ).toBe('stop')
    expect(textOf(second).toLowerCase()).toMatch(/sunny|22/)
  })

  it('produces the same block structure as llm-deepseek for the same prompt', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rsh-provider-parity-'))
    try {
      const official = await nativeDeepSeekFixture({
        home, config: { thinking: 'disabled' },
        environment: { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL },
      })
      try {
        const piCtx = await harness()
        const messages = ask('Reply with exactly the word: pong')
        const [fromDeepSeek, fromPiAi] = await Promise.all([
          assemblePrepared(official.current.model, { model: FLASH, messages, maxTokens: 50 }),
          assemble(piCtx, { model: FLASH, messages, maxTokens: 50 }),
        ])
        expect(blockKinds(fromPiAi)).toEqual(blockKinds(fromDeepSeek))
        expect(fromPiAi.finish.kind).toBe(fromDeepSeek.finish.kind)
      } finally {
        await official.close()
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
