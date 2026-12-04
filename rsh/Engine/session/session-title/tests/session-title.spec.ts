/** Title normalization, eligibility and provider behavior over a durable event fold. */
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { Session, SessionId, SessionSeq, type SessionEvent, type UserMessage } from '@redspark/rsh-session/native'
import {
  fallbackSessionTitle, foldSessionTitle, normalizeSessionTitle, resolveSessionTitleConfig,
  SessionTitleEngine, SessionTitleInvalidError, SessionTitleProviderId, truncateTitleUtf8,
  type SessionTitleEngineProvider, type SessionTitleProviderRequest, type SessionTitleProviderResult,
  type SessionTitleTarget,
} from '../src/native.ts'
import { collectSessionTitleMessages, EMPTY_TITLE_INPUT, foldTitleInput } from '../src/facts.ts'

const CONFIG = { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 }
const disposers: (() => Promise<void>)[] = []
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose() })

function fixture(config = CONFIG) {
  const session = Session.create(SessionId(randomUUID()))
  const events: SessionEvent[] = []
  const warn = vi.fn()
  let live = true
  let input = EMPTY_TITLE_INPUT
  const engine = new SessionTitleEngine<SessionTitleTarget>({ ...config }, { active: () => live, warn }, request => request)
  const target: SessionTitleTarget = {
    session, title: () => foldSessionTitle(events), input: () => input,
    messages: through => collectSessionTitleMessages(events, through),
    live: () => live, commit: (data) => { session.append('session/title', data) },
  }
  const remove = session.onAppend((event) => {
    events.push(event)
    input = foldTitleInput(input, event)
    if (event.type === 'user/message') engine.onUserMessage(target, event)
  })
  disposers.push(async () => { live = false; remove(); await engine.dispose() })
  const message = (text: string, source: UserMessage['source'] = { kind: 'user' }) => session.append('user/message',
    createUserMessage({ content: [{ type: 'text', text }], source }), { surfaceOp: 'append' })
  const route = () => {
    const config = { provider: 'main', model: 'chat' }
    const boundary = session.append('request/header', { header: { config }, reason: 'initial' })
    engine.onMainRequest(target, boundary.seq, config)
  }
  return { engine, target, events, message, route, warn }
}

it('normalizes terminal controls, whitespace and both word and UTF-8 limits', () => {
  expect(normalizeSessionTitle('\u001B]0;hidden\u0007  Hello\t brave\nnew world  ', 80)).toBe('Hello brave new world')
  expect(fallbackSessionTitle('one two three four', 3, 80)).toBe('one two three')
  expect(fallbackSessionTitle('你好世界', 5, 7)).toBe('你好')
  expect(Buffer.byteLength(fallbackSessionTitle('😀😀', 5, 5), 'utf8')).toBe(4)
  expect(() => truncateTitleUtf8('title', 0)).toThrow(/positive integer/)
  expect(() => fallbackSessionTitle('title', 1.5, 10)).toThrow(/positive integer/)
})

it('requires positive integral limits and a valid fallback cap', () => {
  expect(() => resolveSessionTitleConfig(undefined)).toThrow('configuration is required')
  expect(() => resolveSessionTitleConfig(null)).toThrow('configuration is required')
  for (const fallbackMaxWords of [0, 1.5]) {
    expect(() => resolveSessionTitleConfig({ ...CONFIG, fallbackMaxWords })).toThrow(/fallbackMaxWords must be a positive integer/)
  }
  expect(() => resolveSessionTitleConfig({ ...CONFIG, fallbackMaxBytes: 81 })).toThrow(/fallbackMaxBytes must not exceed maxTitleBytes/)
})

it('ignores synthetic and blank messages, then accepts a single cited fallback', async () => {
  const { engine, target, message, events } = fixture()
  message('Synthetic context', { kind: 'plugin', plugin: 'fixture' })
  message('  \n\t  ')
  expect(await engine.refresh(target)).toBeUndefined()
  const first = message('The first eligible title input')
  message('Later input')
  const results = await Promise.all([engine.refresh(target), engine.refresh(target)])
  expect(results[0]).toEqual(results[1])
  expect(results[0]).toMatchObject({ title: 'The first eligible title input', messageSeqs: [first.seq], source: { kind: 'fallback' } })
  expect(events.filter(event => event.type === 'session/title')).toHaveLength(1)
})

it('retains an already accepted title and validates a real explicit rename', async () => {
  const { engine, target, message } = fixture()
  const source = message('First human title input')
  const refresh = engine.refresh(target)
  target.commit({ title: 'Already accepted', messageSeqs: [source.seq], source: { kind: 'fallback' } })
  await expect(refresh).resolves.toMatchObject({ title: 'Already accepted' })
  expect(() => engine.rename(target, '\t   ')).toThrow(SessionTitleInvalidError)
  expect(engine.rename(target, '  Hand\tpicked   name  ')).toMatchObject({
    title: 'Hand picked name', messageSeqs: [], source: { kind: 'user' },
  })
  await expect(engine.refresh(target)).resolves.toMatchObject({ title: 'First human title input', source: { kind: 'fallback' } })
})

it('cannot produce a partial UTF-8 character when the fallback cap is too small', async () => {
  const { engine, target, message } = fixture({ fallbackMaxWords: 1, fallbackMaxBytes: 1, maxTitleBytes: 2 })
  message('😀')
  await expect(engine.refresh(target)).resolves.toBeUndefined()
})

it('supersedes an older explicit provider request and ignores its stale result', async () => {
  const { engine, target, message, events } = fixture()
  const source = message('Prefer the newest revision')
  await engine.refresh(target)
  const firstEntered = Promise.withResolvers<SessionTitleProviderRequest>()
  const secondEntered = Promise.withResolvers<SessionTitleProviderRequest>()
  const first = Promise.withResolvers<SessionTitleProviderResult>()
  const second = Promise.withResolvers<SessionTitleProviderResult>()
  const generate = vi.fn<SessionTitleEngineProvider['generate']>()
    .mockImplementationOnce((request) => { firstEntered.resolve(request); return first.promise })
    .mockImplementationOnce((request) => { secondEntered.resolve(request); return second.promise })
  engine.register({ id: SessionTitleProviderId('test'), automatic: 'first-prompt', generate })
  try {
    const older = engine.refresh(target)
    const rejected = expect(older).rejects.toThrow(/superseded/)
    const olderRequest = await firstEntered.promise
    expect(olderRequest.route).toBeUndefined()
    const newer = engine.refresh(target)
    const newerRequest = await secondEntered.promise
    expect(olderRequest.signal.aborted).toBe(true)
    expect(newerRequest.signal.aborted).toBe(false)
    first.resolve({ title: 'Obsolete revision', messageSeqs: [source.seq] })
    second.resolve({ title: 'Latest revision', messageSeqs: [source.seq] })
    await rejected
    await expect(newer).resolves.toMatchObject({ title: 'Latest revision' })
    expect(events.filter(event => event.type === 'session/title')).toHaveLength(2)
  } finally {
    first.resolve({ title: 'stopped', messageSeqs: [source.seq] })
    second.resolve({ title: 'stopped', messageSeqs: [source.seq] })
  }
})

it('validates provider registration and retains the fallback when a result cites a later sequence', async () => {
  const { engine, target, message } = fixture()
  const source = message('Use this fallback')
  const title = await engine.refresh(target)
  expect(() => engine.register(null as never)).toThrow(/must be an object/)
  const provider: SessionTitleEngineProvider = {
    id: SessionTitleProviderId('validation'), automatic: 'first-prompt',
    generate: async () => ({ title: 'Untrusted suggestion', messageSeqs: [SessionSeq(source.seq + 1)] }),
  }
  const stop = engine.register(provider)
  try {
    expect(() => engine.register(provider)).toThrow()
    await expect(engine.refresh(target)).rejects.toThrow()
    expect(target.title()).toEqual(title)
  } finally {
    await stop()
  }
})

it('starts automatic provider work only after the main route and drains it on provider release', async () => {
  const { engine, target, message, route } = fixture()
  const entered = Promise.withResolvers<SessionTitleProviderRequest>()
  const completed = Promise.withResolvers<SessionTitleProviderResult>()
  const generate = vi.fn((request: SessionTitleProviderRequest) => { entered.resolve(request); return completed.promise })
  const stop = engine.register({ id: SessionTitleProviderId('route-gate'), automatic: 'first-prompt', generate })
  const citation = message('Fallback before the provider')
  try {
    await engine.settle(target)
    expect(generate).not.toHaveBeenCalled()
    route()
    const request = await entered.promise
    expect(request.route).toEqual({ provider: 'main', model: 'chat' })
    expect(request.messages.map(message => message.seq)).toEqual([citation.seq])
    let released = false
    const release = stop().then(() => { released = true })
    await Promise.race([release, new Promise<void>(resolve => setImmediate(resolve))])
    expect(request.signal.aborted).toBe(true)
    expect(released).toBe(false)
    completed.resolve({ title: 'Superseded work', messageSeqs: [citation.seq] })
    await release
    expect(target.title()).toMatchObject({ title: 'Fallback before the provider', source: { kind: 'fallback' } })
  } finally {
    completed.resolve({ title: 'stopped', messageSeqs: [citation.seq] })
    await stop()
  }
})
