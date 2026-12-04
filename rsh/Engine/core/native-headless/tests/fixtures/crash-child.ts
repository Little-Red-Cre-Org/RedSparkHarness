/** Run a Native turn until its model or tool crosses the durability barrier. */
import { writeFile } from 'node:fs/promises'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as policyPlugin } from '@redspark/rsh-fs-observation-policy/native'
import { plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as sessionExecutionPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { createUserMessage, ToolCallId, type StreamChunk } from '@redspark/rsh-llm/native'
import { SessionId, SessionSeq } from '@redspark/rsh-session/native'
import { plugin as appPlugin, type NativeHeadlessApplication } from '../../src/native.ts'

function waitForCrash(): Promise<never> {
  return new Promise(() => { setInterval(() => {}, 60_000) })
}

const [mode, root, marker, failpoint] = process.argv.slice(2)
if ((mode !== 'request' && mode !== 'tool') || root === undefined || marker === undefined) {
  throw new Error('usage: crash-child.ts <request|tool> <persistence-root> <marker> [reject]')
}

const scope = new NativeScope()
const model: NativePlugin = {
  apiVersion: 1, name: 'test-crash-model', targets: ['host'], requires: [], provides: ['model'],
  resolve: () => (context) => {
    context.provide('model', {
      async * stream(): AsyncIterable<StreamChunk> {
        if (mode === 'request') {
          await writeFile(marker, 'request-dispatched')
          await waitForCrash()
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield {
          type: 'block-end', index: 0,
          block: { type: 'tool-call', id: ToolCallId('crash-call'), name: 'crash_tool', arguments: '{}' },
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      },
    })
  },
}
let app: NativeHeadlessApplication | undefined
const capture: NativePlugin = {
  apiVersion: 1, name: 'test-crash-capture', targets: ['host'],
  requires: ['application', 'tools', 'activeSessions'], provides: [],
  resolve: () => (context) => {
    app = context.require('application') as NativeHeadlessApplication
    const registration = context.require('tools').register({
      schema: { name: 'crash_tool', description: 'Record an external effect.', parameters: { type: 'object', properties: {} } },
      async execute() {
        await writeFile(marker, 'tool-side-effect')
        return waitForCrash()
      },
    }, scope)
    context.effect(registration)
    if (failpoint !== 'reject') return
    const eventType = mode === 'request' ? 'request/context' : 'tool/call'
    let rejected = false
    context.effect(context.require('activeSessions').onAttached(async (owner) => {
      if (owner.checkpoint === undefined) throw new Error('Native checkpoint is unavailable')
      context.effect(owner.checkpoint(async (session) => {
        if (rejected || session.seq === 0 || session.eventAt(SessionSeq(session.seq - 1))?.type !== eventType) return
        rejected = true
        await writeFile(marker, 'checkpoint-refused')
        throw new Error('fixture rejected the durability checkpoint')
      }))
    }))
  },
}
const host = new NativeHost(resolveInstallation([
  { plugin: appPlugin, scope, config: { cwd: root, provider: 'crash', model: 'crash', systemPrompt: 'Use tools.' } },
  { plugin: agentPlugin, scope, config: undefined },
  { plugin: policyPlugin, scope, config: undefined },
  { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
  { plugin: storagePlugin, scope, config: { root, compression: 'none' } },
  { plugin: toolsPlugin, scope, config: undefined },
  { plugin: model, scope, config: undefined },
  { plugin: modelExecutionPlugin, scope, config: undefined },
  { plugin: sessionExecutionPlugin, scope, config: undefined },
  { plugin: capture, scope, config: undefined },
], 'host'))
await host.start()
if (app === undefined) throw new Error('Native crash application is unavailable')
const application = app
await host.run(scope, { kind: 'test-semantic-checkpoint' }, invocation => application.executeTurn({
  id: SessionId('semantic-checkpoint-crash'),
  resume: false,
  message: createUserMessage({ content: [{ type: 'text', text: 'exercise the crash boundary' }], source: { kind: 'user' } }),
}, invocation.signal))
throw new Error('Native crash fixture passed the selected failpoint')
