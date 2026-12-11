/** Command execution definition shared by Native shell Providers. */
import type { SandboxExecutionPolicy, SandboxMode } from '@redspark/rsh-sandbox/native-types'
import type { ShellExecRequest, ShellExecSpec, ShellProcess, ShellRunResult } from './types.ts'
import type {} from '@redspark/rsh-native-runtime'

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { shell: ShellOperations }
}

export { RSH_ENV_PREFIX } from './types.ts'
export type {
  ShellExecRequest, ShellExecSpec, ShellProcess, ShellProcessRead,
  ShellProcessStatus, ShellRunResult, ShellSandboxInfo,
  CollectedOutput, RshEnvironment, RshEnvironmentKey,
} from './types.ts'
export { parseExitStatus } from './render.ts'
export { canonicalShellResult } from './result.ts'
export {
  attachForegroundSpill,
  collectorLossNotice,
  foregroundRenderRecord,
  foregroundResult,
  rememberForegroundRender,
  streamTruncationNotice,
} from './collector-spill.ts'
export type { ForegroundRenderRecord } from './collector-spill.ts'
export type { ParsedExitStatus } from './render.ts'

/** Resolved foreground and background shell operations. */
export interface ShellOperations {
  /** Configured default mode, absent for an executor without confinement. */
  readonly sandboxMode: SandboxMode | undefined
  /**
   * Verify this executor can confine and drain a foreground command with additional writable roots.
   * @param policy - exact Session policy the tool will pass on execution.
   */
  assertOneShotConfinement?(policy: SandboxExecutionPolicy): void
  /** Apply configured defaults and caps before any command runs. */
  resolve(request: ShellExecRequest): ShellExecSpec
  /** Run a resolved command; nonzero exits, timeout, and abort resolve as results. */
  run(spec: ShellExecSpec): Promise<ShellRunResult>
  /** Start a resolved command without an executor timeout.
   * @param spec - resolved shell command.
   * @returns the immediate handle; its completion awaits subprocess cleanup.
   */
  start(spec: ShellExecSpec): ShellProcess
}
