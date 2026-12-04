/** Read an optional launch snapshot through a host-owned service accessor. */
import { createLaunchEnvironmentSnapshot, type LaunchEnvironmentSnapshot } from './native.ts'

export * from './native.ts'

/** Service key used to share the launch snapshot. */
export const RSH_LAUNCH_ENVIRONMENT_KEY = 'launchEnvironment'

/** Read access to the optional launch snapshot furnished by the host. */
export interface LaunchEnvironmentReader {
  /**
   * @param name - launch environment service key.
   * @returns the supplied snapshot or undefined.
   */
  get(name: typeof RSH_LAUNCH_ENVIRONMENT_KEY): LaunchEnvironmentSnapshot | undefined
}

/**
 * Resolve the selected launch snapshot, falling back to the inherited process environment.
 * @param reader - host accessor for the optional launch snapshot.
 * @returns the snapshot used to resolve user-facing values.
 */
export function launchEnvironmentOf(reader: LaunchEnvironmentReader): LaunchEnvironmentSnapshot {
  return reader.get(RSH_LAUNCH_ENVIRONMENT_KEY)
    ?? createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env as Record<string, string> }])
}
