// @vitest-environment jsdom
/** Fleet branch, exchange and settings controls. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionId } from '@redspark/rsh-session/types'
import type { NativeFleetSettings } from '@redspark/rsh-client-native-session/native'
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
  const update = vi.fn(async (_id: SessionId | undefined, value: NativeFleetSettings | null) =>
    value === null ? state : { ...state, override: value })
  const settings: FleetSettingsApi = { read: vi.fn(async () => state), update }
  render(<FleetSettingsForm scope="session" sessionId={root} settings={settings} observed={state} t={t} />)
  fireEvent.change(document.querySelector('[data-fleet-field="maxLayers"]')!, { target: { value: '9' } })
  fireEvent.submit(document.querySelector('form')!)
  expect((await screen.findByRole('alert')).textContent).toContain('fleetInvalid')
  fireEvent.change(document.querySelector('[data-fleet-field="maxLayers"]')!, { target: { value: '2' } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => { expect(update).toHaveBeenCalled() })
  fireEvent.click(screen.getByRole('button', { name: 'fleetUseGlobal' }))
  await waitFor(() => { expect(update).toHaveBeenCalledWith(root, null, expect.any(AbortSignal)) })
  update.mockImplementation(async () => { throw new Error('conflict') })
  fireEvent.click(screen.getByRole('button', { name: 'fleetUseGlobal' }))
  expect((await screen.findByRole('alert')).textContent).toContain('conflict')
})

it('loads global Fleet settings and reports a non-error failure', async () => {
  const settings: FleetSettingsApi = {
    read: vi.fn()
      .mockResolvedValueOnce({ defaults: { maxLayers: 2, maxAgents: 3, allowManagement: false } })
      .mockRejectedValueOnce('offline'),
    update: vi.fn(async () => ({ defaults: { maxLayers: 2, maxAgents: 3, allowManagement: false }, active: 0 })),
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
  const update = vi.fn(async () => state)
  const settings: FleetSettingsApi = { read: vi.fn(async () => state), update }
  render(<FleetSettingsForm scope="session" sessionId={root} settings={settings} observed={state} t={t} />)
  fireEvent.change(document.querySelector('[data-fleet-field="maxAgents"]')!, { target: { value: '3' } })
  const toggle = document.querySelector('[data-fleet-field="allowManagement"] button, [data-fleet-field="allowManagement"] [role="switch"]')
  if (toggle !== null) fireEvent.click(toggle)
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => { expect(update).toHaveBeenCalled() })
})

it('ignores a second save while the first update is in flight and a load that aborts', async () => {
  const state = { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 0 }
  const pending = Promise.withResolvers<typeof state>()
  const update = vi.fn(() => pending.promise)
  const settings = {
    read: vi.fn(() => new Promise(() => {})),
    update,
  } as unknown as FleetSettingsApi
  const view = render(<FleetSettingsForm scope="global" settings={settings} t={t} />)
  view.unmount()
  render(<FleetSettingsForm scope="session" sessionId={root} settings={settings} observed={state} t={t} />)
  fireEvent.submit(document.querySelector('form')!)
  fireEvent.submit(document.querySelector('form')!)
  expect(update).toHaveBeenCalledOnce()
  pending.resolve(state)
  await waitFor(() => { expect(screen.getByRole('status').textContent).toContain('fleetSaved') })
})

it('drops a delegated record that belongs to a workflow child but has no member key', () => {
  const childRow = row(child, root)
  const records = [
    record({ label: 'task', target: child, delegated: true,
      workflow: { runId: 'run' as never, member: 1, status: 'completed' as const }, seq: 1, time: 1 }),
    record({ label: 'plain', target: child, delegated: true, seq: 2, time: 2 }),
  ]
  render(<FleetExchanges records={records as never} members={[row(root), childRow]}
    title={item => item.header.id} focused={undefined} t={t} />)
  expect(screen.queryByText('plain')).toBeNull()
})

it('shows a settled outcome, child output, and an exchange with an unknown endpoint', () => {
  const childRow = row(child, root)
  const stranger = SessionId('stranger')
  const settled = record({ label: 'subagent-settled', senderSessionId: child, text: 'closed', seq: 5, time: 5 })
  render(<FleetBranchWork row={childRow} parentName="Root" childName="Child" parent={{ activity: [settled] } as never}
    child={{ completedOutput: 'file notes', activity: [] } as never} t={t} />)
  expect(screen.getByText('fleetOutcome')).toBeTruthy()
  expect(screen.getByText('closed')).toBeTruthy()
  render(<FleetBranchWork row={childRow} parentName="Root" childName="Child" parent={undefined}
    child={{ completedOutput: 'file notes', activity: [] } as never} t={t} />)
  expect(screen.getByText('file notes')).toBeTruthy()
  const delegated = record({ label: 'task', target: child, delegated: true, seq: 1, time: 1 })
  const message = record({ label: 'agent-message', senderSessionId: child, seq: 2, time: 2 })
  const settledWorkflow = record({ label: 'status',
    workflow: { runId: 'run' as never, member: 2, status: 'completed' as const }, seq: 6, time: 6 })
  const workflow = record({ label: 'status', delegated: true,
    workflow: { runId: 'run' as never, member: 1, status: 'completed' as const }, seq: 3, time: 3 })
  workflow.source = { id: stranger, title: 'Missing' }
  render(<FleetExchanges records={[delegated, message, workflow, settledWorkflow] as never} members={[childRow]}
    title={item => item.header.id} focused={undefined} t={t} />)
  expect(screen.getByText('task')).toBeTruthy()
  expect(screen.getAllByText(root).length).toBeGreaterThan(0)
})

it('ignores a Fleet settings load or save that finishes after its form closes', async () => {
  const state = { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 0 }
  const read = Promise.withResolvers<typeof state>()
  const settings = { read: vi.fn(() => read.promise), update: vi.fn(async () => state) } as unknown as FleetSettingsApi
  const loading = render(<FleetSettingsForm scope="global" settings={settings} t={t} />)
  loading.unmount()
  read.resolve(state)
  await read.promise
  const failed = Promise.withResolvers<typeof state>()
  const failing = { read: vi.fn(() => failed.promise), update: vi.fn(async () => state) } as unknown as FleetSettingsApi
  const rejected = render(<FleetSettingsForm scope="global" settings={failing} t={t} />)
  rejected.unmount()
  failed.reject(new Error('late'))
  await failed.promise.catch(() => undefined)
  const update = Promise.withResolvers<typeof state>()
  const saving = { read: vi.fn(async () => state), update: vi.fn(() => update.promise) } as unknown as FleetSettingsApi
  const form = render(<FleetSettingsForm scope="session" sessionId={root} settings={saving} observed={state} t={t} />)
  fireEvent.submit(document.querySelector('form')!)
  form.unmount()
  update.resolve(state)
  await update.promise
  const denied = Promise.withResolvers<typeof state>()
  const denying = { read: vi.fn(async () => state), update: vi.fn(() => denied.promise) } as unknown as FleetSettingsApi
  const again = render(<FleetSettingsForm scope="session" sessionId={root} settings={denying} observed={state} t={t} />)
  fireEvent.submit(document.querySelector('form')!)
  again.unmount()
  denied.reject(new Error('late save'))
  await denied.promise.catch(() => undefined)
  await Promise.resolve()
})
