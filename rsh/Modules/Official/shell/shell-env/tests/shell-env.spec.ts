/**
 * Registry tests for `@redspark/rsh-shell-env`: built-in facts, contributor
 * ownership and validation, collection ordering, effect-scoped disposal, and
 * the explicit disposer contract.
 */

import { resolve } from 'node:path'
import { defaultRshHome } from '@redspark/rsh-home-paths'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { ShellEnvController, plugin } from '../src/native.ts'

afterEach(() => vi.unstubAllEnvs())

const execution = (sessionId?: string) => ({ sessionId })
function controller(home?: string) {
  return new ShellEnvController<ReturnType<typeof execution>>(home, call => call.sessionId)
}

describe('ShellEnvController', () => {
  it('collects unconditional shell facts and the current agent session id', () => {
    const registry = controller('./test-dsh-home')

    expect(registry.collect(execution())).toEqual({
      RSH_HOME: resolve('./test-dsh-home'),
      RSH_SHELL: '1',
    })
    expect(registry.collect(execution('session-a'))).toEqual({
      RSH_HOME: resolve('./test-dsh-home'),
      RSH_SESSION_ID: 'session-a',
      RSH_SHELL: '1',
    })
  })

  it('resolves RSH_HOME from the ambient override or the user-home default', () => {
    vi.stubEnv('RSH_HOME', './ambient-dsh-home')
    const fromEnvironment = controller()
    expect(fromEnvironment.collect(execution()).RSH_HOME).toBe(resolve('./ambient-dsh-home'))

    vi.stubEnv('RSH_HOME', undefined)
    const fromDefault = controller()
    expect(fromDefault.collect(execution()).RSH_HOME).toBe(defaultRshHome())
  })

  it('collects declared contributor variables and omits unavailable values', () => {
    const registry = controller('./test-dsh-home')
    registry.register({
      name: 'optional-session-fact',
      variables: {
        RSH_SESSION_OPTIONAL: { description: 'Optional session-scoped test fact.' },
      },
      resolve: exec => exec.sessionId === undefined ? {} : { RSH_SESSION_OPTIONAL: exec.sessionId },
    })
    registry.register({
      name: 'always-available-fact',
      variables: {
        RSH_ALWAYS_AVAILABLE: { description: 'Always-available test fact.' },
      },
      resolve: () => ({ RSH_ALWAYS_AVAILABLE: 'yes' }),
    })

    expect(registry.collect(execution())).not.toHaveProperty('RSH_SESSION_OPTIONAL')
    expect(registry.collect(execution()).RSH_ALWAYS_AVAILABLE).toBe('yes')
    expect(registry.collect(execution('session-b')).RSH_SESSION_OPTIONAL).toBe('session-b')
    expect(registry.list()).toEqual([
      {
        contributor: 'always-available-fact',
        description: 'Always-available test fact.',
        key: 'RSH_ALWAYS_AVAILABLE',
      },
      {
        contributor: 'optional-session-fact',
        description: 'Optional session-scoped test fact.',
        key: 'RSH_SESSION_OPTIONAL',
      },
    ])
  })

  it('rejects duplicate variable ownership at registration time', () => {
    const registry = controller('./test-dsh-home')
    registry.register({
      name: 'first',
      variables: { RSH_SHARED: { description: 'First owner.' } },
      resolve: () => ({ RSH_SHARED: 'first' }),
    })

    expect(() => registry.register({
      name: 'second',
      variables: { RSH_SHARED: { description: 'Second owner.' } },
      resolve: () => ({ RSH_SHARED: 'second' }),
    })).toThrow(/RSH_SHARED.*first.*second|RSH_SHARED.*second.*first/)
  })

  it('rejects duplicate contributor names and malformed declarations', () => {
    const registry = controller('./test-dsh-home')
    registry.register({
      name: 'declared',
      variables: { RSH_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({}),
    })

    expect(() => registry.register({
      name: 'declared',
      variables: { RSH_ANOTHER: { description: 'Another fact.' } },
      resolve: () => ({}),
    })).toThrow(/already registered/)
    expect(() => registry.register({
      name: ' ',
      variables: { RSH_BLANK_NAME: { description: 'Blank owner.' } },
      resolve: () => ({}),
    })).toThrow(/name must be non-empty/)
    expect(() => registry.register({
      name: 'invalid-key',
      variables: { dsh_invalid: { description: 'Invalid key.' } } as unknown as Record<'RSH_INVALID', { description: string }>,
      resolve: () => ({}),
    })).toThrow(/invalid key/)
    expect(() => registry.register({
      name: 'reserved-key',
      variables: { RSH_HOME: { description: 'Reserved key.' } },
      resolve: () => ({}),
    })).toThrow(/reserved key/)
    expect(() => registry.register({
      name: 'blank-description',
      variables: { RSH_BLANK_DESCRIPTION: { description: ' ' } },
      resolve: () => ({}),
    })).toThrow(/must describe/)
  })

  it('rejects undeclared variables returned by a contributor', () => {
    const registry = controller('./test-dsh-home')
    registry.register({
      name: 'drifted-provider',
      variables: { RSH_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({ RSH_UNDECLARED: 'bad' }),
    })

    expect(() => registry.collect(execution())).toThrow(/drifted-provider.*RSH_UNDECLARED/)
  })

  it('rejects non-string values returned by a contributor', () => {
    const registry = controller('./test-dsh-home')
    registry.register({
      name: 'wrong-value-type',
      variables: { RSH_STRING: { description: 'String fact.' } },
      resolve: () => ({ RSH_STRING: 42 }) as unknown as Record<'RSH_STRING', string>,
    })

    expect(() => registry.collect(execution())).toThrow(/wrong-value-type.*non-string.*RSH_STRING/)
  })

  it('returns an explicit contributor disposer', () => {
    const registry = controller('./test-dsh-home')
    const dispose = registry.register({
      name: 'explicit-disposal',
      variables: { RSH_EXPLICIT_DISPOSAL: { description: 'Explicitly disposed fact.' } },
      resolve: () => ({ RSH_EXPLICIT_DISPOSAL: 'present' }),
    })

    expect(registry.collect(execution()).RSH_EXPLICIT_DISPOSAL).toBe('present')
    dispose()
    expect(registry.collect(execution())).not.toHaveProperty('RSH_EXPLICIT_DISPOSAL')
  })

})

it('installs built-ins and removes a contributor when its Native installation leaves', async () => {
  const scope = new NativeScope()
  let shellEnv: NativeServices['shellEnv'] | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'capture-environment', targets: ['host'], requires: ['shellEnv'], provides: [],
    resolve: () => (context) => { shellEnv = context.require('shellEnv') },
  }
  const contributor: NativePlugin = {
    apiVersion: 1, name: 'test-environment-contributor', targets: ['host'], requires: ['shellEnv'], provides: [],
    resolve: () => (context) => {
      context.effect(context.require('shellEnv').register({
        name: 'temporary',
        variables: { RSH_TEMPORARY: { description: 'Temporary test fact.' } },
        resolve: () => ({ RSH_TEMPORARY: 'present' }),
      }))
    },
  }
  const base = [
    { plugin, scope, config: { rshHome: './test-dsh-home' } },
    { plugin: capture, scope, config: undefined },
  ]
  const host = new NativeHost(resolveInstallation([...base, { plugin: contributor, scope, config: undefined }], 'host'))
  try {
    await host.start()
    if (shellEnv === undefined) throw new Error('missing Native environment')
    expect(shellEnv.list()).toEqual([{ contributor: 'temporary', description: 'Temporary test fact.', key: 'RSH_TEMPORARY' }])
    await host.replace(resolveInstallation(base, 'host'))
    expect(shellEnv.list()).toEqual([])
  } finally {
    await host.stop()
  }
})

it('rejects unknown configuration keys and invalid home overrides', () => {
  expect(() => plugin.resolve({ other: './home' })).toThrow('unknown native configuration field other')
  expect(() => plugin.resolve({ rshHome: 1 })).toThrow('rshHome must be a string')
})
