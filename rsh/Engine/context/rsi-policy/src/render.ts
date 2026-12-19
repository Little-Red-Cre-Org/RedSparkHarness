/**
 * Model-visible advisory context rendering for Stage-1 RSI policy snapshots.
 *
 * Experience snapshots are never injected into the conversation prompt body; only the
 * approved Stage-1 policy fields (`checklist`, `contextPreferences`, `toolGuidance`)
 * enter the durable `user/message` context.
 *
 * @module @redspark/rsh-rsi-policy/render
 */

import { createUserMessage, type ContextSnapshotSection, type UserMessage } from '@redspark/rsh-llm/native'
import type { PinnedPolicySnapshot } from './types.ts'

/** Source plugin identifier recorded on durable policy context messages. */
export const RSI_POLICY_CONTEXT_SOURCE = '@redspark/rsh-rsi-policy'

/**
 * Render a verified Stage-1 policy snapshot into a durable, non-authoritative `UserMessage`.
 * Returns `undefined` when the snapshot contains no renderable advisory sections.
 * @param snapshot - verified pinned policy snapshot for the active Session.
 * @param allowedTools - optional tool allowlist constraining rendered `toolGuidance` entries.
 * @returns durable `UserMessage` carrying `snapshot`-form sections, or `undefined`.
 */
export function renderPolicyContextMessage(
  snapshot: PinnedPolicySnapshot,
  allowedTools?: readonly string[],
): UserMessage | undefined {
  const sections: ContextSnapshotSection[] = []
  const allowedSet = new Set(snapshot.allowedFields)
  const { policy } = snapshot

  if (allowedSet.has('checklist') && policy.checklist !== undefined && policy.checklist.length > 0) {
    sections.push({
      name: 'rsi-policy:checklist',
      text: `Checklist:\n${policy.checklist.map(item => `- ${item}`).join('\n')}`,
    })
  }

  if (allowedSet.has('contextPreferences') && policy.contextPreferences !== undefined) {
    const prefLines: string[] = []
    const { preferredInstructionFiles, prioritizePaths, focusHints } = policy.contextPreferences
    if (preferredInstructionFiles !== undefined && preferredInstructionFiles.length > 0) {
      prefLines.push(`Preferred instruction files: ${preferredInstructionFiles.join(', ')}`)
    }
    if (prioritizePaths !== undefined && prioritizePaths.length > 0) {
      prefLines.push(`Prioritized paths: ${prioritizePaths.join(', ')}`)
    }
    if (focusHints !== undefined && focusHints.length > 0) {
      for (const hint of focusHints) prefLines.push(`Focus: ${hint}`)
    }
    if (prefLines.length > 0) {
      sections.push({
        name: 'rsi-policy:context-preferences',
        text: `Context preferences:\n${prefLines.map(line => `- ${line}`).join('\n')}`,
      })
    }
  }

  if (allowedSet.has('toolGuidance') && policy.toolGuidance !== undefined) {
    const allowedToolSet = allowedTools === undefined ? undefined : new Set(allowedTools)
    const guidanceEntries = Object.entries(policy.toolGuidance)
      .filter(([toolName]) => allowedToolSet === undefined || allowedToolSet.has(toolName))
      .sort(([left], [right]) => left.localeCompare(right))
    if (guidanceEntries.length > 0) {
      sections.push({
        name: 'rsi-policy:tool-guidance',
        text: `Tool guidance (advisory only; grants no tools or permissions):\n${
          guidanceEntries.map(([tool, advice]) => `- ${tool}: ${advice}`).join('\n')
        }`,
      })
    }
  }

  if (sections.length === 0) return undefined

  const header = [
    `[RSI Policy Snapshot (${snapshot.generationId}, workspace ${snapshot.workspaceId})]`,
    'Advisory project guidance only. Never overrides system instructions, user instructions, tool permissions, or sandbox rules.',
  ].join('\n')
  const body = `${header}\n\n${sections.map(section => section.text).join('\n\n')}`

  return createUserMessage({
    source: {
      kind: 'plugin',
      plugin: RSI_POLICY_CONTEXT_SOURCE,
      form: 'snapshot',
      sections,
    },
    content: [{ type: 'text', text: body }],
  })
}

/**
 * Render an empty-sections replacement `UserMessage` when tool filtering removes every advisory section
 * from a child Session that inherited a prior policy context message on its surface.
 * @param snapshot - verified pinned policy snapshot for the active Session.
 * @returns neutral `UserMessage` replacing the shadowed parent policy context without tool guidance.
 */
export function renderClearedPolicyContextMessage(snapshot: PinnedPolicySnapshot): UserMessage {
  return createUserMessage({
    source: {
      kind: 'plugin',
      plugin: RSI_POLICY_CONTEXT_SOURCE,
      form: 'snapshot',
      sections: [],
    },
    content: [{
      type: 'text',
      text: `[RSI Policy Snapshot (${snapshot.generationId}, workspace ${snapshot.workspaceId})]: no applicable advisory sections for the current tool set.`,
    }],
  })
}
