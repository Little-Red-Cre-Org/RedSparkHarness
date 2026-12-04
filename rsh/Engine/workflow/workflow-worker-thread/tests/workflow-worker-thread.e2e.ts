/** Native worker workflow over real model calls, including a structured child result. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SessionId } from '@redspark/rsh-session/native'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-native-tools/native'
import { plugin as subagents } from '@redspark/rsh-native-subagent/native'
import { plugin as workflow } from '@redspark/rsh-workflow/native'
import { executeNativeWorkflow } from '@redspark/rsh-tool-workflow/native'
import { nativeDeepSeekHeadless } from '../../../../Modules/Official/llm/llm-deepseek/tests/native-headless-fixture.ts'
import { plugin as worker } from '../src/native.ts'

const script = `phase('Ask')
log('asking the prose child')
const prose = await agent('Reply with exactly one short sentence: what is 2 + 2?')
phase('Judge')
const judged = await agent(
  'Here is an answer to the question "what is 2+2": ' + prose
  + ' — report whether it contains the number 4 and your confidence between 0 and 1.',
  { schema: { type: 'object', properties: { containsFour: { type: 'boolean' }, confidence: { type: 'number' } }, required: ['containsFour'] } },
)
return { prose, containsFour: judged === null ? null : judged.containsFour }`

const selectedScript: NativePlugin = {
  name: 'worker-live-e2e-script', apiVersion: 1, targets: ['host'],
  requires: ['tools', 'workflow'], provides: [],
  resolve: () => (context) => {
    const workflow = context.require('workflow')
    context.effect(context.require('tools').register({
      schema: { name: 'check_arithmetic', description: 'Run the two-child arithmetic workflow.', parameters: { type: 'object' } },
      async execute(call) {
        const settled = await executeNativeWorkflow(workflow, {
          provider: 'worker-thread', toolName: call.name, promptOrder: 600, maxResultChars: 50000,
        }, {
          ...call, arguments: { script, meta: {
            name: 'e2e-worker-arithmetic', description: 'One prose child and one structured child.',
            phases: [{ title: 'Ask' }, { title: 'Judge' }],
          } },
        })
        return { content: [{ type: 'text', text: JSON.stringify(settled.result) }], isError: false, meta: settled }
      },
    }, context.scope))
  },
}

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('worker workflow engine with-key e2e', () => {
  it('runs a two-phase script and persists completion of both real children', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rsh-native-workflow-e2e-'))
    try {
      const fixture = await nativeDeepSeekHeadless({
        home, cwd: home, systemPrompt: 'Invoke check_arithmetic once when the user asks. Reply with its result.',
        plugins: [
          { plugin: subagents, config: { providerName: 'spawn' } },
          { plugin: workflow, config: undefined },
          { plugin: worker, config: { subagentProvider: 'spawn', disposeGraceMs: 5000 } },
          { plugin: selectedScript, config: undefined },
        ],
      })
      try {
        const result = await fixture.turn('Call check_arithmetic now.', { id: SessionId('workflow-e2e'), resume: false })
        expect(result.exitCode).toBe(0)
        const started = result.events.filter(event => event.type === 'tool-workflow/agent-start')
        expect(started.map(event => event.data.phase)).toEqual(['Ask', 'Judge'])
        expect(new Set(started.map(event => event.data.childId)).size).toBe(2)
        expect(result.events.filter(event => event.type === 'tool-workflow/agent-end').map(event => event.data.outcome))
          .toEqual(['completed', 'completed'])
        expect(result.events.find(event => event.type === 'tool-workflow/run-end')?.data.stopReason).toBe('completed')
        const checked = result.events.find(event => event.type === 'tool/result'
          && event.data.meta !== undefined && event.data.meta !== null && typeof event.data.meta === 'object' && 'agentsStarted' in event.data.meta)
        expect(checked?.data).toMatchObject({
          meta: { agentsStarted: 2, result: { prose: expect.stringMatching(/4|four/i) as unknown, containsFour: true } },
        })
      } finally {
        await fixture.close()
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }, 240_000)
})
