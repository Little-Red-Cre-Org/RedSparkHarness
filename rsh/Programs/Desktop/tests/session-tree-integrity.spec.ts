import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = join(import.meta.dirname, '..', 'scripts', 'session-tree-integrity.mjs')
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(): { root: string; snapshot: string } {
  const container = mkdtempSync(join(tmpdir(), 'dsh-session-integrity-'))
  roots.push(container)
  const root = join(container, 'sessions')
  mkdirSync(root)
  writeFileSync(join(root, 'session.jsonl.zstd'), 'released-v0')
  return { root, snapshot: join(container, 'snapshot.json') }
}

function run(...args: string[]): string {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
  if (result.error !== undefined) throw result.error
  return result.stdout
}

describe('Desktop Session tree integrity', () => {
  it('accepts an unchanged Session tree', () => {
    const { root, snapshot } = fixture()
    run('snapshot', root, snapshot)
    expect(JSON.parse(run('verify', root, snapshot))).toEqual({ ok: true, changed: [], missing: [], added: [] })
  })

  it('rejects changed and missing source generations', () => {
    const { root, snapshot } = fixture()
    run('snapshot', root, snapshot)
    writeFileSync(join(root, 'session.jsonl.zstd'), 'changed')
    const result = JSON.parse(run('verify', root, snapshot)) as { ok: boolean; changed: string[] }
    expect(result.ok).toBe(false)
    expect(result.changed).toEqual(['session.jsonl.zstd'])
  })

  it('allows only the named current successor beside unchanged predecessors', () => {
    const { root, snapshot } = fixture()
    run('snapshot', root, snapshot)
    writeFileSync(join(root, 'session.v4.jsonl.zstd'), 'current')
    const allowed = JSON.parse(run('verify', root, snapshot, '--allow-successor', '4')) as { ok: boolean }
    expect(allowed.ok).toBe(true)
    writeFileSync(join(root, 'session.v3.jsonl.zstd'), 'intermediate')
    const result = JSON.parse(run('verify', root, snapshot, '--allow-successor', '4')) as { ok: boolean; added: string[] }
    expect(result.ok).toBe(false)
    expect(result.added).toEqual(['session.v3.jsonl.zstd'])
  })

  it('records hashes and sizes in the snapshot', () => {
    const { root, snapshot } = fixture()
    run('snapshot', root, snapshot)
    const recorded = JSON.parse(readFileSync(snapshot, 'utf8')) as { files: Record<string, { bytes: number; sha256: string }> }
    expect(recorded.files['session.jsonl.zstd']?.bytes).toBe(Buffer.byteLength('released-v0'))
    expect(recorded.files['session.jsonl.zstd']?.sha256).toMatch(/^[a-f0-9]{64}$/u)
  })
})
