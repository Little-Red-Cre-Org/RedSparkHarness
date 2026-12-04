import { describe, expect, it } from 'vitest'
import { createUserMessage, type UserMessage } from '@redspark/rsh-llm/native'
import { Session, SessionId } from '@redspark/rsh-session/native'
import type { NativeRequestContextRequest } from '@redspark/rsh-request-context-definition'
import { mountArchify } from './harness.ts'
import { ARCHIFY_SKILL_DIRECTORY_ENV } from '../src/shared.ts'
import { NativeHost, NativeScope, resolveInstallation } from '@redspark/rsh-native-runtime'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as nativeAgentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as nativeToolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as nativeArchifyPlugin } from '@redspark/rsh-archify/native'
import { plugin as nativeSkillRegistryPlugin } from '@redspark/rsh-skill/native'
import type { NativeSkillInvocations, NativeSkills } from '@redspark/rsh-skill/native'
import { plugin as nativeToolSkillPlugin } from '@redspark/rsh-tool-skill/native'
import { plugin as nativeShellEnvPlugin } from '@redspark/rsh-shell-env/native'
import type { ShellEnvironment } from '@redspark/rsh-shell-env/definition'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { plugin as nativeRequestContextPlugin } from '@redspark/rsh-request-context/native'
import { NativeRequestContextRegistry } from '@redspark/rsh-request-context'
import { NativeRequestContextProviderId, type NativeRequestContextProvider, type NativeRequestContexts } from '@redspark/rsh-request-context-definition'

describe('dsh-archify', () => {
  it('withdraws its Native Skill, shell environment, and request context with the installation', async () => {
    const scope = new NativeScope()
    const requests = {
      skills: { plugin: nativeSkillRegistryPlugin, scope, config: undefined },
      shellEnv: { plugin: nativeShellEnvPlugin, scope, config: undefined },
      requestContexts: { plugin: nativeRequestContextPlugin, scope, config: undefined },
      archify: { plugin: nativeArchifyPlugin, scope, config: undefined },
    }
    let skills: NativeSkills | undefined
    let shellEnv: ShellEnvironment<NativeToolExecution> | undefined
    let requestContexts: NativeRequestContexts | undefined
    const observer: NativePlugin = {
      apiVersion: 1, name: 'archify-disposal-observer', targets: ['host'],
      requires: ['skills', 'shellEnv', 'requestContexts'], provides: [],
      resolve: () => (context) => {
        skills = context.require('skills')
        shellEnv = context.require('shellEnv')
        requestContexts = context.require('requestContexts')
      },
    }
    const host = new NativeHost(resolveInstallation([
      ...Object.values(requests), { plugin: observer, scope, config: undefined },
    ], 'host'))
    try {
      await host.start()
      if (skills === undefined || shellEnv === undefined || requestContexts === undefined) {
        throw new Error('Native Archify disposal observer was not activated')
      }
      expect(await skills.list({ scope, cwd: '/workspace' })).toEqual([expect.objectContaining({
        name: 'archify', provider: 'archify', invocation: { modelInvocable: false, userInvocable: true },
      })])
      expect(shellEnv.list()).toContainEqual(expect.objectContaining({
        key: ARCHIFY_SKILL_DIRECTORY_ENV, contributor: 'archify',
      }))
      expect(requestContexts.hasProviders(scope)).toBe(true)

      await host.remove(requests.archify)

      expect(host.signal.aborted).toBe(false)
      expect(host.diagnostics().find(item => item.name === nativeArchifyPlugin.name)?.state).toBe('disposed')
      expect(host.diagnostics().filter(item => item.name !== nativeArchifyPlugin.name).every(item => item.state === 'ready')).toBe(true)
      expect(await skills.list({ scope, cwd: '/workspace' })).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'archify', provider: 'archify' }),
      ]))
      expect(shellEnv.list()).not.toContainEqual(expect.objectContaining({
        key: ARCHIFY_SKILL_DIRECTORY_ENV, contributor: 'archify',
      }))
      expect(requestContexts.hasProviders(scope)).toBe(false)
    } finally { await host.stop() }

    const consumerScope = new NativeScope()
    const consumerRequests = {
      skills: { plugin: nativeSkillRegistryPlugin, scope: consumerScope, config: undefined },
      agents: { plugin: nativeAgentPlugin, scope: consumerScope, config: undefined },
      tools: { plugin: nativeToolsPlugin, scope: consumerScope, config: undefined },
      shellEnv: { plugin: nativeShellEnvPlugin, scope: consumerScope, config: undefined },
      requestContexts: { plugin: nativeRequestContextPlugin, scope: consumerScope, config: undefined },
      toolSkill: { plugin: nativeToolSkillPlugin, scope: consumerScope, config: undefined },
      archify: { plugin: nativeArchifyPlugin, scope: consumerScope, config: undefined },
    }
    let skillInvocations: NativeSkillInvocations | undefined
    let consumerContexts: NativeRequestContexts | undefined
    const consumerObserver: NativePlugin = {
      apiVersion: 1, name: 'skill-invocation-disposal-observer', targets: ['host'],
      requires: ['requestContexts'], optional: ['skillInvocations'], provides: [],
      resolve: () => (context) => {
        consumerContexts = context.require('requestContexts')
        skillInvocations = context.optional('skillInvocations')
      },
    }
    const consumerHost = new NativeHost(resolveInstallation([
      ...Object.values(consumerRequests), { plugin: consumerObserver, scope: consumerScope, config: undefined },
    ], 'host'))
    try {
      await consumerHost.start()
      if (skillInvocations === undefined || consumerContexts === undefined) {
        throw new Error('Native ToolSkill disposal observer was not activated')
      }
      await expect(skillInvocations.canInvoke('archify', {
        scope: consumerScope, cwd: '/workspace', signal: new AbortController().signal, requestContexts: consumerContexts,
      })).resolves.toBe(true)
      const foreignContexts = new NativeRequestContextRegistry(consumerScope)
      try {
        await expect(skillInvocations.canInvoke('archify', {
          scope: consumerScope, cwd: '/workspace', signal: new AbortController().signal, requestContexts: foreignContexts,
        })).resolves.toBe(false)
      } finally { await foreignContexts.dispose() }
      const child = new NativeScope(consumerScope)
      const shadowProvider: NativeRequestContextProvider = {
        id: NativeRequestContextProviderId('dsh-tool-skill'), order: 100,
        prepare: async () => ({ messages: [], commit() {} }),
      }
      const removeShadow = consumerContexts.register(child, shadowProvider)
      try {
        await expect(skillInvocations.canInvoke('archify', {
          scope: child, cwd: '/workspace', signal: new AbortController().signal, requestContexts: consumerContexts,
        })).resolves.toBe(false)
      } finally { await removeShadow() }
      expect(consumerContexts.hasProviders(consumerScope)).toBe(true)
      await consumerHost.remove(consumerRequests.toolSkill)
      expect(consumerHost.diagnostics().find(item => item.name === nativeToolSkillPlugin.name)?.state).toBe('disposed')
      await expect(skillInvocations.canInvoke('archify', {
        scope: consumerScope, cwd: '/workspace', signal: new AbortController().signal, requestContexts: consumerContexts,
      })).rejects.toThrow()
      expect(consumerContexts.hasProviders(consumerScope)).toBe(true)
    } finally { await consumerHost.stop() }
  })

  it('adds instructions only for direct, complete diagram delivery requests', async () => {
    const mounted = await mountArchify()
    try {
      const session = Session.create(SessionId('archify-request'))
      async function prepare(inputs: readonly UserMessage[]) {
        let accepted: readonly UserMessage[] = []
        const result = await mounted.requestContexts.prepareAndAccept({
          // Archify reads the exact owner's Session cwd. Preparation leaves persistence to the Program.
          owner: { session } as NativeRequestContextRequest['owner'],
          scope: mounted.scope, turn: 1, step: 1, inputs, durableEvents: [],
          toolVisibility: { includes: () => false }, signal: new AbortController().signal,
        }, async (messages) => { accepted = messages; return 'accepted' })
        expect(result).toBe('accepted')
        return accepted
      }
      const direct = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
      const pluginText = createUserMessage({
        content: [{ type: 'text', text: '请输出 Godot 架构图。' }],
        source: { kind: 'plugin', plugin: 'untrusted-text' },
      })
      await expect(prepare([direct('请解释 Godot 引擎架构，不需要图。'), pluginText])).resolves.toEqual([])
      await expect(prepare([direct('/archify 请输出 Godot 架构图。')])).resolves.toEqual([])
      await expect(prepare([direct('Generate a Godot diagram '+ 'x'.repeat(4096))])).resolves.toEqual([])
      await expect(prepare([direct('请输出 Godot 的架构图和引擎运行链路。')])).resolves.toEqual([
        expect.objectContaining({
          source: { kind: 'archify-auto-invocation', form: 'instructions', reason: 'diagram-delivery-request' },
          content: [{ type: 'text', text: expect.stringContaining('<skill_content name="archify">') as unknown }],
        }) as unknown,
      ])
    } finally { await mounted.host.stop() }
  })

  it('keeps the manual Skill available when automatic invocation is disabled', async () => {
    const mounted = await mountArchify({ autoInvoke: false })
    try {
      expect(mounted.requestContexts.hasProviders(mounted.scope)).toBe(false)
      const definition = await mounted.skills.get('archify', { scope: mounted.scope })
      expect(definition?.invocation).toEqual({ modelInvocable: false, userInvocable: true })
      expect(definition?.content).toContain('node bin/archify.mjs deliver')
    } finally { await mounted.host.stop() }
  })
})
