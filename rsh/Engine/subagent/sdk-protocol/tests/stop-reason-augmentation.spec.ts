import { expectTypeOf, it } from 'vitest'
import type {
  SubagentStopReason,
  SubagentStopReasonMap,
} from '@redspark/rsh-subagent-protocol'

declare module '@redspark/rsh-subagent-protocol' {
  interface SubagentStopReasonMap {
    'provider-specific': 'provider-specific'
  }
}

type ExpectedStopReason =
  | 'completed'
  | 'aborted'
  | 'error'
  | 'max-tokens'
  | 'refusal'
  | 'provider-specific'

it('extends stop reasons through the public protocol map', () => {
  expectTypeOf<SubagentStopReason>().toEqualTypeOf<ExpectedStopReason>()
  expectTypeOf<SubagentStopReasonMap['provider-specific']>().toEqualTypeOf<'provider-specific'>()
})
