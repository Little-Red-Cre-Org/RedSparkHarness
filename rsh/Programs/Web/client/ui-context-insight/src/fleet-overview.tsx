/** Recorded assignments and directed exchanges for the Fleet overview. */
import { createElement } from 'react'
import type { NativeContextActivity, NativeContextSnapshot, NativeSessionListItem } from '@redspark/rsh-client-native-session/list-types'
import type { SessionId } from '@redspark/rsh-session/types'
import { IconChatOutline16, IconCheckOutline16, IconFleetOutline16 } from '@redspark/rsh-client-ui-primitives'
import type { TranslateContext } from './views.tsx'
import css from './fleet-overview.module.css'

type FleetRecord = NativeContextActivity & { readonly source: { readonly id: SessionId; readonly title: string } }
type Workflow = NonNullable<NativeContextActivity['workflow']>
type Exchange = {
  readonly from: SessionId
  readonly to: SessionId
  readonly kind: 'delegation' | 'message' | 'outcome'
  readonly text: string | undefined
  readonly status: Workflow['status'] | undefined
  readonly record: FleetRecord
}

/** Find the recorded purpose of a node without fetching unvisited Agent histories.
 * @param row - the node whose recorded request is displayed.
 * @param parentSnapshot - available delegation activity from its direct parent.
 * @param childSnapshot - the node's own context snapshot when loaded.
 * @returns its task excerpt or an available delegation label.
 */
export function fleetMissionOf(row: NativeSessionListItem, parentSnapshot: NativeContextSnapshot | undefined,
  childSnapshot: NativeContextSnapshot | undefined): string | undefined {
  if (childSnapshot?.purpose !== undefined) return childSnapshot.purpose
  const assignments = parentSnapshot?.activity.filter(record => record.delegated && record.target === row.header.id)
  return (assignments?.findLast(record => record.workflow !== undefined) ?? assignments?.at(-1))?.label
}

function workflowMemberKey(record: FleetRecord): string | undefined {
  const workflow = record.workflow
  return workflow?.member === undefined ? undefined : JSON.stringify([record.source.id, workflow.runId, workflow.member])
}

function exchangeOf(record: FleetRecord, members: ReadonlyMap<string, NativeSessionListItem>,
  workflowChildren: ReadonlySet<string>, outcomes: ReadonlyMap<string, Workflow['status']>): Exchange | undefined {
  if (record.senderSessionId !== undefined && members.has(record.senderSessionId) && members.has(record.source.id)) {
    return { from: record.senderSessionId, to: record.source.id, kind: record.label === 'agent-message' ? 'message' : 'outcome',
      text: record.text, status: undefined, record }
  }
  const child = record.target === undefined ? undefined : members.get(record.target)
  if (!record.delegated || child === undefined || child.header.parentSession !== record.source.id) return undefined
  const key = workflowMemberKey(record)
  if (key === undefined && workflowChildren.has(child.header.id)) return undefined
  const status = key === undefined ? undefined : outcomes.get(key) ?? record.workflow?.status
  return { from: record.source.id, to: child.header.id, kind: 'delegation', text: record.label, status, record }
}

const labels = { delegation: 'fleetDelegated', message: 'kind.message', outcome: 'fleetOutcome' } as const
const glyphs = { delegation: IconFleetOutline16, message: IconChatOutline16, outcome: IconCheckOutline16 }

/** Show a direct parent's instruction and the child's recorded response on its branch.
 * @param props - the exact child, both authorized snapshots, and localized display names.
 * @returns the relationship with separately attributed delivery and work output.
 */
export function FleetBranchWork({ row, parentName, childName, parent, child, t }: {
  readonly row: NativeSessionListItem
  readonly parentName: string
  readonly childName: string
  readonly parent: NativeContextSnapshot | undefined
  readonly child: NativeContextSnapshot | undefined
  readonly t: TranslateContext
}) {
  const assignment = parent?.activity.findLast(record =>
    record.target === row.header.id && record.delegated && record.workflow !== undefined)
  const workflow = assignment?.workflow
  const status = workflow === undefined ? undefined : parent?.activity.findLast(record =>
    record.target === row.header.id && record.workflow?.runId === workflow.runId && record.workflow.member === workflow.member,
  )?.workflow?.status
  const instruction = fleetMissionOf(row, parent, child)
  const followup = child?.activity.findLast(record =>
    record.senderSessionId === row.header.parentSession && record.label === 'agent-message' && record.text !== undefined)?.text
  const reply = parent?.activity.findLast(record =>
    record.senderSessionId === row.header.id && record.label === 'agent-message' && record.text !== undefined)?.text
  const delivered = parent?.activity.findLast(record =>
    record.senderSessionId === row.header.id && record.label === 'subagent-output' && record.text !== undefined)?.text
  const outcome = reply === undefined && delivered === undefined ? parent?.activity.findLast(record =>
    record.senderSessionId === row.header.id && record.label === 'subagent-settled' && record.text !== undefined)?.text : undefined
  const output = reply === undefined && delivered === undefined && outcome === undefined ? child?.completedOutput : undefined
  const response = reply ?? delivered ?? outcome
  return <section className={css.branchWork} aria-label={t('fleetRelationship', { parent: parentName, child: childName })}>
    <div className={css.branchDirection} data-direction="assignment">
      <div className={css.branchHeader}>
        <span className={css.branchIcon}><IconFleetOutline16 size={14} /></span>
        <div className={css.branchHeading}>
          <strong>{t('fleetParentAssigns')}</strong>
          <span className={css.branchRoute}>{parentName} <span aria-hidden="true">→</span> {childName}</span>
        </div>
        {status === undefined ? null : <span className={css.result} data-result={status}>{t(`workflow.${status}`)}</span>}
      </div>
      <p data-missing={instruction === undefined} title={instruction}>{instruction ?? t('fleetNoInstruction')}</p>
      {followup === undefined ? null : <p title={followup}><strong>{t('fleetFollowup')}</strong> {followup}</p>}
    </div>
    <div className={css.branchDirection} data-direction="reply">
      <div className={css.branchHeader}>
        <span className={css.branchIcon}><IconChatOutline16 size={14} /></span>
        <div className={css.branchHeading}>
          <strong>{t(outcome === undefined ? 'fleetChildReturns' : 'fleetOutcome')}</strong>
          <span className={css.branchRoute}>{childName} <span aria-hidden="true">→</span> {parentName}</span>
        </div>
      </div>
      <p data-missing={response === undefined} title={response}>{response ?? t('fleetNoReply')}</p>
      {delivered === undefined || reply === undefined || delivered === reply ? null : <div className={css.branchOutput}>
        <strong>{t('fleetOutcome')}</strong><p title={delivered}>{delivered}</p>
      </div>}
      {output === undefined ? null : <div className={css.branchOutput}>
        <strong>{t('fleetChildOutput')}</strong><p title={output}>{output}</p>
      </div>}
    </div>
  </section>
}

/** Show recent activity with a verified sender and recipient in the selected family.
 * @param props - the recorded events, related roster and current Agent filter.
 * @returns a list of directed exchanges when evidence is available.
 */
export function FleetExchanges({ records, members, title, focused, t }: {
  readonly records: readonly FleetRecord[]
  readonly members: readonly NativeSessionListItem[]
  readonly title: (row: NativeSessionListItem) => string
  readonly focused: SessionId | undefined
  readonly t: TranslateContext
}) {
  const byId = new Map<string, NativeSessionListItem>(members.map(row => [row.header.id, row]))
  const workflowChildren = new Set<string>()
  const outcomes = new Map<string, Workflow['status']>()
  for (const record of records) {
    const key = workflowMemberKey(record)
    if (key === undefined || record.workflow === undefined) continue
    if (record.delegated && record.target !== undefined) workflowChildren.add(record.target)
    else if (!record.delegated) outcomes.set(key, record.workflow.status)
  }
  const recent = records.flatMap((record) => {
    const exchange = exchangeOf(record, byId, workflowChildren, outcomes)
    return exchange === undefined || (focused !== undefined && focused !== exchange.from && focused !== exchange.to) ? [] : [exchange]
  }).sort((left, right) => right.record.time - left.record.time).slice(0, 6)
  if (recent.length === 0) return null
  const name = (id: SessionId): string => {
    const row = byId.get(id)
    return row === undefined ? id : title(row)
  }
  return <section className={css.exchanges} aria-label={t('fleetExchanges')}>
    <h3><IconChatOutline16 />{t('fleetExchanges')}</h3>
    <ol>
      {recent.map(({ from, to, kind, text, status, record }) => <li key={`${record.source.id}:${record.seq}`}>
        <div className={css.route}>
          <span className={css.kind} data-exchange-kind={kind}>
            {createElement(glyphs[kind], { size: 13 })}{t(labels[kind])}
          </span>
          <span className={css.endpoints} role="group" aria-label={t('fleetRoute', { from: name(from), to: name(to) })}>
            <span title={name(from)}>{name(from)}</span><span aria-hidden="true">→</span><span title={name(to)}>{name(to)}</span>
          </span>
          {status === undefined ? null : <span className={css.result} data-result={status}>{t(`workflow.${status}`)}</span>}
        </div>
        {text === undefined ? null : <p title={text}>{text}</p>}
      </li>)}
    </ol>
  </section>
}
