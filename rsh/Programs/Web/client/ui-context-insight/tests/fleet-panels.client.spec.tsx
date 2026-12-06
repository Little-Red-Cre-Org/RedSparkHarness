// @vitest-environment jsdom
/** Fleet branch, exchange and settings controls. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionId } from '@redspark/rsh-session/types'
import type { NativeContextActivity, NativeContextSnapshot, NativeSessionListItem } from '@redspark/rsh-client-native-session/list-types'
import { FleetBranchWork, FleetExchanges, fleetMissionOf } from '../src/fleet-overview.tsx'
import { FleetSettingsForm, type FleetSettingsApi } from '../src/fleet-settings.tsx'

afterEach(cleanup)

const t = ((key: string, values?: Record<string, unknown>) => values === undefined ? key : `${key}:${JSON.stringify(values)}`) as never
const root = SessionId('root')
const child = SessionId('child')

function row(id: SessionId, parent?: SessionId): NativeSessionListItem {
  return { header: { id, version: 1, createdAt: 1, isSeeded: false, cwd: '/fleet',
    ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) },
  titleProjection: { status: 'resolved', title: id }, updatedAt: 1, blank: false, running: false, completed: true,
  runningSubagentCount: 0, hasActiveSchedule: false } as unknown as NativeSessionListItem
}

type Recorded = NativeContextActivity & { source: { id: SessionId; title: string } }
function record(partial: Partial<NativeContextActivity> & Pick<NativeContextActivity, 'label'>): Recorded {
  return { seq: partial.seq ?? 1, time: partial.time ?? 1, text: partial.text, target: partial.target, delegated: partial.delegated,
    senderSessionId: partial.senderSessionId, workflow: partial.workflow, label: partial.label,
    source: { id: partial.senderSessionId ?? root, title: 'Root' } } as never
}

it('shows an assignment, a delivered reply and a filtered exchange', () => {
  const childRow = row(child, root)
  const parentSnapshot = { purpose: undefined, activity: [
    record({ label: 'task', target: child, delegated: true,
      workflow: { runId: 'run' as never, member: 1, status: 'completed' as const }, seq: 1, time: 1 }),
    record({ label: 'agent-message', senderSessionId: child, text: 'done', seq: 2, time: 2 }),
    record({ label: 'subagent-output', senderSessionId: child, text: 'output', seq: 3, time: 3 }),
  ] } as unknown as NativeContextSnapshot
  const childSnapshot = { purpose: 'Review the patch', completedOutput: 'notes', activity: [
    record({ label: 'agent-message', senderSessionId: root, text: 'follow up', seq: 4, time: 4 }),
  ] } as unknown as NativeContextSnapshot
  expect(fleetMissionOf(childRow, parentSnapshot, undefined)).toBe('task')
  expect(fleetMissionOf(childRow, undefined, childSnapshot)).toBe('Review the patch')
  render(<FleetBranchWork row={childRow} parentName="Root" childName="Child" parent={parentSnapshot} child={childSnapshot} t={t} />)
  expect(screen.getByText('Review the patch')).toBeTruthy()
  expect(screen.getByText('output')).toBeTruthy()
  const members = [row(root), childRow]
  const { rerender } = render(<FleetExchanges records={parentSnapshot.activity as never} members={members} title={item => item.header.id}
    focused={child} t={t} />)
  expect(screen.getByLabelText('fleetExchanges')).toBeTruthy()
  rerender(<FleetExchanges records={[]} members={members} title={item => item.header.id} focused={undefined} t={t} />)
  expect(screen.queryByLabelText('fleetExchanges')).toBeNull()
})

it('saves, rejects and clears a Fleet settings override', async () => {
  const state = { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 1 }
  const settings: FleetSettingsApi = {
    read: vi.fn(async () => state),
    update: vi.fn(async (_id, value) => value === null ? state : { ...state, override: value }),
  }
  render(<FleetSettingsForm scope="session" sessionId={root} settings={settings} observed={state} t={t} />)
  fireEvent.change(document.querySelector('[data-fleet-field="maxLayers"]')!, { target: { value: '9' } })
  fireEvent.submit(document.querySelector('form')!)
  expect((await screen.findByRole('alert')).textContent).toContain('fleetInvalid')
  fireEvent.change(document.querySelector('[data-fleet-field="maxLayers"]')!, { target: { value: '2' } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => { expect(settings.update).toHaveBeenCalled() })
  fireEvent.click(screen.getByRole('button', { name: 'fleetUseGlobal' }))
  await waitFor(() => { expect(settings.update).toHaveBeenCalledWith(root, null, expect.any(AbortSignal)) })
  settings.update = vi.fn(async () => { throw new Error('conflict') })
  fireEvent.click(screen.getByRole('button', { name: 'fleetUseGlobal' }))
  expect((await screen.findByRole('alert')).textContent).toContain('conflict')
})

it('loads global Fleet settings and reports a non-error failure', async () => {
  const settings: FleetSettingsApi = {
    read: vi.fn()
      .mockResolvedValueOnce({ defaults: { maxLayers: 2, maxAgents: 3, allowManagement: false } })
      .mockRejectedValueOnce('offline'),
    update: vi.fn(async () => ({ defaults: { maxLayers: 2, maxAgents: 3, allowManagement: false }, active: 0 })) as never,
  }
  const view = render(<FleetSettingsForm scope="global" settings={settings} t={t} />)
  expect(await screen.findByText(/fleetOff/u)).toBeTruthy()
  view.unmount()
  render(<FleetSettingsForm scope="global" settings={settings} t={t} />)
  expect((await screen.findByRole('alert')).textContent).toContain('fleetSettingsError')
})

it('shows a missing instruction and a distinct delivered outcome', () => {
  const childRow = row(child, root)
  render(<FleetBranchWork row={childRow} parentName="Root" childName="Child" parent={undefined} child={undefined} t={t} />)
  expect(screen.getByText('fleetNoInstruction')).toBeTruthy()
  expect(screen.getByText('fleetNoReply')).toBeTruthy()
  const parent = { purpose: 'task', activity: [
    record({ label: 'agent-message', senderSessionId: child, text: 'reply', seq: 2, time: 2 }),
    record({ label: 'subagent-output', senderSessionId: child, text: 'delivered', seq: 3, time: 3 }),
  ] } as unknown as NativeContextSnapshot
  const follow = record({ label: 'agent-message', senderSessionId: root, text: 'follow', seq: 4, time: 4 })
  const childSnapshot = { purpose: 'task', activity: [follow] } as unknown as NativeContextSnapshot
  render(<FleetBranchWork row={childRow} parentName="Root" childName="Child" parent={parent} child={childSnapshot} t={t} />)
  expect(screen.getByText('delivered')).toBeTruthy()
  expect(screen.getByText('follow')).toBeTruthy()
})

it('edits the agent limit and management switch', async () => {
  const state = { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 0 }
  const settings: FleetSettingsApi = { read: vi.fn(async () => state), update: vi.fn(async () => state) }
  render(<FleetSettingsForm scope="session" sessionId={root} settings={settings} observed={state} t={t} />)
  fireEvent.change(document.querySelector('[data-fleet-field="maxAgents"]')!, { target: { value: '3' } })
  const toggle = document.querySelector('[data-fleet-field="allowManagement"] button, [data-fleet-field="allowManagement"] [role="switch"]')
  if (toggle !== null) fireEvent.click(toggle)
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => { expect(settings.update).toHaveBeenCalled() })
})
