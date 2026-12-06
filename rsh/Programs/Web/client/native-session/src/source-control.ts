/** Browser source control requests and reply validation over the native Connection. */
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import type { SessionId } from '@redspark/rsh-session/types'
import type {
  NativeSourceControlChange, NativeSourceControlDiff, NativeSourceControlStatus,
} from '@redspark/rsh-api-workspace-files/native-types'
import { z } from 'zod'
import { NativeSessionRpcError } from './rpc-error.ts'

/** Read-only source control operations for an admitted Native Session. */
export interface NativeSourceControlClient {
  /**
   * Read source control status for the Session workspace.
   * @param sessionId - Session whose workspace is inspected.
   * @param signal - caller cancellation.
   * @returns the current Git changes or the unavailability reason.
   */
  status(sessionId: SessionId, signal?: AbortSignal): Promise<NativeSourceControlStatus>
  /**
   * Read the patch for one status row.
   * @param sessionId - Session whose workspace is inspected.
   * @param change - row from that Session's status.
   * @param signal - caller cancellation.
   * @returns patch text and whether it reached the response limit.
   */
  diff(sessionId: SessionId, change: NativeSourceControlChange, signal?: AbortSignal): Promise<NativeSourceControlDiff>
}

const changeReply = z.strictObject({
  path: z.string().min(1),
  originalPath: z.string().min(1).optional(),
  group: z.enum(['staged', 'working', 'untracked', 'conflict']),
  status: z.string().min(1),
})
const statusReply = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('git'), branch: z.string().min(1).optional(),
    changes: z.array(changeReply), truncated: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('unavailable'),
    reason: z.enum(['not-repository', 'missing-client', 'unsupported-workspace']),
  }),
])
const diffReply = z.strictObject({ text: z.string(), truncated: z.boolean() })

/**
 * Bind source control calls to the selected transport.
 * @param rpc - Connection RPC implementation.
 * @param lifetime - Client installation cancellation.
 * @returns Session-scoped source control operations.
 */
export function createNativeSourceControlClient(rpc: ClientConnectionRpc, lifetime: AbortSignal): NativeSourceControlClient {
  async function call<T>(endpoint: string, payload: object, reply: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
    accepted.throwIfAborted()
    const result = await rpc.call('/api', endpoint, payload, accepted)
    accepted.throwIfAborted()
    if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
    return reply.parse(result.value)
  }
  return {
    status: (sessionId, signal) => call('session/scm/status', { sessionId }, statusReply, signal),
    diff: (sessionId, change, signal) => call('session/scm/diff', { sessionId, change }, diffReply, signal),
  }
}
