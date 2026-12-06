// @vitest-environment jsdom
/** Read-only child transcripts address the direct parent, including a grandchild. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionId, SessionSeq, type SessionEvent, type SessionHeader } from '@redspark/rsh-session/types'
import type { ConversationSnapshot } from '../src/controller.ts'
import { ChildTranscripts } from '../src/child-transcripts.tsx'

afterEach(cleanup)

const t = (key: string) => key
const root = SessionId('root')
const child = SessionId('child')
const grandchild = SessionId('grandchild')
const sibling = SessionId('sibling')

function header(id: SessionId, parent?: SessionId): SessionHeader {
  return { id, version: 1, createdAt: 1, isSeeded: false, cwd: '/workspace',
    ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) } as unknown as SessionHeader
}

function row(id: SessionId, parent?: SessionId, running = false): ConversationSnapshot['sessions'][number] {
  return { header: header(id, parent), titleProjection: parent === undefined ? { status: 'resolved', title: 'Root' } : { status: 'absent' },
    updatedAt: 2, blank: false, running, completed: !running, runningSubagentCount: 0, hasActiveSchedule: false }
}

it('loads a grandchild from its direct parent and reports an unreadable history', async () => {
  const event = {
    type: 'assistant/message', seq: SessionSeq(1), time: 2,
    data: { turn: 1, step: 1, message: {
      id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'child answer' }],
      source: { kind: 'model', provider: 't', model: 'm' },
    }, stream: [], usage: { inputTokens: 1, outputTokens: 1 } },
  } as unknown as SessionEvent
  const subagentHistory = vi.fn()
    .mockResolvedValueOnce({ header: header(grandchild, child), events: [event], inheritedEventCount: 0, mode: 'continuable' })
    .mockRejectedValueOnce(new Error('missing'))
  const rows = [row(root), row(child, root, true), row(grandchild, child), row(sibling, child)]
  const { rerender } = render(<ChildTranscripts parentSessionId={child} preferredChildId={grandchild} rows={rows}
    client={{ subagentHistory } as never} loadImage={vi.fn(async () => new Blob())} locale="en" t={t as never} />)
  await waitFor(() => {
    expect(subagentHistory).toHaveBeenCalledWith({ parentSessionId: child, childSessionId: grandchild }, expect.any(AbortSignal))
  })
  expect(screen.getByText('childTranscriptReadOnly')).toBeTruthy()
  fireEvent.change(document.querySelector('select')!, { target: { value: sibling } })
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('childTranscriptUnavailable') })
  rerender(<ChildTranscripts parentSessionId={root} rows={[row(root)]} client={{ subagentHistory } as never}
    loadImage={vi.fn(async () => new Blob())} locale="en" t={t as never} />)
  expect(screen.getByRole('status').textContent).toContain('childTranscriptsEmpty')
})

it('ignores an aborted child history and a non-error failure', async () => {
  const rows = [row(root), row(child, root)]
  let rejectHistory: (error: unknown) => void = () => {}
  const subagentHistory = vi.fn((_request, signal: AbortSignal) => new Promise((_resolve, reject) => {
    rejectHistory = reject
    signal.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
  }))
  const view = render(<ChildTranscripts parentSessionId={root} preferredChildId={child} rows={rows}
    client={{ subagentHistory } as never} loadImage={vi.fn(async () => new Blob())} locale="en" t={t as never} />)
  view.unmount()
  rejectHistory(new DOMException('aborted', 'AbortError'))
  const failed = vi.fn().mockRejectedValueOnce('offline')
  render(<ChildTranscripts parentSessionId={root} rows={rows} client={{ subagentHistory: failed }}
    loadImage={vi.fn(async () => new Blob())} locale="zh" t={t as never} />)
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('childTranscriptUnavailable') })
})
