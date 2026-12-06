// @vitest-environment jsdom

import type { SessionEvent } from '@redspark/rsh-session/types'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { NativeTrajectoryPanel } from '../src/trajectory.tsx'

const history = [
  { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
  {
    type: 'user/message', seq: 1, time: 2, surfaceOp: 'append',
    data: { id: 'user-message', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello from history' }] },
  },
  {
    type: 'assistant/message', seq: 2, time: 3, surfaceOp: 'append',
    data: {
      turn: 1, step: 1, stream: [],
      message: {
        id: 'assistant-message', role: 'assistant',
        source: { kind: 'model', provider: 'test', model: 'test' },
        content: [{ type: 'text', text: 'reply from history' }],
      },
    },
  },
  { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
] as unknown as SessionEvent[]

describe('Native trajectory panel', () => {
  it('mounts the history on first activation and keeps the same ledger afterwards', () => {
    const { rerender } = render(<NativeTrajectoryPanel events={history} locale="en" active={false} />)
    expect(screen.queryByText('Turn 1')).toBeNull()

    rerender(<NativeTrajectoryPanel events={history} locale="en" active />)
    expect(screen.getByText('Turn 1')).toBeTruthy()
    expect(screen.getByText('hello from history')).toBeTruthy()
    const assistant = screen.getByText('reply from history')

    rerender(<NativeTrajectoryPanel events={history} locale="en" active={false} />)
    expect(screen.getByText('reply from history')).toBe(assistant)
  })
})
