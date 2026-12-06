/** Inline Native Session trajectory panel. */
import { useState } from 'react'
import type { SessionEvent } from '@redspark/rsh-session/types'
import { NativeTrajectoryView } from '@redspark/rsh-client-ui-trajectory/native'
import type { TrajectoryTableProps } from '@redspark/rsh-client-ui-trajectory/native'
import type { NativeLocaleSnapshot } from '@redspark/rsh-client-locale/native'
import css from './trajectory.module.css'

/** Render the selected Session's trajectory after its first activation.
 * @param props - loaded events, tab visibility, locale, and optional image renderer.
 * @returns the inline ledger and timeline after the user opens the tab.
 */
export function NativeTrajectoryPanel({ events, active, locale, renderImages }: {
  events: readonly SessionEvent[]
  active: boolean
  locale: NativeLocaleSnapshot['locale']
  renderImages?: TrajectoryTableProps['renderImages'] | undefined
}) {
  const [opened, setOpened] = useState(active)
  if (active && !opened) setOpened(true)
  if (!active && !opened) return null

  return <div className={css.panel}>
    <NativeTrajectoryView events={events} locale={locale} renderImages={renderImages} />
  </div>
}
