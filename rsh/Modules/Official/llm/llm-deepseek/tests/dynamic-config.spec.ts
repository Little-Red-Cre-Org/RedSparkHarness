/** Native installation replacement, request credential lookup, and local image admission. */

import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalAttachmentBackend } from '@redspark/rsh-attachment-local/backend'
import { NativeLocalAttachmentStore } from '@redspark/rsh-attachment-local/native'
import { credentialRef } from '@redspark/rsh-credentials/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { createUserMessage, INVALID_CREDENTIAL_CODE } from '@redspark/rsh-llm/native'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'
import { nativeDeepSeekFixture } from './native-fixture.ts'

const KEY_REF = credentialRef('DEEPSEEK_API_KEY')
const PROVIDER = 'deepseek-official'
const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  await closeMockServers()
})

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rsh-native-deepseek-config-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function boot(...args: Parameters<typeof nativeDeepSeekFixture>) {
  const fixture = await nativeDeepSeekFixture(...args)
  cleanup.push(fixture.close)
  return fixture
}

function prompt(fixture: Awaited<ReturnType<typeof nativeDeepSeekFixture>>) {
  return assemble(fixture.current.model, { model: 'deepseek-v4-flash', messages: [] })
}

describe('Native DeepSeek Provider configuration', () => {
  it('routes the next request through the replacement endpoint with the rotated credential', async () => {
    const dir = await home()
    await writeFile(join(dir, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: first-key\n', { mode: 0o600 })
    const first = await mockServer([{ kind: 'sse', events: textEvents }])
    const second = await mockServer([{ kind: 'sse', events: textEvents }])
    const fixture = await boot({ home: dir, config: { baseURL: first.url } })

    await prompt(fixture)
    expect(first.headers[0]?.authorization).toBe('Bearer first-key')
    const prior = fixture.current
    await prior.credentials.set(KEY_REF, 'second-key')
    await fixture.replace({ baseURL: second.url })

    expect(fixture.current.credentials).toBe(prior.credentials)
    expect(() => prior.directory.providers()).toThrow()
    await prompt(fixture)
    expect(first.requests).toHaveLength(1)
    expect(second.headers[0]?.authorization).toBe('Bearer second-key')
  })

  it('starts keyless and serves the next request once a key is stored', async () => {
    const dir = await home()
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const fixture = await boot({ home: dir, config: { baseURL: server.url } })

    await expect(prompt(fixture)).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
    await expect(access(join(dir, '.anonymous-user-id'))).rejects.toMatchObject({ code: 'ENOENT' })
    await fixture.current.credentials.set(KEY_REF, 'stored-fixture-key')
    await prompt(fixture)
    expect(server.headers[0]?.authorization).toBe('Bearer stored-fixture-key')
    await expect(access(join(dir, '.anonymous-user-id'))).resolves.toBeUndefined()
  })

  it('rejects a credential the request headers cannot carry without including its bytes', async () => {
    const fixture = await boot({ home: await home(), config: { baseURL: 'http://127.0.0.1:1' } })
    const credential = 'fixture-\u{1F600}-suffix'
    await fixture.current.credentials.set(KEY_REF, credential)

    await expect(prompt(fixture)).rejects.toMatchObject({
      code: INVALID_CREDENTIAL_CODE,
      message: expect.not.stringContaining('fixture-') as unknown,
    })
  })

  it('selects new model capabilities and retry settings after replacement', async () => {
    const fixture = await boot({ home: await home() })
    const initial = fixture.current
    const signal = new AbortController().signal
    expect((await initial.directory.catalog({ provider: PROVIDER, model: 'deepseek-v4-flash' }, signal)).groups[0]?.models)
      .toHaveLength(4)

    await fixture.replace({
      models: [{ id: 'custom-vision', name: 'Profile model', inputModalities: ['text', 'image'] }],
      retryPolicy: { mode: 'always', backoff: { initialDelayMs: 25, maxDelayMs: 100, jitterRatio: 0.2 } },
    })
    expect(() => initial.directory.providers()).toThrow()
    const { model, directory } = fixture.current
    expect(directory.providers()).toEqual([{ id: PROVIDER, name: 'DeepSeek' }])
    await expect(directory.resolve(PROVIDER, 'custom-vision', signal))
      .resolves.toMatchObject({ name: 'Profile model', inputModalities: ['text', 'image'] })
    expect(model.retryPolicy?.(PROVIDER)).toEqual({
      mode: 'always', initialDelayMs: 25, maxDelayMs: 100, jitterRatio: 0.2,
    })
  })

  it('keeps the live installation when a proposed config changes the route but fails validation', async () => {
    const good = await mockServer([{ kind: 'sse', events: textEvents }])
    const rejected = await mockServer([])
    const fixture = await boot({
      home: await home(), config: { baseURL: good.url }, environment: { DEEPSEEK_API_KEY: 'launch-fixture' },
    })
    const prior = fixture.current
    await expect(async () => fixture.replace({
      baseURL: rejected.url, apiKeyEnv: 'OTHER_API_KEY', models: [{ id: 'dup' }, { id: 'dup' }],
    })).rejects.toThrow('duplicate catalog model')
    expect(fixture.current).toBe(prior)
    await prompt(fixture)
    expect(rejected.requests).toHaveLength(0)
    expect(good.headers[0]?.authorization).toBe('Bearer launch-fixture')
  })

  it('applies replacement image limits while retaining the mounted attachment store', async () => {
    const dir = await home()
    const store = new NativeLocalAttachmentStore(new LocalAttachmentBackend({ rshHome: dir }))
    cleanup.push(() => store.close())
    const ref = await store.saveImage({
      data: await readFile(new URL('./fixtures/red.png', import.meta.url)), mediaType: 'image/png',
    })
    const attachmentPlugin: NativePlugin = {
      name: 'fixture-attachment-store', apiVersion: 1, targets: ['host'],
      requires: [], provides: ['attachments'],
      resolve: () => (context) =>{  context.provide('attachments', store) },
    }
    const server = await mockServer([{ kind: 'sse', events: textEvents }, { kind: 'sse', events: textEvents }])
    const fixture = await boot({
      home: dir,
      config: { baseURL: server.url },
      environment: { DEEPSEEK_API_KEY: 'test-key' },
      providers: [{ plugin: attachmentPlugin }, { plugin: localFilesystemPlugin, config: { cwd: dir } }],
    })
    const messages = [createUserMessage({
      content: [{ type: 'image', attachment: ref }, { type: 'image', attachment: ref }],
      source: { kind: 'plugin', plugin: 'test' },
    })]

    await assemble(fixture.current.model, { model: 'deepseek-flash', messages })
    await fixture.replace({
      baseURL: server.url, maxRequestFilesBytes: ref.bytes * 2 - 1, imageOffloadByteQuantum: 1,
    })
    await assemble(fixture.current.model, { model: 'deepseek-flash', messages })

    const content = (index: number): string => {
      const request = server.requests[index] as { messages: Array<{ content: unknown }> }
      const content = request.messages[0]?.content
      if (content === undefined) throw new Error('fixture request did not carry message content')
      return JSON.stringify(content)
    }
    expect(content(0).match(/"type":"file"/g)).toHaveLength(2)
    expect(content(1)).toContain('[image omitted to fit request image limits')
    expect(content(1)).toContain(store.imageHostPath(ref))
    expect(content(1).match(/"type":"file"/g)).toHaveLength(1)
  })
})
