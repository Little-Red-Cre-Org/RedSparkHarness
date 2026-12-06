import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { attachForegroundSpill, rememberForegroundRender } from '../src/collector-spill.ts'
import type { ShellRunResult } from '../src/types.ts'

function result(spill: string, full: string): ShellRunResult & { kind: 'foreground' } {
  return {
    kind: 'foreground', exitCode: 17, signal: null, timedOut: false, aborted: false, timeoutMs: 1000,
    stdout: { text: full.slice(-64_000), truncated: true, spillPath: spill },
    stderr: { text: '', truncated: false },
  }
}


function own(canonical: object, text: string, suffix = '[exit code: 17]', lossNotice = ''): void {
  rememberForegroundRender(canonical, { text, suffix, lossNotice })
}

describe('foreground collector attachment', () => {
  it('streams the collector file and keeps a bounded preview after a wrapped call', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, `dsh-subprocess-${process.pid}-1-abcdefabcdef-stdout.log`)
    const full = `OPEN\n${'x'.repeat(90_030)}\nCLOSE\n`
    writeFileSync(spill, full)
    const canonical = result(spill, full)
    const rendered = `${canonical.stdout.text}\n[output truncated; full output: ${spill}]\n[exit code: 17]`
    own(canonical, rendered)
    const chunks: Uint8Array[] = []
    const selected = { isError: false, content: [{ type: 'text', text: rendered }], value: { replaced: true } }
    const wrappedCall = { signal: new AbortController().signal }
    const output = await attachForegroundSpill(canonical, selected, 8192, (input) => {
      expect(wrappedCall.signal.aborted).toBe(false)
      return (async () => {
        for await (const chunk of input.data) chunks.push(chunk)
        return { attachmentId: 'sha256:full' }
      })()
    }, wrappedCall.signal, 'bash.txt')
    const saved = Buffer.concat(chunks).toString('utf8')
    expect(saved.startsWith('OPEN\n')).toBe(true)
    expect(saved).toContain('\nCLOSE\n')
    expect(saved.endsWith('[exit code: 17]')).toBe(true)
    expect(saved).not.toContain(spill)
    const preview = output.content[0]?.text ?? ''
    expect(preview.startsWith('OPEN')).toBe(true)
    expect(preview.endsWith('[exit code: 17]')).toBe(true)
    expect(Buffer.byteLength(preview, 'utf8')).toBeLessThanOrEqual(8192)
    expect(preview).not.toContain(spill)
    expect(output.content[1]).toEqual({ type: 'file', attachment: { attachmentId: 'sha256:full' } })
    expect(output.value).toEqual({ replaced: true })
  })

  it('keeps a policy correction that merely mentions the truncation marker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, `dsh-subprocess-${process.pid}-2-abcdefabcdef-stdout.log`)
    writeFileSync(spill, 'OPEN\nCLOSE\n')
    const canonical = result(spill, 'OPEN\nCLOSE\n')
    const selected = { isError: false, content: [{ type: 'text', text: 'corrected [output truncated; full output: hidden]' }] }
    let saved = false
    own(canonical, 'different render')
    const output = await attachForegroundSpill(canonical, selected, 8192, () => {
      saved = true
      return Promise.resolve({ attachmentId: 'sha256:no' })
    }, new AbortController().signal, 'bash.txt')
    expect(saved).toBe(false)
    expect(output).toBe(selected)
  })

  it('streams the canonical spill path even when its name is not a fixed pattern', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shell-owned-'))
    const spill = join(dir, 'stdout.log')
    const full = 'OPEN\nCLOSE\n'
    writeFileSync(spill, full)
    const canonical = result(spill, full)
    const rendered = `${canonical.stdout.text}\n[output truncated; full output: ${spill}]\n[exit code: 17]`
    own(canonical, rendered)
    let saved = ''
    await attachForegroundSpill(canonical, { isError: false, content: [{ type: 'text', text: rendered }] },
      8192, async (input) => {
        const chunks: Uint8Array[] = []
        for await (const chunk of input.data) chunks.push(chunk)
        saved = Buffer.concat(chunks).toString('utf8')
        return { attachmentId: 'sha256:owned' }
      }, new AbortController().signal, 'bash.txt')
    expect(saved.startsWith('OPEN\n')).toBe(true)
  })

  it('does not treat a spill notice as permission to restore removed text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, 'stdout.log')
    writeFileSync(spill, 'OPEN\nSECRET\nCLOSE\n')
    const canonical = result(spill, 'OPEN\nSECRET\nCLOSE\n')
    const rendered = `${canonical.stdout.text}\n[output truncated; full output: ${spill}]\n[exit code: 17]`
    own(canonical, rendered)
    const selected = { isError: false, content: [{ type: 'text', text: 'redacted\n Full formatted result stored at: /tmp/hidden' }] }
    let saved = false
    const output = await attachForegroundSpill(canonical, selected, 8192, () => {
      saved = true
      return Promise.resolve({ attachmentId: 'sha256:no' })
    }, new AbortController().signal, 'bash.txt')
    expect(saved).toBe(false)
    expect(output).toBe(selected)
  })

  it('keeps the previous presentation when a truncated stream has no spill', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, 'stdout.log')
    const full = 'OPEN\nCLOSE\n'
    writeFileSync(spill, full)
    const canonical = result(spill, full)
    canonical.stderr = { text: 'partial', truncated: true }
    const rendered = 'truncated render'
    own(canonical, rendered)
    let saved = false
    const selected = { isError: false, content: [{ type: 'text', text: rendered }] }
    const output = await attachForegroundSpill(canonical, selected, 512, () => {
      saved = true
      return Promise.resolve({ attachmentId: 'sha256:no' })
    }, new AbortController().signal, 'bash.txt')
    expect(saved).toBe(false)
    expect(output).toBe(selected)
  })

  it('fits the preview, including the exit marker, inside the caller cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, 'stdout.log')
    const full = `OPEN\n${'x'.repeat(90030)}\nCLOSE\n`
    writeFileSync(spill, full)
    const canonical = result(spill, full)
    const rendered = 'rendered tail'
    own(canonical, rendered)
    const chunks: Uint8Array[] = []
    const output = await attachForegroundSpill(canonical, { isError: false, content: [{ type: 'text', text: rendered }] },
      512, async (input) => {
        for await (const chunk of input.data) chunks.push(chunk)
        return { attachmentId: 'sha256:capped' }
      }, new AbortController().signal, 'bash.txt')
    const preview = output.content[0]?.text ?? ''
    expect(Buffer.byteLength(preview, 'utf8')).toBeLessThanOrEqual(512)
    expect(preview.endsWith('[exit code: 17]')).toBe(true)
    expect(Buffer.concat(chunks).toString('utf8').startsWith('OPEN\n')).toBe(true)
  })

  it('does not authorize a cloned canonical object', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, 'stdout.log')
    writeFileSync(spill, 'OPEN\nSECRET\nCLOSE\n')
    const canonical = result(spill, 'OPEN\nSECRET\nCLOSE\n')
    const rendered = `${canonical.stdout.text}\n[exit code: 17]`
    own(canonical, rendered)
    const copy = structuredClone(canonical)
    let saved = false
    const selected = { isError: false, content: [{ type: 'text', text: rendered }] }
    const output = await attachForegroundSpill(copy, selected, 8192, () => {
      saved = true
      return Promise.resolve({ attachmentId: 'sha256:clone' })
    }, new AbortController().signal, 'bash.txt')
    expect(saved).toBe(false)
    expect(output).toBe(selected)
  })

  it('publishes the recorded suffix instead of reconstructing one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const spill = join(dir, 'stdout.log')
    writeFileSync(spill, 'OPEN\nCLOSE\n')
    const canonical = result(spill, 'OPEN\nCLOSE\n')
    canonical.exitCode = null
    const suffix = '[sandbox: file access denied under read-only mode]\n'
      + '[sandbox: escalation available — retry this exact command once with sandbox_permissions '
      + '(the narrowest wider mode that suffices) + justification; the approval prompt asks the user]\n'
      + '[exit code: null]'
    const rendered = `tail\n${suffix}`
    own(canonical, rendered, suffix)
    const chunks: Uint8Array[] = []
    const output = await attachForegroundSpill(canonical, { isError: false, content: [{ type: 'text', text: rendered }] },
      512, async (input) => {
        for await (const chunk of input.data) chunks.push(chunk)
        return { attachmentId: 'sha256:suffix' }
      }, new AbortController().signal, 'bash.txt')
    const saved = Buffer.concat(chunks).toString('utf8')
    expect(saved.endsWith(suffix)).toBe(true)
    const preview = output.content[0]?.text ?? ''
    expect(preview).toContain('escalation available')
    expect(Buffer.byteLength(preview, 'utf8')).toBeLessThanOrEqual(512)
  })
})
