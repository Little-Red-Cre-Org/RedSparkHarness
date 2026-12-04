import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeScope } from '@redspark/rsh-native-runtime'
import { NativeAgentId, NativeAgentRegistry, type NativeAgent } from '@redspark/rsh-native-agent'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution/active-session-protocol'
import {
  NativeUserQuestionRegistry,
  UserQuestionError,
  type NativeUserQuestionAnswerer,
  type NativeAdmittedUserQuestionRequest,
  type NativeUserQuestionRequest,
} from '../src/native.ts'

const releases: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const release of releases.splice(0).reverse()) await release()
})

function harness() {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const owners = new Map<NativeAgent, {
    agent: NativeAgent
    session: Session
    writerAvailable: true
    invocation: 'root' | 'delegated'
  }>()
  const active = {
    owner: (agent: NativeAgent, target: Session) => {
      const owner = owners.get(agent)
      return owner?.session === target ? owner : undefined
    },
  } as unknown as NativeActiveSessionOperations
  const questions = new NativeUserQuestionRegistry(scope, agents, active)
  function createOwner(name: string, invocation: 'root' | 'delegated', delegationDepth = 0) {
    const agent = { id: NativeAgentId(name), scope }
    const id = SessionId(name)
    const session = Session.create(id, undefined, {
      version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, delegationDepth,
    })
    const owner = { agent, session, writerAvailable: true, invocation } as const
    agents.register(agent)
    owners.set(agent, owner)
    return owner
  }
  const root = createOwner('test-root', 'root')
  let registrations = 0
  releases.push(async () => { await questions.dispose(); await agents.dispose() })
  return {
    root, createOwner,
    answerer: (value: NativeUserQuestionAnswerer) =>
      questions.registerAnswerer(`test-provider-${++registrations}`, value),
    ask: (request: Omit<NativeUserQuestionRequest, 'agent' | 'session'>
      & Partial<Pick<NativeUserQuestionRequest, 'agent' | 'session'>>) =>
      questions.ask({ ...request, agent: request.agent ?? root.agent, session: request.session ?? root.session }),
  }
}

function provider(answer = 'approved'): NativeUserQuestionAnswerer & { seen: NativeAdmittedUserQuestionRequest[] } {
  const seen: NativeAdmittedUserQuestionRequest[] = []
  return {
    seen,
    async ask(request) {
      seen.push(request)
      return {
        answers: request.questions.map(question => ({ id: question.id, selected: [answer] })),
      }
    },
  }
}

describe('Native user-question registry', () => {
  it('delegates ask requests to the registered provider', async () => {
    const ctx = harness()
    const p = provider('yes')
    ctx.answerer(p)
    const questions = [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'yes' }] }]

    const result = await ctx.ask({ questions })

    expect(result).toEqual({ answers: [{ id: 'confirm', selected: ['yes'] }] })
    expect(p.seen).toMatchObject([{ questions, agent: ctx.root.agent, session: ctx.root.session }])
  })

  it('rejects ask requests when no provider is registered', async () => {
    const ctx = harness()

    await expect(ctx.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] }))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'NO_PROVIDER' })
  })

  it('registers providers with HMR-safe disposal', async () => {
    const ctx = harness()
    const p = provider()
    const dispose = ctx.answerer(p)

    await dispose()
    await dispose()

    await expect(ctx.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] }))
      .rejects.toMatchObject({ code: 'NO_PROVIDER' })
  })

  it('delegates through composed answerers', async () => {
    const ctx = harness()
    const delegated = vi.fn()
    ctx.answerer({ ask: (_request, next) => { delegated(); return next() } })
    const p = provider('second')
    ctx.answerer(p)

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'second' }] }],
    })).resolves.toEqual({ answers: [{ id: 'confirm', selected: ['second'] }] })
    expect(delegated).toHaveBeenCalledOnce()
  })

  it('fails before reaching the provider when the signal is already aborted', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [{ id: 'confirm', selected: ['too late'] }] })) }
    ctx.answerer(p)
    const controller = new AbortController()
    controller.abort()

    await expect(ctx.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }], signal: controller.signal }))
      .rejects.toMatchObject({ code: 'ASK_ABORTED' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('normalizes an in-flight signal cancellation to ASK_ABORTED', async () => {
    const ctx = harness()
    const pending = Promise.withResolvers<never>()
    ctx.answerer({ ask: () => pending.promise })
    const controller = new AbortController()
    const abortReason = new DOMException('This operation was aborted', 'AbortError')

    const answer = ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      signal: controller.signal,
    })
    controller.abort(abortReason)
    pending.reject(abortReason)

    await expect(answer).rejects.toMatchObject({
      name: 'UserQuestionError',
      code: 'ASK_ABORTED',
      cause: abortReason,
    })
  })

  it('preserves a domain rejection when its provider also aborts the signal', async () => {
    const ctx = harness()
    const controller = new AbortController()
    const cancelled = new UserQuestionError('the user cancelled ask_user_question', 'ASK_CANCELLED')
    ctx.answerer({
      ask: () => {
        controller.abort()
        return Promise.reject(cancelled)
      },
    })

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      signal: controller.signal,
    })).rejects.toBe(cancelled)
  })

  it('restores a transported provider rejection to UserQuestionError', async () => {
    const ctx = harness()
    const transported = Object.assign(new Error('the user cancelled ask_user_question'), {
      name: 'UserQuestionError',
      code: 'ASK_CANCELLED',
    })
    ctx.answerer({ ask: () => Promise.reject(transported) })

    const rejection = await ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    }).then(
      () => undefined,
      (error: unknown) => error,
    )

    expect(rejection).toBeInstanceOf(UserQuestionError)
    expect(rejection).toMatchObject({
      name: 'UserQuestionError',
      code: 'ASK_CANCELLED',
      cause: transported,
    })
  })

  it.each([
    ['an ordinary Error', new Error('provider failed')],
    ['a namesake Error without a string code', Object.assign(new Error('provider failed'), {
      name: 'UserQuestionError',
    })],
    ['a non-Error rejection', { name: 'UserQuestionError', code: 'ASK_CANCELLED' }],
  ])('preserves %s from the provider', async (_label, rejection) => {
    const ctx = harness()
    ctx.answerer({ ask: vi.fn().mockRejectedValue(rejection) })

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    })).rejects.toBe(rejection)
  })

  it('rejects empty question batches before reaching the provider', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.answerer(p)

    await expect(ctx.ask({ questions: [] }))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'EMPTY_QUESTIONS' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a live runtime-owned agent before reaching the provider', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.answerer(p)
    const child = ctx.createOwner('child', 'delegated')

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: child.agent,
      session: child.session,
    })).rejects.toMatchObject({
      name: 'UserQuestionError',
      code: 'DELEGATED_CALLER',
    })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('reaches the provider for a lineage-bearing session resumed as a runtime root', async () => {
    const ctx = harness()
    const p = provider('yes')
    ctx.answerer(p)
    const resumed = ctx.createOwner('resumed-root', 'root', 1)

    const result = await ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'yes' }] }],
      agent: resumed.agent,
      session: resumed.session,
    })

    expect(result).toEqual({ answers: [{ id: 'confirm', selected: ['yes'] }] })
  })

  it('rejects a supplied agent when no live registry can attest it', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.answerer(p)

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: { id: NativeAgentId('unattested'), scope: ctx.root.agent.scope },
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'CALLER_NOT_LIVE' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a stale agent object that reuses a live id', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.answerer(p)
    const live = ctx.createOwner('same-id', 'root')

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: { ...live.agent },
      session: live.session,
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'CALLER_NOT_LIVE' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('preserves a provider rejection outside the UserQuestionError taxonomy', async () => {
    const ctx = harness()
    const failure = new Error('provider failed')
    ctx.answerer({ ask: () => Promise.reject(failure) })

    await expect(ctx.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
    })).rejects.toBe(failure)
  })

  it('rejects an intent whose approve label names none of its own options', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.answerer(p)
    const question = { id: 'plan-review', question: 'Approve?', detail: '# Plan' }

    // A wrong label among offered options, and no options offered at all.
    for (const options of [[{ label: 'Approve' }], undefined]) {
      await expect(ctx.ask({
        questions: [{
          ...question,
          ...(options === undefined ? {} : { options }),
          intent: { kind: 'plan-review', approve: 'Ship it' },
        }],
      })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_INTENT' })
    }
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a plan-review intent on a question carrying no plan to review', async () => {
    const ctx = harness()
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.answerer(p)

    // Detail IS the plan for this intent, so a UI honouring it would ask the
    // user to approve something they cannot see.
    await expect(ctx.ask({
      questions: [{
        id: 'plan-review', question: 'Approve?',
        options: [{ label: 'Approve' }, { label: 'Keep planning' }],
        intent: { kind: 'plan-review', approve: 'Approve' },
      }],
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_INTENT' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('passes an intent through once its approve label names an offered option', async () => {
    const ctx = harness()
    const p = provider('Approve')
    ctx.answerer(p)
    const intent = { kind: 'plan-review', approve: 'Approve' } as const

    const result = await ctx.ask({
      questions: [
        { id: 'plain', question: 'Proceed?', options: [{ label: 'Approve' }] },
        {
          id: 'plan-review', question: 'Approve?', detail: '# Plan',
          options: [{ label: 'Approve' }, { label: 'Keep planning' }], intent,
        },
      ],
    })

    expect(result.answers).toEqual([
      { id: 'plain', selected: ['Approve'] },
      { id: 'plan-review', selected: ['Approve'] },
    ])
    expect(p.seen[0]?.questions[1]?.intent).toEqual(intent)
  })
})
