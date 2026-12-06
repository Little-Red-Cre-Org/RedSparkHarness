/** Exit-marker parsing for a shell preview that is only the status line. */
import { describe, expect, it } from 'vitest'
import type { ToolCallBlock } from '../src/client/tool/models/tool-call-model.ts'
import { terminalCardModel } from '../src/client/tool/models/terminal-card-model.ts'

function settled(output: string): ToolCallBlock {
  return {
    kind: 'tool-result',
    seq: 1,
    time: 0,
    callId: 'call-1',
    call: { name: 'bash', argsRaw: JSON.stringify({ command: 'true', description: 'Check status' }) },
    callTime: 0,
    content: [{ type: 'text', text: output }],
    isError: false,
    subCalls: [],
  }
}

describe('terminal exit marker', () => {
  it('reads an exit marker that is the entire preview', () => {
    expect(terminalCardModel(settled('[exit code: 17]'))?.card).toMatchObject({
      output: '',
      exitCode: 17,
      running: false,
    })
  })

  it('still reads an exit marker after output', () => {
    expect(terminalCardModel(settled('tail\n[exit code: 17]'))?.card).toMatchObject({
      output: 'tail',
      exitCode: 17,
    })
  })

  it('does not treat an exit marker glued to output as status', () => {
    expect(terminalCardModel(settled('tail[exit code: 17]'))?.card.exitCode).toBe(0)
  })

  it('reads a signal marker that is the entire preview', () => {
    expect(terminalCardModel(settled('[killed by signal: SIGTERM]'))?.card).toMatchObject({
      output: '',
      signal: 'SIGTERM',
    })
  })
})
