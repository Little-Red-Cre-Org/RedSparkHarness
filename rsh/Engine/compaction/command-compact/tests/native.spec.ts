/** Native `/compact` installation and shared result presentation. */
import { describe, expect, it } from 'vitest'
import { CommandId } from '@redspark/rsh-commands/brand'
import { ManualCompactionError, CompactionId } from '@redspark/rsh-compaction/native'
import { SessionSeq } from '@redspark/rsh-session/native'
import { executeCompact } from '../src/common.ts'
import { plugin } from '../src/native.ts'

const invocation = (rawInput = '') => ({ commandId: CommandId('command-1'), rawInput, signal: new AbortController().signal })

describe('native /compact', () => {
  it('requires the command service and the selected compaction Provider', () => {
    expect(plugin).toMatchObject({ targets: ['host'], requires: ['commands', 'compaction'], provides: [] })
    expect(() => plugin.resolve({ verbose: true })).toThrow(/empty object/)
  })

  it('forwards the command identity and reports the committed span', async () => {
    const result = await executeCompact(invocation(), async (_signal, sourceCommandId) => {
      expect(sourceCommandId).toBe('command-1')
      return { compactionId: CompactionId('compaction-1'), sourceCommandId, startSeq: SessionSeq(4), summarySeq: SessionSeq(5),
        endSeq: SessionSeq(7), summary: [], shadowedRange: { start: SessionSeq(1), end: SessionSeq(3) },
        shadowedSeqs: [SessionSeq(1), SessionSeq(2), SessionSeq(3)], shadowedTokenCount: 420 }
    })
    expect(result).toEqual({ kind: 'success', text: 'Compacted 3 history items (~420 tokens).', sourceEventSeq: 5 })
  })

  it('maps expected backend failures to human outcomes', async () => {
    expect(await executeCompact(invocation('now'), () => { throw new Error('unreachable') }))
      .toEqual({ kind: 'error', text: 'Usage: /compact (no arguments)' })
    expect(await executeCompact(invocation(), () => Promise.resolve(null)))
      .toEqual({ kind: 'success', text: 'No compactable history yet.' })
    const busy = await executeCompact(invocation(), () => Promise.reject(new ManualCompactionError('busy', 'open turn')))
    expect(busy).toMatchObject({ kind: 'error', text: expect.stringContaining('not idle') as string })
    await expect(executeCompact(invocation(), () => Promise.reject(new Error('backend defect')))).rejects.toThrow('backend defect')
  })

  it.each([
    ['cancelled', 'Compaction cancelled.'],
    ['changed', 'history selected for compaction changed'],
    ['summary', 'could not produce a useful summary'],
    ['commit', 'did not finish cleanly'],
    ['persistence', 'session could not be saved'],
  ] as const)('maps a %s error without passing backend diagnostics to the command UI', async (code, text) => {
    const result = await executeCompact(invocation(), async () => { throw new ManualCompactionError(code, 'backend detail') })
    expect(result).toMatchObject({ kind: 'error', text: expect.stringContaining(text) as string })
    expect(result.text).not.toContain('backend detail')
  })

})
