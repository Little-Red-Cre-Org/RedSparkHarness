import { expect, it, vi } from 'vitest'
import { createUserMessage, type GenerateOptions } from '@redspark/rsh-llm/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { Session, SessionId, SessionLogOffset } from '@redspark/rsh-session/native'
import {
  collectSessionTitleMessages, type NativeSessionTitleProvider, type NativeSessionTitleRequest, type NativeSessionTitles,
} from '@redspark/rsh-session-title/native'
import { plugin } from '../src/native.ts'

const CONFIG = {
  targetWords: 5,
  targetCjkCharacters: 10,
  maxInputBytes: 1_000,
  maxOutputTokens: 32,
  timeoutMs: 1_000,
}

it('records and generates a title from inherited and current prompts on the selected request route', async () => {
  const parent = Session.create(SessionId('seed-source'))
  parent.append('turn/start', { turn: 1 })
  const inherited = parent.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'inherited prompt' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const id = SessionId('all-plugin')
  const history = parent.snapshotEvents()
  const session = Session.create(id, history, {
    ...parent.header, id, parentSession: parent.id, isSeeded: true, delegationDepth: 1,
  }, SessionLogOffset(history.length))
  session.append('turn/start', { turn: 2 })
  const latest = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'latest prompt' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })

  let provider: NativeSessionTitleProvider | undefined
  const remove = vi.fn(async () => {})
  const modelRequests: GenerateOptions[] = []
  const appendEvent = vi.fn<NativeSessionTitleRequest['appendEvent']>().mockResolvedValue(undefined)
  const dependencies: NativePlugin = {
    apiVersion: 1,
    name: 'title-provider-test-dependencies',
    targets: ['host'],
    requires: [],
    provides: ['model', 'sessionTitles'],
    resolve: () => (context) => {
      context.provide('model', {
        async *stream(options) {
          expect(appendEvent).toHaveBeenCalledExactlyOnceWith('session/title-llm-request', expect.objectContaining({
            messageSeqs: [inherited.seq, latest.seq],
          }))
          modelRequests.push(options)
          yield { type: 'text-delta', index: 0, text: 'All messages model title' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      context.provide('sessionTitles', {
        get: vi.fn<NativeSessionTitles['get']>(),
        rename: vi.fn<NativeSessionTitles['rename']>(),
        refresh: vi.fn<NativeSessionTitles['refresh']>(),
        drainOwner: vi.fn<NativeSessionTitles['drainOwner']>(),
        register(registered) {
          provider = registered
          return remove
        },
      })
    },
  }
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: dependencies, scope, config: undefined },
    { plugin, scope, config: CONFIG },
  ], 'host'))
  try {
    await host.start()
    if (provider === undefined) throw new Error('expected the Native title provider')
    expect(provider).toMatchObject({ id: 'session-title-all-prompts-llm', automatic: 'all-prompts' })
    const route = { provider: 'current-route', model: 'current-model' }
    const result = await provider.generate({
      session,
      messages: collectSessionTitleMessages(session.snapshotEvents()),
      route,
      signal: new AbortController().signal,
      appendEvent,
    })
    expect(result).toMatchObject({ title: 'All messages model title', messageSeqs: [inherited.seq, latest.seq], model: route })
    expect(modelRequests[0]).toMatchObject(route)
    const content = modelRequests[0]?.messages[0]?.content[0]
    expect(content?.type === 'text' && content.text).toContain('inherited prompt')
    expect(content?.type === 'text' && content.text).toContain('latest prompt')
  } finally {
    await host.stop()
  }
  expect(remove).toHaveBeenCalledOnce()
})
