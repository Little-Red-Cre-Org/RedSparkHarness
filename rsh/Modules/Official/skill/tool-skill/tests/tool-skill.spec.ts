import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as skillPlugin } from '@redspark/rsh-skill/native'
import { plugin as badgePlugin } from '@redspark/rsh-skill-badge/native'
import { plugin as contextsPlugin } from '@redspark/rsh-request-context/native'
import type { NativeRequestContextRequest } from '@redspark/rsh-request-context-definition'
import { createUserMessage, ToolCallId, type UserMessage } from '@redspark/rsh-llm/native'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import type { SkillProvider } from '@redspark/rsh-skill/types'
import { plugin } from '../src/native.ts'

const hosts: NativeHost[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.stop())) })

async function mount(config?: unknown, badge = false) {
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('skill-test-agent'), scope }
  const id = SessionId('skill-test-session')
  const session = Session.create(id, [], {
    version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: '/workspace', isSeeded: false,
  })
  let services: Pick<NativeServices, 'skills' | 'tools' | 'requestContexts'> | undefined
  const probe: NativePlugin = {
    apiVersion: 1, name: 'skill-tool-test-consumer', targets: ['host'],
    requires: ['skills', 'tools', 'agents', 'requestContexts'], provides: [],
    resolve: () => (context) => {
      context.effect(context.require('agents').register(agent))
      services = {
        skills: context.require('skills'), tools: context.require('tools'),
        requestContexts: context.require('requestContexts'),
      }
    },
  }
  const installation = { plugin, scope, config }
  const host = new NativeHost(resolveInstallation([
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: agentsPlugin, scope, config: undefined },
    { plugin: skillPlugin, scope, config: undefined },
    { plugin: contextsPlugin, scope, config: undefined },
    { plugin: probe, scope, config: undefined },
    installation,
    ...(badge ? [{ plugin: badgePlugin, scope, config: undefined }] : []),
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (services === undefined) throw new Error('Native skill tool services were not installed')
  const { skills, tools, requestContexts } = services

  async function request(inputs: readonly UserMessage[] = [], options: {
    session?: Session
    visible?: boolean
    scope?: NativeScope
    signal?: AbortSignal
  } = {}): Promise<readonly UserMessage[]> {
    const selected = options.session ?? session
    const selectedScope = options.scope ?? scope
    const snapshot = tools.captureModelSnapshot(options.visible === false ? [] : ['skill'], selectedScope)
    try {
      let output: readonly UserMessage[] = []
      const accepted = await requestContexts.prepareAndAccept({
        // The skill contribution reads the resident Session and captured log only.
        owner: { session: selected } as NativeRequestContextRequest['owner'],
        scope: selectedScope, turn: 1, step: 1, inputs,
        durableEvents: selected.snapshotEvents(),
        toolVisibility: { includes: registration => snapshot.includesRegistration(registration) },
        signal: options.signal ?? new AbortController().signal,
      }, async (messages) => {
        for (const message of messages) selected.append('user/message', message, { surfaceOp: 'append' })
        output = messages
        return 'accepted'
      })
      expect(accepted).toBe('accepted')
      return output
    } finally { await snapshot.dispose() }
  }

  let calls = 0
  function load(name: unknown) {
    return tools.execute({
      agent, session, callId: ToolCallId(`skill-call-${++calls}`), name: 'skill', arguments: { name },
      signal: new AbortController().signal,
      appendEvent: async (type, data, ...rest) => session.append(type, data, ...rest),
    })
  }
  return { scope, host, session, skills, tools, request, load, remove: () => host.remove(installation) }
}

const text = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

describe('Native skill catalog', () => {
  it('records one sorted catalog, follows additions and removals, and resumes from a durable prefix', async () => {
    const fixture = await mount({ catalogDescriptionMaxLength: 20 })
    expect(await fixture.request()).toEqual([])
    const z = fixture.skills.register(fixture.scope, { source: 'runtime', name: 'z', description: 'z description', content: 'private body' })
    fixture.skills.register(fixture.scope, { source: 'runtime', name: 'a', description: '<tags> and a long description', content: 'another body' })
    const first = await fixture.request()
    expect(first).toEqual([expect.objectContaining({
      source: { kind: 'skill-catalog', form: 'catalog', entries: [
        { name: 'a', description: expect.stringMatching(/\.\.\.$/) as unknown },
        { name: 'z', description: 'z description' },
      ] },
    }) as unknown])
    expect(first[0]?.content).toEqual([{ type: 'text', text: expect.stringContaining('&lt;tags&gt;') as unknown }])
    expect(JSON.stringify(first)).not.toContain('private body')
    expect(await fixture.request()).toEqual([])

    await z()
    expect(await fixture.request()).toEqual([expect.objectContaining({
      source: expect.objectContaining({ kind: 'skill-catalog', update: true, entries: [expect.objectContaining({ name: 'a' }) as unknown] }) as unknown,
    }) as unknown])
    const restored = Session.create(fixture.session.id, fixture.session.snapshotEvents(), fixture.session.header)
    expect(await fixture.request([], { session: restored })).toEqual([])
    expect(await fixture.request([], { session: restored, visible: false })).toEqual([expect.objectContaining({
      source: { kind: 'skill-catalog', form: 'catalog', update: true, entries: [] },
    })])
    expect(await fixture.request([], { session: restored, visible: false })).toEqual([])
  })

  it('defers incomplete catalog observations and loads a changed body without republishing the catalog', async () => {
    const fixture = await mount()
    let complete = false
    let body = 'first body'
    let invalidate!: () => void
    const meta = {
      name: 'local', description: 'Local skill', provider: 'test', source: 'custom' as const,
      invocation: { modelInvocable: true, userInvocable: true },
    }
    const provider: SkillProvider = {
      name: 'test',
      list: async () => ({ complete, candidates: [{ ...meta, rank: 500, locator: 'local' }] }),
      get: async () => ({ ...meta, content: body }),
    }
    fixture.skills.registerProvider(fixture.scope, (control) => { invalidate = control.invalidate; return provider })
    expect(await fixture.request()).toEqual([])
    complete = true
    invalidate()
    expect(await fixture.request()).toHaveLength(1)
    expect(await fixture.load('local')).toMatchObject({ value: { content: 'first body' } })
    body = 'second body'
    invalidate()
    expect(await fixture.request()).toEqual([])
    expect(await fixture.load('local')).toMatchObject({ value: { content: 'second body' } })

    complete = false
    invalidate()
    fixture.skills.register(fixture.scope, { source: 'runtime', name: 'added', description: 'New', content: 'Added' })
    expect(await fixture.request()).toEqual([])
    complete = true
    invalidate()
    expect(await fixture.request()).toEqual([expect.objectContaining({
      source: expect.objectContaining({ update: true, entries: [expect.objectContaining({ name: 'added' }) as unknown, expect.objectContaining({ name: 'local' }) as unknown] }) as unknown,
    }) as unknown])
  })

  it('does not advertise the catalog through a shadow tool and removes its own contributions', async () => {
    const fixture = await mount()
    fixture.skills.register(fixture.scope, { source: 'runtime', name: 'visible', description: 'Visible', content: 'Body' })
    const child = new NativeScope(fixture.scope)
    const removeShadow = fixture.tools.register({
      schema: { name: 'skill', description: 'Shadow', parameters: { type: 'object', properties: {} } },
      execute: async () => ({ content: [], isError: false }),
    }, child)
    try {
      expect(await fixture.request([], { scope: child })).toEqual([])
      expect(await fixture.request()).toHaveLength(1)
    } finally { await removeShadow() }
    await fixture.remove()
    expect(fixture.tools.schemas(fixture.scope)).toEqual([])
    expect(await fixture.request()).toEqual([])
  })

  it('rejects an invalid catalog bound before installing contributions', () => {
    expect(() => plugin.resolve({ catalogDescriptionMaxLength: 2 })).toThrow(/catalogDescriptionMaxLength/)
  })
})

describe('Native skill invocation', () => {
  it('keeps user-only Skills out of the catalog while honoring direct gestures', async () => {
    const fixture = await mount()
    fixture.skills.register(fixture.scope, {
      source: 'runtime', name: 'manual', description: 'Manual', content: 'Use exact instructions.',
      invocation: { modelInvocable: false, userInvocable: true },
    })
    fixture.skills.register(fixture.scope, {
      source: 'runtime', name: 'model-only', description: 'Model', content: 'Model body.',
      invocation: { modelInvocable: true, userInvocable: false },
    })
    const pluginText = createUserMessage({
      content: [{ type: 'text', text: '/manual' }], source: { kind: 'plugin', plugin: 'test' },
    })
    const messages = await fixture.request([text('Use /manual then /manual /model-only file/manual /unknown'), pluginText])
    expect(messages.map(message => message.source.kind)).toEqual(['skill-catalog', 'skill-invocation'])
    expect(messages[0]?.source).toMatchObject({ entries: [{ name: 'model-only', description: 'Model' }] })
    expect(messages[1]?.source).toMatchObject({ name: 'manual', form: 'instructions' })
    expect(messages[1]?.content).toEqual([{ type: 'text', text: expect.stringContaining('Use exact instructions.') as unknown }])
    await expect(fixture.load('manual')).rejects.toThrow(/not available for model invocation/)
    await expect(fixture.load('unknown')).rejects.toThrow(/unknown/)
    await expect(fixture.load('Bad_Name')).rejects.toThrow(/invalid skill name/)
    await expect(fixture.load('model-only')).resolves.toMatchObject({ value: { content: 'Model body.' } })
  })

  it('advertises and loads the bundled badge only when the Native composition enables it', async () => {
    const disabled = await mount()
    expect(await disabled.request()).toEqual([])
    await expect(disabled.load('dsh-badge')).rejects.toThrow(/unknown/)
    const enabled = await mount(undefined, true)
    expect(await enabled.request()).toEqual([expect.objectContaining({
      source: expect.objectContaining({ entries: [expect.objectContaining({ name: 'dsh-badge' }) as unknown] }) as unknown,
    }) as unknown])
    expect(await enabled.load('dsh-badge')).toMatchObject({
      value: {
        provider: 'dsh-badge', resourceBase: { kind: 'directory' },
        content: expect.stringContaining('Preserve the badge\'s 121×20 dimensions') as unknown,
      },
    })
  })
})
