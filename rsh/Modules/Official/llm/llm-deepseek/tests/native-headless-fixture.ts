/** Key-gated integration composition through the Native Program and official adapter. */

import { join } from 'node:path'
import { plugin as credentials } from '@redspark/rsh-credentials-local/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { plugin as agents } from '@redspark/rsh-native-agent/native'
import { NativeHeadlessApplication, plugin as application, type NativeTurnRequest } from '@redspark/rsh-native-headless/native'
import { plugin as modelExecution } from '@redspark/rsh-native-model-execution/native'
import { plugin as promptSections } from '@redspark/rsh-native-prompt/native'
import { NativeHost, NativeScope, resolveInstallation, type InstallationRequest, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as activeSessions } from '@redspark/rsh-native-session-execution'
import { plugin as tools } from '@redspark/rsh-native-tools/native'
import { plugin as persistence } from '@redspark/rsh-session-persistence-jsonl/native'
import type { SessionEvent } from '@redspark/rsh-session/native'
import { plugin as deepseek } from '../src/native.ts'

/** Mount the actual Program and its test-selected capabilities over the real official provider.
 * @param options - isolated work paths, test installations, and one set of model and Program controls.
 * @returns durable turn access and exact installation teardown.
 */
export async function nativeDeepSeekHeadless(options: {
  home: string
  cwd: string
  systemPrompt: string
  modelConfig?: unknown
  environment?: Record<string, string | undefined>
  appConfig?: Record<string, unknown>
  plugins?: readonly Omit<InstallationRequest, 'scope'>[]
}) {
  const scope = new NativeScope()
  let app: NativeHeadlessApplication | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'deepseek-headless-test-observer', targets: ['host'],
    requires: ['application'], provides: [],
    resolve: () => (context) => {
      const selected = context.require('application')
      if (!(selected instanceof NativeHeadlessApplication)) throw new Error('missing Native Headless Program')
      app = selected
    },
  }
  const launchValues = {
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
    ...options.environment, RSH_HOME: options.home,
  }
  const values = Object.fromEntries(Object.entries(launchValues).filter((entry): entry is [string, string] => entry[1] !== undefined))
  const environment = launchEnvironmentProvider(createLaunchEnvironmentSnapshot([{ source: 'process', values }]))
  const rows = [
    ...[agents, activeSessions, modelExecution, promptSections, tools, capture, environment]
      .map(plugin => ({ plugin, scope, config: undefined })),
    { plugin: credentials, scope, config: { rshHome: options.home, watch: false } },
    { plugin: localFilesystemPlugin, scope, config: { cwd: options.cwd } },
    { plugin: persistence, scope, config: { root: join(options.home, 'sessions'), compression: 'none' } },
    { plugin: deepseek, scope, config: options.modelConfig },
    { plugin: application, scope, config: {
      cwd: options.cwd, systemPrompt: options.systemPrompt, provider: 'deepseek-official', model: 'deepseek-v4-flash',
      maxSteps: 7, builtinTools: false, ...options.appConfig,
    } },
    ...(options.plugins ?? []).map(row => ({ ...row, scope })),
  ]
  const host = new NativeHost(resolveInstallation(rows, 'host'))
  await host.start()
  if (app === undefined) {
    await host.stop()
    throw new Error('Native Headless Program was not published')
  }
  const selected = app
  return {
    app: selected,
    scope,
    close: () => host.stop(),
    async turn(text: string, options: Omit<NativeTurnRequest, 'message' | 'onEvent'>) {
      const events: SessionEvent[] = []
      const result = await selected.executeTurn({
        ...options, message: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
        onEvent: (event) => { events.push(event) },
      }, new AbortController().signal)
      return { ...result, events }
    },
  }
}
