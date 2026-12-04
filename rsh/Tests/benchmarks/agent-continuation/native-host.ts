/** Native root execution for the isolated, built benchmark workers. */

import { brandString } from '@redspark/rsh-brand'
import { plugin as filesystem } from '@redspark/rsh-fs-local/native'
import { plugin as agents } from '@redspark/rsh-native-agent/native'
import { NativeHeadlessApplication, plugin as headless } from '@redspark/rsh-native-headless/native'
import { plugin as modelExecution } from '@redspark/rsh-native-model-execution/native'
import { plugin as prompts } from '@redspark/rsh-native-prompt/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { plugin as execution } from '@redspark/rsh-native-session-execution/native'
import type { NativeActiveSessionOperations, NativeRootExecutionOperations, NativeRootRouteId } from '@redspark/rsh-native-session-execution'
import { plugin as tools } from '@redspark/rsh-native-tools/native'
import { plugin as storage } from '@redspark/rsh-session-persistence-jsonl/native'

/** Configured route for isolated benchmark Sessions. */
export const BENCHMARK_ROUTE = brandString<NativeRootRouteId>('root')

/**
 * Start the built Native services and capture the selected root executor.
 * @param options - isolated workspace, logs, and deterministic model and tool Providers.
 * @returns the owned Host and its root executor after installation.
 */
export async function startBenchmarkHost(options: {
  readonly cwd: string
  readonly root: string
  readonly model: NativeServices['model']
  readonly tool?: Parameters<NativeServices['tools']['register']>[0]
}): Promise<{
  host: NativeHost
  rootExecution: NativeRootExecutionOperations
  app: NativeHeadlessApplication
  active: NativeActiveSessionOperations
}> {
  const scope = new NativeScope()
  let rootExecution: NativeRootExecutionOperations | undefined
  let app: NativeHeadlessApplication | undefined
  let active: NativeActiveSessionOperations | undefined
  const model = {
    apiVersion: 1, name: 'benchmark-model', targets: ['host'],
    requires: [], provides: ['model'],
    resolve: () => context => context.provide('model', options.model),
  } satisfies NativePlugin
  const capture = {
    apiVersion: 1, name: 'benchmark-services', targets: ['host'],
    requires: ['application', 'rootExecution', 'activeSessions', 'tools'], provides: [],
    resolve: () => (context) => {
      rootExecution = context.require('rootExecution')
      const application = context.require('application')
      if (!(application instanceof NativeHeadlessApplication)) throw new Error('Native benchmark requires Headless')
      app = application
      active = context.require('activeSessions')
      if (options.tool !== undefined) context.effect(context.require('tools').register(options.tool, scope))
    },
  } satisfies NativePlugin
  const host = new NativeHost(resolveInstallation([
    { plugin: filesystem, scope, config: { cwd: options.cwd } },
    { plugin: headless, scope, config: { cwd: options.cwd, provider: 'bench', model: 'bench',
      systemPrompt: 'Continue the synthetic benchmark.', builtinTools: false, maxSteps: 2 } },
    ...[agents, execution, modelExecution, prompts, tools, model, capture].map(plugin => ({ plugin, scope, config: undefined })),
    { plugin: storage, scope, config: { root: options.root, compression: 'zstd' } },
  ], 'host'))
  await host.start()
  if (rootExecution === undefined || app === undefined || active === undefined) {
    await host.stop()
    throw new Error('Native benchmark requires the selected root executor')
  }
  return { host, rootExecution, app, active }
}
