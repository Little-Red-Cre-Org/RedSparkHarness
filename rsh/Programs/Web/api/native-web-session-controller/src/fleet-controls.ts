/** Model-facing controls for creating and archiving children in the selected Web Fleet. */
import type { NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeSubagentOperations } from '@redspark/rsh-native-subagent'
import type { NativeValueToolContribution } from '@redspark/rsh-native-tools'
import { SessionId } from '@redspark/rsh-session/types'

/** Register management operations on the existing Tools registry.
 * @param context - Web Session controller scope owning the Fleet policy.
 * @param subagents - Session-backed Provider enforcing that policy.
 */
export function registerWebFleetTools(context: NativeContext, subagents: NativeSubagentOperations): void {
  const tools = context.optional('tools')
  if (tools === undefined) return
  const create: NativeValueToolContribution = {
    schema: {
      name: 'create_subagent',
      description: 'Assign a task to a continuable child Agent in your Fleet. Returns after the child accepts the task. Its result is delivered independently.',
      parameters: { type: 'object', additionalProperties: false, required: ['description', 'prompt'], properties: {
        description: { type: 'string' }, prompt: { type: 'string' },
      } },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
      render: (_call, value) => ({
        isError: false, content: [{ type: 'text', text: `Created child Agent ${(value as { id: string }).id}` }],
        meta: { kind: 'subagent', childSessionId: (value as { id: string }).id },
      }),
    },
    async execute(call) {
      const { description, prompt } = call.arguments as { description: string; prompt: string }
      if (description.trim() === '' || prompt.trim() === '') throw new Error('The child Agent name and task must be nonempty')
      const request = subagents.resolve({ agent: call.agent, session: call.session, label: description,
        prompt: [{ type: 'text', text: prompt }], options: { maxDepth: 3 },
        ...call.delegationContext === undefined ? {} : { delegationContext: call.delegationContext } })
      const { id } = await subagents.startContinuable(request, call.signal)
      return { id }
    },
  }
  const archive: NativeValueToolContribution = {
    schema: {
      name: 'archive_subagent',
      description: 'Close and archive one of your own direct child Agents after its descendants have settled. Its transcript stays readable.',
      parameters: { type: 'object', additionalProperties: false, required: ['agent_id'], properties: { agent_id: { type: 'string' } } },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['archived'], properties: { archived: { type: 'boolean' } } },
      render: () => ({ isError: false, content: [{ type: 'text', text: 'Child Agent archived' }] }),
    },
    async execute(call) {
      if (subagents.archive === undefined) throw new Error('This Provider cannot archive children')
      const { agent_id } = call.arguments as { agent_id: string }
      if (agent_id.trim() === '') throw new Error('The child Agent id must be nonempty')
      await subagents.archive({ agent: call.agent, session: call.session, target: SessionId(agent_id) }, call.signal)
      return { archived: true }
    },
  }
  for (const tool of [create, archive]) context.effect(tools.registerValueTool(tool, context.scope))
}
