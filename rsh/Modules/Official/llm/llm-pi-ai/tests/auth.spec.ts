import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { credentialKey, credentialRef } from '@redspark/rsh-credentials/native'
import type { ProviderAuthInteraction } from '@earendil-works/pi-ai'
import { authContextFrom, credentialStoreFrom, recordKeyFor, siwcRegistrationStoreFrom } from '../src/auth-core.ts'
import { createSiwcOAuth } from '../src/siwc.ts'
import { startNativePiAi } from './native-fixture.ts'

const CODEX = recordKeyFor('openai-codex')

const dirs: string[] = []

const hosts: Awaited<ReturnType<typeof startNativePiAi>>[] = []

/** Read credentials and the launch snapshot from a live Native Host. */
async function stored() {
  const host = await startNativePiAi({ environment: { PI_AUTH_AMBIENT: process.env.PI_AUTH_AMBIENT } })
  hosts.push(host)
  return host.current
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(hosts.splice(0).map(host => host.close()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('pi-ai credential store over harness records', () => {
  it('reads nothing for a provider with no record', async () => {
    const store = credentialStoreFrom((await stored()).credentials)

    await expect(store.read('openai-codex')).resolves.toBeUndefined()
  })

  it('migrates legacy SIWC registration before listing providers and keeps metadata out of record views', async () => {
    const ctx = await stored()
    const registrationKey = recordKeyFor('openai-codex-siwc-registration')
    await ctx.credentials.modifyRecord(registrationKey, () => Promise.resolve({
      kind: 'api-key',
      key: 'siwc-registration-v1:{"extAgentHostId":"legacy-host-fixture"}',
    }))

    await expect(credentialStoreFrom(ctx.credentials).list()).resolves.toEqual([])
    await expect(ctx.credentials.readMetadata(registrationKey)).resolves.toEqual({
      extAgentHostId: 'legacy-host-fixture',
    })
    await expect(ctx.credentials.readRecord(registrationKey)).resolves.toBeUndefined()
    await expect(ctx.credentials.describeRecord(recordKeyFor('openai-codex')))
      .resolves.toEqual({ configured: false, writable: true })
    await expect(ctx.credentials.listRecords()).resolves.toEqual([])
  })

  it('keeps a migrated SIWC registration identity across a restart and repeated migration', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rsh-siwc-registration-restart-'))
    dirs.push(home)
    const registrationKey = recordKeyFor('openai-codex-siwc-registration')
    const first = await startNativePiAi({ home })
    try {
      await first.current.credentials.modifyRecord(registrationKey, () => Promise.resolve({
        kind: 'api-key',
        key: 'siwc-registration-v1:{"extAgentHostId":"restart-host-fixture","clientId":"restart-client-fixture"}',
      }))
      const firstStore = credentialStoreFrom(first.current.credentials)
      await expect(firstStore.list()).resolves.toEqual([])
      await expect(firstStore.list()).resolves.toEqual([])
    } finally {
      await first.close()
    }

    const second = await startNativePiAi({ home })
    hosts.push(second)
    const secondStore = credentialStoreFrom(second.current.credentials)
    await expect(secondStore.list()).resolves.toEqual([])
    await expect(second.current.credentials.readMetadata(registrationKey)).resolves.toEqual({
      extAgentHostId: 'restart-host-fixture',
      clientId: 'restart-client-fixture',
    })
    await expect(second.current.credentials.readRecord(registrationKey)).resolves.toBeUndefined()
    await expect(second.current.credentials.listRecords()).resolves.toEqual([])
  })

  it('preserves conflicting metadata and legacy registration identities', async () => {
    const ctx = await stored()
    const registrationKey = recordKeyFor('openai-codex-siwc-registration')
    const legacy = {
      kind: 'api-key' as const,
      key: 'siwc-registration-v1:{"extAgentHostId":"legacy-host-fixture"}',
    }
    await ctx.credentials.modifyMetadata(registrationKey, () => Promise.resolve({
      extAgentHostId: 'metadata-host-fixture',
    }))
    await ctx.credentials.modifyRecord(registrationKey, () => Promise.resolve(legacy))

    await expect(credentialStoreFrom(ctx.credentials).list()).rejects.toThrow(/conflicts with its legacy record/)
    await expect(ctx.credentials.readMetadata(registrationKey)).resolves.toEqual({
      extAgentHostId: 'metadata-host-fixture',
    })
    await expect(ctx.credentials.readRecord(registrationKey)).resolves.toEqual(legacy)
  })

  it('preserves a damaged legacy SIWC registration instead of generating a replacement identity', async () => {
    const ctx = await stored()
    const registrationKey = recordKeyFor('openai-codex-siwc-registration')
    const legacy = { kind: 'api-key' as const, key: 'siwc-registration-v1:{broken-json' }
    await ctx.credentials.modifyRecord(registrationKey, () => Promise.resolve(legacy))

    await expect(credentialStoreFrom(ctx.credentials).list()).rejects.toThrow(/invalid and was preserved/)
    await expect(ctx.credentials.readMetadata(registrationKey)).resolves.toBeUndefined()
    await expect(ctx.credentials.readRecord(registrationKey)).resolves.toEqual(legacy)
  })

  it('preserves a legacy SIWC registration that conflicts with the saved OAuth grant', async () => {
    const ctx = await stored()
    const registrationKey = recordKeyFor('openai-codex-siwc-registration')
    const legacy = { kind: 'api-key' as const, key: 'siwc-registration-v1:{"extAgentHostId":"legacy-host-fixture","clientId":"legacy-client-fixture"}' }
    const grant = {
      kind: 'grant' as const,
      payload: {
        type: 'oauth', access: 'synthetic-access', refresh: 'synthetic-refresh', expires: 1,
        siwc: 'chatgpt-plan', clientId: 'saved-client-fixture', issuer: 'https://auth.openai.com',
        subject: 'synthetic-account', idToken: 'synthetic-id-token', extAgentHostId: 'saved-host-fixture', scopes: [],
      },
    }
    await ctx.credentials.modifyRecord(registrationKey, () => Promise.resolve(legacy))
    await ctx.credentials.modifyRecord(CODEX, () => Promise.resolve(grant))

    await expect(credentialStoreFrom(ctx.credentials).list()).rejects.toThrow(/conflicts with the authorized account/)
    await expect(ctx.credentials.readMetadata(registrationKey)).resolves.toBeUndefined()
    await expect(ctx.credentials.readRecord(registrationKey)).resolves.toEqual(legacy)
    await expect(ctx.credentials.readRecord(CODEX)).resolves.toEqual(grant)
  })

  it('rejects login before browser authorization when the legacy identity conflicts with its saved grant', async () => {
    const ctx = await stored()
    const registrationKey = recordKeyFor('openai-codex-siwc-registration')
    const legacy = { kind: 'api-key' as const, key: 'siwc-registration-v1:{"extAgentHostId":"legacy-host-fixture","clientId":"legacy-client-fixture"}' }
    const grant = {
      kind: 'grant' as const,
      payload: {
        type: 'oauth', access: 'synthetic-access', refresh: 'synthetic-refresh', expires: 1,
        siwc: 'chatgpt-plan', clientId: 'saved-client-fixture', issuer: 'https://auth.openai.com',
        subject: 'synthetic-account', idToken: 'synthetic-id-token', extAgentHostId: 'saved-host-fixture', scopes: [],
      },
    }
    await ctx.credentials.modifyRecord(registrationKey, () => Promise.resolve(legacy))
    await ctx.credentials.modifyRecord(CODEX, () => Promise.resolve(grant))
    const interaction = {
      signal: new AbortController().signal,
      notify() { throw new Error('identity conflict must fail before browser authorization') },
      prompt: async () => '',
    } as ProviderAuthInteraction
    const oauth = createSiwcOAuth(siwcRegistrationStoreFrom(ctx.credentials))

    await expect(oauth.login(interaction, {})).rejects.toThrow(/conflicts with the authorized account/)
    await expect(ctx.credentials.readMetadata(registrationKey)).resolves.toBeUndefined()
    await expect(ctx.credentials.readRecord(registrationKey)).resolves.toEqual(legacy)
    await expect(ctx.credentials.readRecord(CODEX)).resolves.toEqual(grant)
  })

  it('round-trips an api-key credential field by field', async () => {
    const ctx = await stored()
    const store = credentialStoreFrom(ctx.credentials)

    await store.modify('cloudflare', () =>
      Promise.resolve({ type: 'api_key', key: 'sk-live', env: { ACCOUNT_ID: 'acct-1' } }))

    await expect(store.read('cloudflare'))
      .resolves.toEqual({ type: 'api_key', key: 'sk-live', env: { ACCOUNT_ID: 'acct-1' } })
    await expect(ctx.credentials.readRecord(recordKeyFor('cloudflare')))
      .resolves.toEqual({ kind: 'api-key', key: 'sk-live', env: { ACCOUNT_ID: 'acct-1' } })
  })

  it('stores an api-key credential carrying neither a key nor env', async () => {
    const store = credentialStoreFrom((await stored()).credentials)

    await store.modify('bedrock', () => Promise.resolve({ type: 'api_key' }))

    await expect(store.read('bedrock')).resolves.toEqual({ type: 'api_key' })
  })

  it('keeps an OAuth credential verbatim, refresh fields and all', async () => {
    const ctx = await stored()
    const store = credentialStoreFrom(ctx.credentials)
    const granted = { type: 'oauth' as const, access: 'at', refresh: 'rt', expires: 42, accountId: 'acc' }

    await store.modify('openai-codex', () => Promise.resolve(granted))

    await expect(store.read('openai-codex')).resolves.toEqual(granted)
    await expect(ctx.credentials.readRecord(CODEX)).resolves.toEqual({ kind: 'grant', payload: granted })
  })

  it('stores the JSON image of a grant, dropping explicitly-undefined members', async () => {
    const ctx = await stored()
    const store = credentialStoreFrom(ctx.credentials)
    // The github.com Copilot shape: pi-ai sets optional members to explicit
    // undefined, which the strict record validator refuses verbatim.
    const granted = {
      type: 'oauth' as const,
      access: 'at',
      refresh: 'rt',
      expires: 42,
      enterpriseUrl: undefined,
      nested: { keep: 'x', drop: undefined },
      list: ['a', undefined, 'b'],
    }

    await store.modify('github-copilot', () => Promise.resolve(granted))

    await expect(ctx.credentials.readRecord(recordKeyFor('github-copilot'))).resolves.toEqual({
      kind: 'grant',
      payload: {
        type: 'oauth',
        access: 'at',
        refresh: 'rt',
        expires: 42,
        nested: { keep: 'x' },
        list: ['a', null, 'b'],
      },
    })
  })

  it('passes a genuinely unstorable grant value through to the store\'s loud refusal', async () => {
    const ctx = await stored()
    const store = credentialStoreFrom(ctx.credentials)
    // A foreign-prototype member is not the undefined idiom: the image leaves
    // it untouched and the record validator still refuses the write.
    const granted = { type: 'oauth' as const, access: 'at', refresh: 'rt', expires: 42, issued: new Date(0) }

    await expect(store.modify('github-copilot', () => Promise.resolve(granted)))
      .rejects.toThrow(/JSON cannot represent/)
  })

  it('shows the mutation the current credential and leaves it alone when declined', async () => {
    const store = credentialStoreFrom((await stored()).credentials)
    await store.modify('openai-codex', () =>
      Promise.resolve({ type: 'oauth', access: 'first', refresh: 'r', expires: 1 }))
    const seen: unknown[] = []

    const unchanged = await store.modify('openai-codex', (current) => {
      seen.push(current)
      return Promise.resolve(undefined)
    })

    expect(seen).toEqual([{ type: 'oauth', access: 'first', refresh: 'r', expires: 1 }])
    expect(unchanged).toEqual({ type: 'oauth', access: 'first', refresh: 'r', expires: 1 })
  })

  it('lists only the records this adapter family owns', async () => {
    const ctx = await stored()
    const store = credentialStoreFrom(ctx.credentials)
    await store.modify('openai-codex', () =>
      Promise.resolve({ type: 'oauth', access: 'at', refresh: 'rt', expires: 1 }))
    await store.modify('cloudflare', () => Promise.resolve({ type: 'api_key', key: 'k' }))
    // Another plugin's record for a provider name this one also serves: its
    // payload is written in a format pi-ai never agreed to.
    await ctx.credentials.modifyRecord(credentialKey('llm-kimi', 'openai-codex'), () =>
      Promise.resolve({ kind: 'grant', payload: { theirs: true } }))

    await expect(store.list()).resolves.toEqual([
      { providerId: 'openai-codex', type: 'oauth' },
      { providerId: 'cloudflare', type: 'api_key' },
    ])
  })

  it('forgets a credential on delete, and stays quiet when there was none', async () => {
    const store = credentialStoreFrom((await stored()).credentials)
    await store.modify('openai-codex', () =>
      Promise.resolve({ type: 'oauth', access: 'at', refresh: 'rt', expires: 1 }))

    await store.delete('openai-codex')
    await store.delete('openai-codex')

    await expect(store.read('openai-codex')).resolves.toBeUndefined()
  })

  it('reads empty but refuses to write without a credentials service', async () => {
    const store = credentialStoreFrom(undefined)

    await expect(store.read('openai-codex')).resolves.toBeUndefined()
    await expect(store.list()).resolves.toEqual([])
    await expect(store.modify('openai-codex', () => Promise.resolve({ type: 'api_key', key: 'k' })))
      .rejects.toThrow(/mounts no credentials service/)
    await expect(store.delete('openai-codex')).rejects.toThrow(/mounts no credentials service/)
  })

  it('treats a provider id outside the record grammar as holding nothing', async () => {
    const store = credentialStoreFrom((await stored()).credentials)

    // A hand-declared route key is an arbitrary settings dict key, and pi-ai
    // reads it during auth resolution: the answer is "not signed in", never a
    // thrown address error…
    await expect(store.read('My_Proxy')).resolves.toBeUndefined()
    // …nothing can ever be stored under it, so a logout has nothing to remove…
    await expect(store.delete('My_Proxy')).resolves.toBeUndefined()
    // …while a write that cannot land must refuse rather than report success.
    await expect(store.modify('My_Proxy', () => Promise.resolve({ type: 'api_key', key: 'k' })))
      .rejects.toThrow(/cannot address a stored credential record/)
  })
})

describe('pi-ai ambient auth context', () => {
  beforeEach(() => {
    vi.stubEnv('PI_AUTH_AMBIENT', 'from-environment')
  })

  it('answers an environment name from the credential seam first', async () => {
    const ctx = await stored()
    await ctx.credentials.set(credentialRef('PI_AUTH_SEAM'), 'from-seam')

    await expect(authContextFrom(ctx.credentials, ctx.environment).env('PI_AUTH_SEAM')).resolves.toBe('from-seam')
  })

  it('falls back to the launch environment when nothing is stored', async () => {
    const ctx = await stored()
    await expect(authContextFrom(ctx.credentials, ctx.environment).env('PI_AUTH_AMBIENT')).resolves.toBe('from-environment')
  })

  it('answers "not set" for a name no reference could ever address', async () => {
    // pi-ai asks about provider-declared names; one outside the reference
    // grammar has no reference to miss, and must not throw.
    const ctx = await stored()
    await expect(authContextFrom(ctx.credentials, ctx.environment).env('not a var')).resolves.toBeUndefined()
  })

  it('answers about the host filesystem, expanding a leading ~', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pi-home-'))
    dirs.push(dir)
    await writeFile(join(dir, 'creds'), 'x')
    // Both spellings of "home": os.homedir() reads HOME on POSIX and
    // USERPROFILE on Windows, and the expansion under test goes through it.
    vi.stubEnv('HOME', dir)
    vi.stubEnv('USERPROFILE', dir)
    const ctx = await stored()
    const context = authContextFrom(ctx.credentials, ctx.environment)

    await expect(context.fileExists('~/creds')).resolves.toBe(true)
    await expect(context.fileExists('~/missing')).resolves.toBe(false)
    await expect(context.fileExists(join(dir, 'creds'))).resolves.toBe(true)
    await expect(context.fileExists('~')).resolves.toBe(true)
  })
})
