/**
 * The Native spill policy.
 *
 * The composition test proves the row loads; this file proves the decision it
 * makes, because a policy that registers and never spills is indistinguishable
 * from one that truncates until a result is actually oversized.
 */
import { describe, expect, it, vi } from 'vitest'
import { plugin } from '../src/native.ts'

/** A Native scope stub: the policy only passes it through to the registry. */
const SCOPE = {} as never

/**
 * Install the policy against a recording tool registry.
 * @param config - provider configuration.
 * @param store - spill store the policy may resolve, or undefined to compose none.
 * @returns what the policy registered, and the store's calls.
 */
interface SpillStoreStub {
  saveText(input: unknown, signal: AbortSignal): Promise<unknown>
}

/** The two policy shapes the registry accepts, captured for direct invocation. */
type ResultPolicy = (call: unknown, original: unknown, next: () => Promise<unknown>) => Promise<unknown>
type LogPolicy = (call: unknown, original: unknown, next: () => Promise<unknown>, signal: AbortSignal) => Promise<unknown>

function install(
  config: { maxInlineBytes?: number; toolInlineBytes?: Record<string, number> },
  store: SpillStoreStub | undefined,
  attachments?: { saveFile(input: { data: Uint8Array; name?: string }): Promise<{ attachmentId: string; name: string; bytes: number }> },
) {
  const registered: { result?: ResultPolicy; log?: LogPolicy } = {}
  const owned: (() => Promise<void>)[] = []
  const context = {
    scope: SCOPE,
    require: (name: string) => name === 'tools' ? {
      postResult: (policy: ResultPolicy) => { registered.result = policy; return async () => {} },
      postPtcDispatchLog: (policy: LogPolicy) => { registered.log = policy; return async () => {} },
    } : undefined,
    optional: (name: string) => name === 'spillStore' ? store : name === 'attachments' ? attachments : undefined,
    own: (disposer: () => Promise<void>) => { owned.push(disposer) },
  }
  const resolved = plugin.resolve(config) as unknown as (ctx: unknown) => void
  resolved(context)
  return { registered, owned }
}

const oversized = (bytes: number): string => 'x'.repeat(bytes)

describe('spill policy registration', () => {
  it('registers nothing when the cap is omitted', () => {
    const { registered } = install({}, undefined)
    expect(registered.result).toBeUndefined()
    expect(registered.log).toBeUndefined()
  })

  it('refuses a cap that would throw inside every oversized call', () => {
    // Load-time failure, not per-call: a fractional cap reaches the retainer's
    // budget assertion, which would turn successful calls into errors.
    expect(() => install({ maxInlineBytes: 1.5 }, undefined)).toThrow('non-negative integer')
    expect(() => install({ maxInlineBytes: -1 }, undefined)).toThrow('non-negative integer')
    expect(() => install({ maxInlineBytes: 100, toolInlineBytes: { bash: 101 } }, undefined)).toThrow('maxInlineBytes')
    expect(() => install({ toolInlineBytes: { bash: 10 } }, undefined)).toThrow('requires maxInlineBytes')
  })

  it('uses a lower cap for a named shell and leaves the canonical value intact', async () => {
    const call = (name: string) => ({
      name, callId: 'call-1', session: { header: { id: 'session-1' } }, signal: new AbortController().signal,
    })
    const saveText = vi.fn(async () => ({ locator: '/tmp/dsh-spill/bash.txt', retrievalHint: 'Use read with offset/limit, or grep this path to search within it.' }))
    const file = { attachmentId: 'sha256:abcdef01', name: 'bash.txt', bytes: 800 }
    const saveFile = vi.fn(async (input: { data: Uint8Array; name?: string }) => {
      expect(Buffer.from(input.data).toString('utf8')).toBe(oversized(800))
      expect(input.name).toBe('bash.txt')
      return file
    })
    const { registered } = install({ maxInlineBytes: 2000, toolInlineBytes: { bash: 400, pwsh: 400 } }, { saveText }, { saveFile })
    const full = oversized(800)
    const original = { kind: 'accept', content: [{ type: 'text', text: full }], value: { stdout: full, exitCode: 17 } }
    const spilled = await registered.result!(call('bash'), original, async () => original) as {
      content: ({ type: string; text?: string; attachment?: typeof file })[]
      value: { stdout: string; exitCode: number }
    }
    expect(spilled.value).toEqual({ stdout: full, exitCode: 17 })
    const preview = spilled.content.find(block => block.type === 'text')
    expect(Buffer.byteLength(preview?.text ?? '', 'utf8')).toBeLessThanOrEqual(400)
    expect(spilled.content).toContainEqual({ type: 'file', attachment: file })
    expect(saveText).not.toHaveBeenCalled()
    const kept = await registered.result!(call('grep'), original, async () => original)
    expect(kept).toBe(original)

    const exact = oversized(400)
    const exactOriginal = { kind: 'accept', content: [{ type: 'text', text: exact }], value: { stdout: exact, exitCode: 17 } }
    const exactOut = await registered.result!(call('bash'), exactOriginal, async () => exactOriginal)
    expect(exactOut).toBe(exactOriginal)
    expect(saveFile).toHaveBeenCalledTimes(1)
  })

  it('keeps the general cap when the admitted file cannot be saved', async () => {
    const call = (name: string) => ({
      name, callId: 'call-1', session: { header: { id: 'session-1' } }, signal: new AbortController().signal,
    })
    const withinGeneral = oversized(800)
    const withinOriginal = { kind: 'accept', content: [{ type: 'text', text: withinGeneral }], value: { stdout: withinGeneral, exitCode: 17 } }
    const failedFile = vi.fn(async () => { throw new Error('attachment unavailable') })
    const failedSave = vi.fn()
    const failed = install({ maxInlineBytes: 2000, toolInlineBytes: { bash: 400 } }, { saveText: failedSave }, { saveFile: failedFile })
    const kept = await failed.registered.result!(call('bash'), withinOriginal, async () => withinOriginal)
    expect(kept).toBe(withinOriginal)
    expect(failedSave).not.toHaveBeenCalled()

    const missingSave = vi.fn()
    const missing = install({ maxInlineBytes: 2000, toolInlineBytes: { bash: 400 } }, { saveText: missingSave })
    const missingOut = await missing.registered.result!(call('bash'), withinOriginal, async () => withinOriginal)
    expect(missingOut).toBe(withinOriginal)
    expect(missingSave).not.toHaveBeenCalled()

    const overSave = vi.fn(async () => ({ locator: '/tmp/dsh-spill/bash.txt', retrievalHint: 'Use read with offset/limit.' }))
    const over = install({ maxInlineBytes: 2000, toolInlineBytes: { bash: 400 } }, { saveText: overSave })
    const huge = oversized(5000)
    const hugeOriginal = { kind: 'accept', content: [{ type: 'text', text: huge }], value: { stdout: huge, exitCode: 17 } }
    const spilled = await over.registered.result!(call('bash'), hugeOriginal, async () => hugeOriginal) as {
      content: { type: string; text?: string }[]
      value: { stdout: string; exitCode: number }
    }
    expect(spilled.value).toEqual({ stdout: huge, exitCode: 17 })
    expect(spilled.content.map(block => block.type)).toEqual(['text'])
    const text = spilled.content[0]?.text ?? ''
    const bytes = Buffer.byteLength(text, 'utf8')
    expect(bytes).toBeLessThanOrEqual(2000)
    expect(bytes).toBeGreaterThan(400)
    expect(text).toContain('Full formatted result stored at:')
    expect(overSave).toHaveBeenCalledTimes(1)
  })

  it('skips a collector tail file and still applies the general cap', async () => {
    const call = (name: string) => ({
      name, callId: 'call-1', session: { header: { id: 'session-1' } }, signal: new AbortController().signal,
    })
    const saveFile = vi.fn(async () => ({ attachmentId: 'sha256:tail', name: 'bash.txt', bytes: 1 }))
    const saveText = vi.fn(async () => ({ locator: '/tmp/dsh-spill/bash.txt', retrievalHint: 'Use read with offset/limit.' }))
    const { registered } = install({ maxInlineBytes: 2000, toolInlineBytes: { bash: 400, pwsh: 400 } }, { saveText }, { saveFile })
    const within = oversized(800)
    const withinOriginal = {
      kind: 'accept', content: [{ type: 'text', text: within }],
      value: {
        kind: 'foreground', exitCode: 17,
        stdout: { text: within.slice(-64_000), truncated: true, spillPath: '/owned/stdout.log' },
        stderr: { text: '', truncated: false },
      },
    }
    for (const name of ['bash', 'pwsh']) {
      const kept = await registered.result!(call(name), withinOriginal, async () => withinOriginal)
      expect(kept).toBe(withinOriginal)
    }
    const huge = oversized(5000)
    const hugeOriginal = {
      kind: 'accept', content: [{ type: 'text', text: huge }],
      value: {
        kind: 'foreground', exitCode: 17,
        stdout: { text: huge.slice(-64_000), truncated: true, spillPath: '/owned/stdout.log' },
        stderr: { text: '', truncated: false },
      },
    }
    const spilled = await registered.result!(call('bash'), hugeOriginal, async () => hugeOriginal) as {
      content: { type: string; text?: string }[]
    }
    expect(saveFile).not.toHaveBeenCalled()
    expect(saveText).toHaveBeenCalledTimes(1)
    const spilledText = spilled.content[0]?.text ?? ''
    expect(Buffer.byteLength(spilledText, 'utf8')).toBeLessThanOrEqual(2000)
    expect(spilledText).toContain('Full formatted result stored at:')
  })
})

describe('the model-facing arm', () => {
  const call = (name: string, parent?: unknown) => ({
    name, callId: 'call-1', parent, session: { header: { id: 'session-1' } }, signal: new AbortController().signal,
  })
  const accept = (content: { type: string; text: string }[]) => ({ kind: 'accept', content })

  it('keeps a result within the cap untouched', async () => {
    const { registered } = install({ maxInlineBytes: 100 }, undefined)
    const original = accept([{ type: 'text', text: 'short' }])
    const out = await registered.result!(call('bash'), original, async () => original)
    expect(out).toBe(original)
  })

  it('spills an oversized plain-text result and keeps the projection within the cap', async () => {
    const saveText = vi.fn(async () => ({ locator: '/spill/bash.txt', retrievalHint: 'Read it with the read tool' }))
    const { registered } = install({ maxInlineBytes: 200 }, { saveText })
    const original = accept([{ type: 'text', text: oversized(1000) }])
    const out = await registered.result!(call('bash'), original, async () => original) as { content: { text: string }[] }
    expect(saveText).toHaveBeenCalledTimes(1)
    const text = out.content.map(block => block.text).join('')
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(200)
    expect(text).toContain('/spill/bash.txt')
  })

  it('leaves a nested call to the log arm', async () => {
    const saveText = vi.fn()
    const { registered } = install({ maxInlineBytes: 100 }, { saveText })
    const original = accept([{ type: 'text', text: oversized(1000) }])
    const out = await registered.result!(call('bash', {}), original, async () => original)
    expect(out).toBe(original)
    expect(saveText).not.toHaveBeenCalled()
  })

  it('skips read, which would otherwise spill over and over', async () => {
    const saveText = vi.fn()
    const { registered } = install({ maxInlineBytes: 100 }, { saveText })
    const original = accept([{ type: 'text', text: oversized(1000) }])
    const out = await registered.result!(call('read'), original, async () => original)
    expect(out).toBe(original)
    expect(saveText).not.toHaveBeenCalled()
  })

  it('keeps the content when the store fails', async () => {
    const saveText = vi.fn(async () => { throw new Error('ENOSPC') })
    const { registered } = install({ maxInlineBytes: 100 }, { saveText })
    const original = accept([{ type: 'text', text: oversized(1000) }])
    const out = await registered.result!(call('bash'), original, async () => original)
    expect(out).toBe(original)
  })

  it('keeps the content when no store is composed', async () => {
    const { registered } = install({ maxInlineBytes: 100 }, undefined)
    const original = accept([{ type: 'text', text: oversized(1000) }])
    const out = await registered.result!(call('bash'), original, async () => original)
    expect(out).toBe(original)
  })

  it('keeps the content when the notice alone would exceed the cap', async () => {
    const saveText = vi.fn(async () => ({
      locator: '/' + 'x'.repeat(500) + '/spill.txt', retrievalHint: 'y'.repeat(500),
    }))
    const { registered } = install({ maxInlineBytes: 100 }, { saveText })
    const original = accept([{ type: 'text', text: oversized(1000) }])
    const out = await registered.result!(call('bash'), original, async () => original)
    expect(out).toBe(original)
  })

  it('leaves a result carrying a non-text block alone', async () => {
    const saveText = vi.fn()
    const { registered } = install({ maxInlineBytes: 100 }, { saveText })
    const original = accept([{ type: 'text', text: oversized(1000) }, { type: 'image', text: '' }])
    const out = await registered.result!(call('bash'), original, async () => original)
    expect(out).toBe(original)
    expect(saveText).not.toHaveBeenCalled()
  })
})

describe('the dispatch-log arm', () => {
  const call = { name: 'bash', callId: 'call-2', session: { header: { id: 'session-1' } } }
  const log = (text: string) => ({ content: [{ type: 'text', text }], isError: false })

  it('bounds an oversized log copy, including read sub-calls', async () => {
    const saveText = vi.fn(async () => ({ locator: '/spill/read.txt', retrievalHint: 'read it' }))
    const { registered } = install({ maxInlineBytes: 200 }, { saveText })
    const out = await registered.log!(
      call, undefined, async () => log(oversized(1000)), new AbortController().signal,
    ) as { isError: boolean; content: { text: string }[] }
    expect(saveText).toHaveBeenCalledTimes(1)
    expect(Buffer.byteLength(out.content[0]!.text, 'utf8')).toBeLessThanOrEqual(200)
    // The error status is the log's business, not the policy's.
    expect(out.isError).toBe(false)
  })

  it('keeps a log copy within the cap', async () => {
    const saveText = vi.fn()
    const { registered } = install({ maxInlineBytes: 200 }, { saveText })
    const original = log('short')
    const out = await registered.log!(call, undefined, async () => original, new AbortController().signal)
    expect(out).toBe(original)
    expect(saveText).not.toHaveBeenCalled()
  })

  it('keeps a named shell log on the general cap', async () => {
    const saveText = vi.fn(async () => ({ locator: '/spill/bash.txt', retrievalHint: 'read it' }))
    const { registered } = install({ maxInlineBytes: 2000, toolInlineBytes: { bash: 400 } }, { saveText })
    const within = log(oversized(800))
    const kept = await registered.log!(call, undefined, async () => within, new AbortController().signal)
    expect(kept).toBe(within)
    expect(saveText).not.toHaveBeenCalled()
    const out = await registered.log!(
      call, undefined, async () => log(oversized(5000)), new AbortController().signal,
    ) as { content: { text: string }[] }
    const bytes = Buffer.byteLength(out.content[0]!.text, 'utf8')
    expect(bytes).toBeLessThanOrEqual(2000)
    expect(bytes).toBeGreaterThan(400)
    expect(saveText).toHaveBeenCalledTimes(1)
  })
})
