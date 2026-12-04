/** Real Native projection folds over committed events of a test Session. */
import { randomUUID } from 'node:crypto'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { NativeSessionProjectionRegistry } from '@redspark/rsh-session-projection/native'
import { ReplayTokenMeter } from '../src/meter-core.ts'
import { registerTokenMeterProjections } from '../src/index.ts'

/** Start a Native projection registry with the token meter and an attachable in-memory Session.
 * @returns owned Session factory, registration and cleanup operations.
 */
export function projectionFixture() {
  const sessionProjections = new NativeSessionProjectionRegistry()
  const events: (() => void)[] = []
  return {
    sessionProjections,
    tokenMeter: new ReplayTokenMeter({ imageRequestPricing: () => undefined }),
    createSession() {
      const session = Session.create(SessionId(randomUUID()))
      sessionProjections.created(session)
      events.push(session.onAppend((event) =>{  sessionProjections.driveEvent(session, event) }))
      return session
    },
    install: () => registerTokenMeterProjections(sessionProjections),
    dispose() {
      for (const release of events.splice(0)) release()
      sessionProjections.dispose()
    },
  }
}

/** Live Registry, replay estimator, and resources owned by a token-fold test. */
export type ProjectionFixture = ReturnType<typeof projectionFixture>
