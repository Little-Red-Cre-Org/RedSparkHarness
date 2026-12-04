import { describe, expect, it } from 'vitest'
import { resolveNativeGitHubWebhookConfig, type NativeGitHubWebhookConfig } from '../src/native.ts'

const valid = {
  source: 'primary',
  path: '/github',
  secretEnv: 'RSH_GITHUB_WEBHOOK_SECRET',
  maxBodyBytes: 1024,
  rootRoute: 'workspace',
} satisfies NativeGitHubWebhookConfig

describe('GitHub webhook plugin config', () => {
  it('accepts the complete ingress settings', () => {
    expect(resolveNativeGitHubWebhookConfig(valid)).toEqual(valid)
  })

  it.each([
    [{ ...valid, source: '' }, /source/],
    [{ ...valid, source: ' primary' }, /source/],
    [{ ...valid, path: 'github' }, /path/],
    [{ ...valid, path: '/' }, /path/],
    [{ ...valid, path: '/github/' }, /path/],
    [{ ...valid, path: '/github?q=1' }, /path/],
    [{ ...valid, path: '/github#x' }, /path/],
    [{ ...valid, secretEnv: 'not valid' }, /secretEnv/],
  ] as const)('rejects invalid config %# before route registration', (config, message) => {
    expect(() => resolveNativeGitHubWebhookConfig(config)).toThrow(message)
  })
})
