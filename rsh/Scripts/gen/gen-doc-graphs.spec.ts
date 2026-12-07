import { expect, it } from 'vitest'
import { collectNativeEventDeclarations } from './gen-doc-graphs.ts'

it('finds the live Native Agent and Session dispatch declarations', () => {
  const events = collectNativeEventDeclarations(process.cwd())
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'agent/created', mode: 'sync' }),
    expect.objectContaining({ name: 'session/starting', mode: 'parallel' }),
    expect.objectContaining({ name: 'session-telemetry/record', mode: 'waterfall' }),
  ]))
})
