/**
 * Native Host Provider for post-task explicit-authorization `TaskEvidence.v1` export.
 *
 * @module @redspark/rsh-task-evidence/native
 */

import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { TurnEndReason } from '@redspark/rsh-session/native'
import { parseTaskEvidenceConfig, type ResolvedTaskEvidenceConfig } from './config.ts'
import { beginTurnEvidenceExecution, exportTaskEvidence } from './store.ts'
import {
  TASK_EVIDENCE_TURN_END_KINDS,
  type ExportAfterTaskInput,
  type ExportTaskEvidenceResult,
  type TaskEvidenceTurnEndKind,
  type TurnEvidenceBinding,
} from './types.ts'

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { taskEvidence: NativeTaskEvidence }
}

const KNOWN_TURN_END_KINDS: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_TURN_END_KINDS)

/**
 * Map a Session `turn/end` reason union to the closed `TaskEvidence.v1` `turn_end_kind` enum,
 * discarding any free-form error payload.
 * @param reason - terminal `turn/end` reason from Session events, or `undefined` when absent.
 * @returns closed `TaskEvidenceTurnEndKind`.
 */
export function toTaskEvidenceTurnEndKind(reason: TurnEndReason | { readonly kind: string } | undefined): TaskEvidenceTurnEndKind {
  if (reason === undefined) return 'absent'
  return KNOWN_TURN_END_KINDS.has(reason.kind) ? reason.kind as TaskEvidenceTurnEndKind : 'error'
}

/** Native service exporting minimal redacted `TaskEvidence.v1` after settled Headless or SDK tasks. */
export class NativeTaskEvidence {
  private readonly lifetime: AbortSignal

  /**
   * @param config - normalized task-evidence configuration (disabled by default).
   * @param lifetime - installation abort signal.
   */
  constructor(
    private readonly config: ResolvedTaskEvidenceConfig,
    lifetime: AbortSignal,
  ) {
    this.lifetime = lifetime
  }

  /** Whether post-task evidence export is enabled on this profile installation. */
  get enabled(): boolean {
    return this.config.enabled
  }

  /** Resolved task-evidence store configuration. */
  get resolvedConfig(): ResolvedTaskEvidenceConfig {
    return this.config
  }

  /**
   * Bind a turn's execution ID, workspace Git snapshot, grant, and assertion version before it runs.
   * Publish the active execution metadata for a trusted observer when its grant and assertion are present.
   * @param workspaceRoot - target workspace root before model or tool execution begins.
   * @param nowUtc - optional UTC clock override.
   * @returns immutable per-turn binding, or `undefined` when disabled.
   */
  beginTurnExecution(workspaceRoot: string, nowUtc?: string): TurnEvidenceBinding | undefined {
    if (this.lifetime.aborted) throw new Error('task-evidence: service is disposed')
    if (!this.config.enabled) return undefined
    return beginTurnEvidenceExecution(this.config, workspaceRoot, nowUtc)
  }

  /**
   * Attempt minimal redacted evidence export with a matching pinned observation after the turn and writer settle.
   * Returns `{ status: 'disabled' }` immediately when `enabled` is `false`.
   * @param input - settled workspace, turn-end kind, exit code, and pre-turn binding.
   * @returns export status (`disabled`, `unauthorized`, `rejected`, or `exported`).
   */
  exportAfterTask(input: ExportAfterTaskInput): Promise<ExportTaskEvidenceResult> {
    if (this.lifetime.aborted) return Promise.reject(new Error('task-evidence: service is disposed'))
    if (!this.config.enabled) return Promise.resolve({ status: 'disabled' })
    return exportTaskEvidence(this.config, input)
  }
}

/** Native Host plugin providing `taskEvidence` (disabled by default). */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-task-evidence',
  targets: ['host'],
  requires: [],
  provides: ['taskEvidence'],
  resolve(input) {
    const config = parseTaskEvidenceConfig(input)
    return (context) => {
      context.provide('taskEvidence', new NativeTaskEvidence(config, context.signal))
    }
  },
}
