/** Native tool-registry fixture using the real local filesystem and observation policy. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import type { FileSystemOperations } from '@redspark/rsh-fs/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as observationPlugin } from '@redspark/rsh-fs-observation-policy/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeToolExecution, NativeToolRegistry, NativeToolResult } from '@redspark/rsh-native-tools'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { plugin } from '../src/native.ts'

/**
 * Install the file suite in one isolated workspace and expose its real execution entry.
 * @param config - tool plugin configuration.
 * @param extra - optional provider installations in this test Host.
 * @returns workspace, Session factory, tool calls, and exact teardown.
 */
export async function startFileTools(
  config?: unknown,
  extra: (cwd: string) => Array<{ plugin: NativePlugin; config: unknown }> = () => [],
) {
  const cwd = await mkdtemp(join(tmpdir(), 'rsh-native-file-tools-'))
  const scope = new NativeScope()
  const fileTools = { plugin, scope, config }
  let agents!: NativeAgentRegistry
  let tools!: NativeToolRegistry
  let fs!: FileSystemOperations
  const capture: NativePlugin = {
    apiVersion: 1, name: 'file-tools-test-capture', targets: ['host'], requires: ['agents', 'tools', 'fs'], provides: [],
    resolve: () => (context) => { agents = context.require('agents'); tools = context.require('tools'); fs = context.require('fs') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentsPlugin, scope, config: undefined }, { plugin: toolsPlugin, scope, config: undefined },
    { plugin: localFilesystemPlugin, scope, config: { cwd } }, { plugin: observationPlugin, scope, config: undefined },
    ...extra(cwd).map(entry => ({ ...entry, scope })), fileTools, { plugin: capture, scope, config: undefined },
  ], 'host'))
  try {
    await host.start()
    const agent = { id: NativeAgentId('file-tools'), scope: new NativeScope(scope) }
    const releaseAgent = agents.register(agent)
    const withSession = (name: string, workspace = cwd): Session => {
      const id = SessionId(name)
      return Session.create(id, undefined, {
        id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, cwd: workspace,
      })
    }
    const session = withSession('file-tools')
    let sequence = 0
    return {
      cwd, tools, fs, host, scope, session, withSession,
      removeToolSuite: () => host.remove(fileTools),
      call(name: string, args: unknown, owner = session, signal = new AbortController().signal): Promise<NativeToolResult> {
        const call: NativeToolExecution = {
          agent, session: owner, callId: ToolCallId(`native-file-${++sequence}`), name, arguments: args, signal,
          appendEvent: async (type, data, ...opts) => owner.append(type, data, ...opts),
        }
        return tools.execute(call)
      },
      async close() {
        try { await releaseAgent() } finally {
          try { await host.stop() } finally { await rm(cwd, { recursive: true, force: true }) }
        }
      },
    }
  } catch (error: unknown) {
    try { await host.stop() } finally { await rm(cwd, { recursive: true, force: true }) }
    throw error
  }
}

/**
 * Read model-visible text in a rendered tool result.
 * @param result - the result returned by Native tool execution.
 * @returns the concatenated text blocks in result order.
 */
export function resultText(result: NativeToolResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}
