/**
 * Native Host Provider and durable `SessionEventMap` declaration for read-only RSI policy loading.
 *
 * @module @redspark/rsh-rsi-policy/native
 */

import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { UserMessage } from '@redspark/rsh-llm/native'
import type { SessionEvent, SessionId } from '@redspark/rsh-session/native'
import type {} from '@redspark/rsh-session/types'
import { parseRsiPolicyConfig, type ResolvedRsiPolicyConfig } from './config.ts'
import {
  renderClearedPolicyContextMessage,
  renderPolicyContextMessage,
  RSI_POLICY_CONTEXT_SOURCE,
} from './render.ts'
import {
  buildPolicyAppliedEventData,
  resolveExistingSessionPolicy,
  resolveInheritedSessionPolicy,
  resolveNewRootSessionPolicy,
} from './store-reader.ts'
import type {
  PinnedPolicySnapshot,
  PolicyAppliedEventData,
  ResolvedSessionPolicy,
} from './types.ts'

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { rsiPolicy: NativeRsiPolicy }
}

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /**
     * Records the Stage-1 RSI policy resolution pinned to this Session at start,
     * child inheritance, or baseline fallback. Carries only identifiers, digests,
     * allowed field names, and optional degradation reason — never plaintext prompts,
     * keys, or repository source code.
     */
    'policy/applied': PolicyAppliedEventData
  }
}

/** Native read-only RSI policy service consumed at Session admission and turn preparation. */
export class NativeRsiPolicy {
  private readonly lifetime: AbortSignal
  /**
   * @param config - normalized read-only policy loader configuration.
   * @param lifetime - installation abort signal.
   */
  constructor(
    private readonly config: ResolvedRsiPolicyConfig,
    lifetime: AbortSignal,
  ) {
    this.lifetime = lifetime
  }

  /** Whether policy loading is enabled on this profile installation. */
  get enabled(): boolean {
    return this.config.enabled
  }

  /**
   * Resolve and verify `refs/stable.json` for a brand-new root Session.
   * @param cwd - session working directory.
   * @param projectRoot - optional discovered project root containing `cwd`.
   * @returns disabled, baseline, or verified pinned snapshot.
   */
  resolveNewRoot(cwd: string, projectRoot?: string): Promise<ResolvedSessionPolicy> {
    if (this.lifetime.aborted) return Promise.reject(new Error('rsi-policy: service is disposed'))
    return resolveNewRootSessionPolicy(this.config, cwd, projectRoot)
  }

  /**
   * Re-verify a Session's pinned `policy/applied` digests on resume or fork without reading `stable`.
   * @param events - durable Session events from storage or fork seed.
   * @param cwd - session working directory.
   * @param projectRoot - optional discovered project root containing `cwd`.
   * @returns disabled, baseline, or verified pinned snapshot matching the recorded digests.
   */
  resolveExisting(
    events: readonly SessionEvent[],
    cwd: string,
    projectRoot?: string,
  ): Promise<ResolvedSessionPolicy> {
    if (this.lifetime.aborted) return Promise.reject(new Error('rsi-policy: service is disposed'))
    return resolveExistingSessionPolicy(this.config, events, cwd, projectRoot)
  }

  /**
   * Verify and inherit a parent Session's already-pinned snapshot for a delegated child Session.
   * @param parentSnapshot - verified snapshot pinned on the parent Session.
   * @param parentSessionId - parent Session identity.
   * @param cwd - child working directory.
   * @param projectRoot - optional discovered project root containing `cwd`.
   * @returns verified inherited policy resolution.
   */
  resolveInherited(
    parentSnapshot: PinnedPolicySnapshot,
    parentSessionId: SessionId,
    cwd: string,
    projectRoot?: string,
  ): Promise<ResolvedSessionPolicy> {
    if (this.lifetime.aborted) return Promise.reject(new Error('rsi-policy: service is disposed'))
    return resolveInheritedSessionPolicy(this.config, parentSnapshot, parentSessionId, cwd, projectRoot)
  }

  /**
   * Build the durable `policy/applied` audit event payload for a Session.
   * @param sessionId - owning Session identity.
   * @param resolution - non-disabled policy resolution.
   * @returns audit event payload ready for `Session.append`.
   */
  appliedEvent(
    sessionId: SessionId,
    resolution: Exclude<ResolvedSessionPolicy, { kind: 'disabled' }>,
  ): PolicyAppliedEventData {
    return buildPolicyAppliedEventData(sessionId, resolution)
  }

  /**
   * Render the advisory Stage-1 policy `UserMessage` if one is not already recorded on the surface.
   * @param snapshot - verified pinned snapshot for the active Session.
   * @param allowedTools - optional tool allowlist constraining rendered `toolGuidance`.
   * @returns durable `UserMessage`, or `undefined` when empty.
   */
  renderContext(
    snapshot: PinnedPolicySnapshot,
    allowedTools?: readonly string[],
  ): UserMessage | undefined {
    return renderPolicyContextMessage(snapshot, allowedTools)
  }

  /**
   * Render a neutral replacement `UserMessage` when visible tools strip all advisory sections from an inherited node.
   * @param snapshot - verified pinned snapshot for the active Session.
   * @returns durable `UserMessage` with empty policy sections.
   */
  renderClearedContext(snapshot: PinnedPolicySnapshot): UserMessage {
    return renderClearedPolicyContextMessage(snapshot)
  }

  /**
   * Narrow a `SessionEvent` to a durable advisory policy context `user/message`.
   * @param event - Session event on the surface or log prefix.
   * @returns true when the event was emitted by `@redspark/rsh-rsi-policy`.
   */
  isPolicyContextEvent(event: SessionEvent): event is Extract<SessionEvent, { type: 'user/message' }> {
    return event.type === 'user/message'
      && event.data.source.kind === 'plugin'
      && event.data.source.plugin === RSI_POLICY_CONTEXT_SOURCE
  }

  /**
   * Check whether a durable Session event stream already carries this package's context message.
   * @param events - Session events on the current surface or prefix.
   * @returns true when an advisory RSI policy context message is already persisted.
   */
  hasPersistedContextMessage(events: readonly SessionEvent[]): boolean {
    return events.some(event => this.isPolicyContextEvent(event))
  }
}

/** Native Host plugin providing `rsiPolicy` (disabled by default). */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-rsi-policy',
  targets: ['host'],
  requires: [],
  provides: ['rsiPolicy'],
  resolve(input) {
    const config = parseRsiPolicyConfig(input)
    return (context) => {
      context.provide('rsiPolicy', new NativeRsiPolicy(config, context.signal))
    }
  },
}
