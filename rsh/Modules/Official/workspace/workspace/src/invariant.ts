/** Verify that the Native Workspace cache mirrors committed table membership. */
import type { NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type {} from '@redspark/rsh-storage-domain/native'
import type { WorkspaceRegistryRuntime } from './runtime.ts'
import { WorkspaceId } from './workspace-types.ts'

const PACKAGE_NAME = '@redspark/rsh-workspace'

/**
 * Check that Workspace entities are published and removed with their durable records.
 * @param invariants - Native invariant registry selected by the Host.
 * @param registry - Workspace authority whose entity cache is being checked.
 * @returns the disposer for the check and its registration.
 */
export const registerInvariant = (invariants: NativeInvariantRegistry, registry: Pick<WorkspaceRegistryRuntime, 'get'>): Promise<() => Promise<void>> =>
  invariants.register(PACKAGE_NAME, (host, fail) => {
    host.on('domain/changed', (change) => {
      if (change.domain !== 'workspace' || change.table !== 'workspaces') return
      const cached = registry.get(WorkspaceId(change.key)) !== undefined
      if (change.operation === 'deleted' && cached) {
        fail(`workspace record '${change.key}' was deleted while the registry cache still publishes it`)
      }
      if (change.operation === 'put' && !cached) {
        fail(`workspace record '${change.key}' landed durably without a matching entity in the registry cache`)
      }
    })
  })
