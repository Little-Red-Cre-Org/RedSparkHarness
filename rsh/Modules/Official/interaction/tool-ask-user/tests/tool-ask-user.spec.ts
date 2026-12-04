import { afterEach, describe, expect, it } from 'vitest'
import { NativeScope, type NativeContext } from '@redspark/rsh-native-runtime'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeAgentId, NativeAgentRegistry, type NativeAgent } from '@redspark/rsh-native-agent'
import { NativeToolRegistry, type NativeToolExecution } from '@redspark/rsh-native-tools'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution/active-session-protocol'
import {
  NativeUserQuestionRegistry,
  type NativeAdmittedUserQuestionRequest as AskUserQuestionRequest,
  type NativeUserQuestionAnswerer,
} from '@redspark/rsh-user-questions/native'
import { plugin } from '../src/index.ts'

const testToolSignal = new AbortController().signal
const fixtures: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of fixtures.splice(0)) await close()
})

interface OptionSchemaShape {
  properties: {
    questions: {
      items: {
        properties: {
          options: {
            items: {
              properties: Record<string, { type: string }>
            }
          }
        } & Record<string, unknown>
      }
    }
  }
}

async function setup() {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const tools = new NativeToolRegistry(agents, scope)
  type Owner = { agent: NativeAgent; session: Session; writerAvailable: true; invocation: 'root' | 'delegated' }
  const owners = new Map<NativeAgent, Owner>()
  const active = {
    owner: (agent: NativeAgent, session: Session) => {
      const owner = owners.get(agent)
      return owner?.session === session ? owner : undefined
    },
  } as unknown as NativeActiveSessionOperations
  const questions = new NativeUserQuestionRegistry(scope, agents, active)
  function createOwner(name: string, invocation: Owner['invocation'], delegationDepth = 0): Owner {
    const agent = { id: NativeAgentId(name), scope }
    const sessionId = SessionId(name)
    const session = Session.create(sessionId, undefined, {
      version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 0, isSeeded: false, delegationDepth,
    })
    agents.register(agent)
    const owner = { agent, session, writerAvailable: true, invocation } as const
    owners.set(agent, owner)
    return owner
  }
  const root = createOwner('root', 'root')
  let detachTool = async (): Promise<void> => {}
  fixtures.push(async () => {
    await detachTool()
    await questions.dispose()
    await tools.clear()
    await agents.dispose()
  })
  await plugin.resolve(undefined)({
    scope,
    require: (key: string) => key === 'tools' ? tools : questions,
    effect: (release: () => void | Promise<void>) => {
      detachTool = async () => { await release() }
    },
  } as unknown as NativeContext)
  return {
    tools,
    createOwner,
    questions,
    detachTool,
    execute(call: Omit<NativeToolExecution, 'agent' | 'session' | 'appendEvent'> & { agent?: NativeAgent }) {
      const agent = call.agent ?? root.agent
      const owner = owners.get(agent)
      if (owner === undefined) throw new Error('missing question test owner')
      return tools.execute({ ...call, agent, session: owner.session, appendEvent: async () => {
        throw new Error('questions must use the ordinary Tool result')
      } })
    },
  }
}

function registerQuestionAnswerer(ctx: Awaited<ReturnType<typeof setup>>, answerer: NativeUserQuestionAnswerer): void {
  ctx.questions.registerAnswerer('test-answerer', answerer)
}

describe('ask_user_question tool', () => {
  it('registers a model-facing tool schema', async () => {
    const ctx = await setup()
    const schema = ctx.tools.schemas().find(tool => tool.name === 'ask_user_question')

    expect(schema).toMatchObject({
      name: 'ask_user_question',
      parameters: {
        type: 'object',
        properties: {
          questions: { type: 'array' },
        },
        required: ['questions'],
      },
    })
    const parameters = schema?.parameters as unknown as OptionSchemaShape
    expect(parameters.properties.questions.items.properties).toMatchObject({
      id: { type: 'string' },
      question: { type: 'string' },
      header: { type: 'string' },
      options: { type: 'array' },
      multi_select: { type: 'boolean' },
    })
    expect(parameters.properties.questions.items.properties.options.items.properties).toMatchObject({
      label: { type: 'string' },
      description: { type: 'string' },
    })
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('value')
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('recommended')
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('preview')
  })

  it('asks the registered user-questions provider and projects structured answers to text', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: ['pnpm'] }] }
      },
    })

    const result = await ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-1'),
      name: 'ask_user_question',
      arguments: {
        questions: [{
          id: 'pkg',
          question: 'Which package manager should I use?',
          options: [{ label: 'pnpm', description: 'Use pnpm workspaces.' }],
        }],
      },
    })

    expect(result).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: '{"answers":[{"id":"pkg","selected":["pnpm"]}]}' }],
    })
    expect(seen).toMatchObject([{
      questions: [{
        id: 'pkg',
        question: 'Which package manager should I use?',
        options: [{ label: 'pnpm', description: 'Use pnpm workspaces.' }],
      }],
    }])
  })

  it('passes recommended option labels through without adding schema fields', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: ['pnpm (Recommended)'] }] }
      },
    })

    await ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-recommended'),
      name: 'ask_user_question',
      arguments: {
        questions: [{
          id: 'pkg',
          question: 'Which package manager should I use?',
          options: [
            { label: 'pnpm (Recommended)' },
            { label: 'npm' },
          ],
        }],
      },
    })

    expect(seen[0]?.questions[0]?.options).toEqual([
      { label: 'pnpm (Recommended)' },
      { label: 'npm' },
    ])
  })

  it('projects custom answers and multi-select choices', async () => {
    const ctx = await setup()
    registerQuestionAnswerer(ctx, {
      async ask() {
        return {
          answers: [
            { id: 'targets', selected: ['tests', 'docs'], custom: 'release notes' },
            { id: 'labels-only', selected: ['tests'] },
            { id: 'notes', selected: [], custom: 'ship today' },
          ],
        }
      },
    })

    const result = await ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-multi'),
      name: 'ask_user_question',
      arguments: {
        questions: [
          {
            id: 'targets',
            question: 'What should I update?',
            options: [{ label: 'tests' }, { label: 'docs' }],
            multi_select: true,
          },
          {
            id: 'labels-only',
            question: 'Which labels should I keep?',
            options: [{ label: 'tests' }, { label: 'docs' }],
            multi_select: true,
          },
          { id: 'notes', question: 'Any note?' },
        ],
      },
    })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected ask_user_question success')
    expect(result.value).toEqual({
      answers: [
        { id: 'targets', selected: ['tests', 'docs'], custom: 'release notes' },
        { id: 'labels-only', selected: ['tests'] },
        { id: 'notes', selected: [], custom: 'ship today' },
      ],
    })
    expect(result.content).toEqual([{
      type: 'text',
      text: '{"answers":[{"id":"targets","selected":["tests","docs"],"custom":"release notes"},{"id":"labels-only","selected":["tests"]},{"id":"notes","selected":[],"custom":"ship today"}]}',
    }])
  })

  it('passes the tool abort signal to the user-questions request', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const controller = new AbortController()

    await ctx.execute({
      callId: ToolCallId('ask-2'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      signal: controller.signal,
    })

    expect(seen[0]?.signal.aborted).toBe(false)
    const reason = new Error('calling turn ended')
    controller.abort(reason)
    expect(seen[0]?.signal.reason).toBe(reason)
  })

  it('passes optional header and a resumed runtime root through to the user-questions request', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const { agent } = ctx.createOwner('resumed-root', 'root', 1)

    const result = await ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-3'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', header: 'Confirm', question: 'Continue?' }] },
      agent,
    })

    expect(result.content).toEqual([{ type: 'text', text: '{"answers":[{"id":"continue","selected":["ok"]}]}' }])
    expect(seen[0]).toMatchObject({ questions: [{ id: 'continue', header: 'Confirm', question: 'Continue?' }], agent })
  })

  it('returns structured user-questions errors through tool execution', async () => {
    const ctx = await setup()

    await expect(ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-no-provider'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'NO_PROVIDER' })
  })

  it('rejects a live runtime-owned agent with a structured DELEGATED_CALLER error', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const { agent: child } = ctx.createOwner('child', 'delegated')

    await expect(ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-delegated'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      agent: child,
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'DELEGATED_CALLER' })
    expect(seen).toHaveLength(0)
  })

  it('returns a structured error for empty question batches', async () => {
    const ctx = await setup()

    await expect(ctx.execute({
      signal: testToolSignal,
      callId: ToolCallId('ask-empty'),
      name: 'ask_user_question',
      arguments: { questions: [] },
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'EMPTY_QUESTIONS' })
  })

  it('unregisters the tool when its installation effect is removed', async () => {
    const ctx = await setup()
    expect(ctx.tools.schemas().map(tool => tool.name)).toContain('ask_user_question')

    await ctx.detachTool()

    expect(ctx.tools.schemas().map(tool => tool.name)).not.toContain('ask_user_question')
  })
})
