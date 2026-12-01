/** Inline Native Session trajectory panel. */
import type { SessionEvent } from '@redspark/rsh-session/types'
import { NativeTrajectoryView } from '@redspark/rsh-client-ui-trajectory/native'
import type { TrajectoryTableProps } from '@redspark/rsh-client-ui-trajectory/native'
import type { NativeLocaleSnapshot } from '@redspark/rsh-client-locale/native'
import css from './trajectory.module.css'

/** Render the loaded event history as the selected Session's trajectory panel.
 * @param props - loaded Session events, active locale, and optional image renderer.
 * @returns the inline ledger and timeline.
 */
export function NativeTrajectoryPanel({ events, locale, renderImages }: {
  events: readonly SessionEvent[]
  locale: NativeLocaleSnapshot['locale']
  renderImages?: TrajectoryTableProps['renderImages'] | undefined
}) {
  return <div className={css.panel}>
    <NativeTrajectoryView events={events} locale={locale} renderImages={renderImages} />
  </div>
}
