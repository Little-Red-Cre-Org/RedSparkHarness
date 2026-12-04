import { ResourceOwner } from '@redspark/rsh-native-runtime'
import type { BrowserAuth } from '../src/host/browser-auth.ts'
import { HostConnectionRegistry } from '../src/host/host-core.ts'
import type { HostConnectionHandle } from '../src/rpc.ts'

/**
 * Bind the shared registry to a Native owner for direct /api dispatch tests.
 * @param auth - authorization double used by the shared handler.
 * @param maxRequestBodyBytes - optional buffered body limit for follow requests.
 * @returns the owner-bound handle and its asynchronous disposer.
 */
export function connectionFixture(auth: BrowserAuth, maxRequestBodyBytes?: number): {
  connection: HostConnectionHandle
  dispose: () => Promise<void>
} {
  const owner = new ResourceOwner()
  const registry = new HostConnectionRegistry([], auth, maxRequestBodyBytes)
  const connection = registry.forOwner({
    effect: setup => owner.effect(setup()),
    mount: () => { throw new Error('this fixture only dispatches shared /api requests') },
  })
  return { connection, dispose: () => owner.dispose() }
}
