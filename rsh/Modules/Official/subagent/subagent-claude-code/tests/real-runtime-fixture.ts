/** Managed Native subprocess fixture used by actual Claude SDK tests. */
import { vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as localSubprocess } from '@redspark/rsh-subprocess-local/native'
import type { SubprocessHandle, SubprocessOperations, SubprocessSpawnSpec } from '@redspark/rsh-subprocess/native'

/**
 * Mount the real local process owner and record the launched managed ranges.
 * @param hosts - owned Hosts to tear down after the test.
 * @param beforeSpawn - optional observation before forwarding a process request.
 * @returns selected subprocess operations and launch observations.
 */
export async function realRuntime(hosts: NativeHost[], beforeSpawn?: (spec: SubprocessSpawnSpec) => void) {
  const scope = new NativeScope()
  let subprocess: SubprocessOperations | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'capture-claude-subprocess', targets: ['host'], requires: ['subprocess'], provides: [],
    resolve: () => (context) => { subprocess = context.require('subprocess') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: localSubprocess, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (subprocess === undefined) throw new Error('missing Native subprocess')
  const selected = subprocess
  const handles: SubprocessHandle[] = []
  const spawnSpecs: SubprocessSpawnSpec[] = []
  const spawn = subprocess.spawn.bind(subprocess)
  vi.spyOn(selected, 'spawn').mockImplementation((spec) => {
    spawnSpecs.push(spec)
    beforeSpawn?.(spec)
    const handle = spawn(spec)
    handles.push(handle)
    return handle
  })
  return { subprocess: selected, handles, spawnSpecs }
}
