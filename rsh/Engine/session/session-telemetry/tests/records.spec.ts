/** Copied Session ledger records and feedback admission. */
import { expect, it } from 'vitest'
import { SESSION_FORMAT_VERSION, Session, SessionId, type SessionHeader } from '@redspark/rsh-session/native'
import { isFeedbackEvent, ledgerRecord } from '../src/records.ts'

it('projects an independent event body with the current Session identity and the inherited count', () => {
  const id = SessionId('child')
  const parentSession = SessionId('parent')
  const header: SessionHeader = { id, parentSession, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd: '/workspace', isSeeded: true }
  const source = Session.create(parentSession)
  const event = source.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'Failure.' } } })

  const projected = ledgerRecord(header, 1, event)
  expect(projected).toEqual({
    channel: 'ledger', time: event.time, severity: 'error', body: event.data,
    attributes: {
      'session.id': id, 'session.format_version': SESSION_FORMAT_VERSION, 'session.cwd': '/workspace',
      'session.parent_id': parentSession, 'session.seed_length': 1, 'event.type': event.type, 'event.seq': event.seq,
    },
  })
  expect(projected.body).not.toBe(event.data)
  ;(projected.body as typeof event.data).turn = 2
  expect(event.data.turn).toBe(1)
})

it('only authorizes feedback from the own part of the committed Session prefix', () => {
  const session = Session.create(SessionId('feedback'))
  const regular = session.append('turn/start', { turn: 1 })
  const feedback = session.append('feedback/record', { text: 'Own feedback.' })

  expect(isFeedbackEvent(regular, 0, session.id)).toBe(false)
  expect(isFeedbackEvent(feedback, 0, session.id)).toBe(true)
  expect(isFeedbackEvent(feedback, feedback.seq + 1, session.id)).toBe(false)
})
