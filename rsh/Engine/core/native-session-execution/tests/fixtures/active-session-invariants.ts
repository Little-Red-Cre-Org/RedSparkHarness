/** Native diagnostic installers exercised against attached Session identities. */
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as invariantsPlugin, type NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { NativeActiveSessionRegistry, type NativeActiveSessionOperations, type NativeActiveSessionOwner } from '../../src/index.ts'

type Installer = (invariants: NativeInvariantRegistry, sessions: NativeActiveSessionOperations) => Promise<() => Promise<void>>

/** Start the diagnostic registry with real Agent and Session ownership.
 * @param invariant - package companion to install on demand.
 * @returns exact attach, install, and teardown operations for the test.
 */
export async function activeSessionInvariantFixture(invariant: Installer) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const active = new NativeActiveSessionRegistry(agents)
  let install: (() => Promise<() => Promise<void>>) | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'active-session-invariant-test', targets: ['host'], requires: ['invariants'], provides: [],
    resolve: () => (context) => {
      context.own(async () => { await active.dispose(); await agents.dispose() })
      install = async () => {
        const release = await invariant(context.require('invariants'), active)
        context.own(release)
        return release
      }
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: invariantsPlugin, scope, config: { enabled: true } }, { plugin: capture, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (install === undefined) throw new Error('Native diagnostic registry unavailable')
  const attach = async (session: Session): Promise<() => Promise<void>> => {
    const agent = { id: NativeAgentId(session.id), scope }
    const unregister = agents.register(agent)
    try {
      const unsupported = (): never => { throw new Error('Diagnostic fixture has no durable writer or inbox') }
      const owner: NativeActiveSessionOwner = {
        agent, session, invocation: 'root', writerAvailable: true, inheritedEventCount: session.inheritedEventCount,
        append: session.append.bind(session), appendBatch: session.appendBatch.bind(session),
        flush: unsupported, readEvents: unsupported, readCommittedEvents: unsupported,
        messages: unsupported, enqueue: unsupported, editPendingText: unsupported, promotePending: unsupported,
        remove: unsupported, retain: unsupported, retainBackground: unsupported, onEvent: unsupported,
        onIdle: unsupported, beforeStep: unsupported,
      }
      const detach = await active.register(owner)
      return async () => { await detach(); await unregister() }
    } catch (error: unknown) {
      await unregister()
      throw error
    }
  }
  return {
    attach,
    install,
    create: async (id: string): Promise<Session> => {
      const session = Session.create(SessionId(id))
      await attach(session)
      return session
    },
    close: () => host.stop(),
  }
}
