/** Cordis-free process-confinement types, path rules, and unavailable error. */
import { HarnessError } from '@redspark/rsh-errors'
import type {} from '@redspark/rsh-native-runtime'
import { SessionSeq, type Session } from '@redspark/rsh-session/native'
import type { ConfinedArgv, ConfinedSandboxMode, SandboxExecutionPolicy, SandboxMode, SandboxPolicy } from './native-types.ts'

/** Filesystem confinement selected by the Host for the calling Session. */
export interface SessionSandboxPolicy {
  /** Configured mode used before a Session selects an explicit mode. */
  readonly defaultMode: SandboxMode
  /**
   * Bind Host-declared writable directories to the exact root Session for a one-shot invocation.
   * @param session - root Session admitted by the CLI application.
   * @param roots - existing canonical directories to grant under workspace-write.
   * @param onProcessDrainFailure - mark the CLI invocation failed if process quiescence is unconfirmed.
   * @returns a release callback that removes this binding.
   */
  bindAdditionalWritableRoots?(session: Session, roots: readonly string[], onProcessDrainFailure: (cause: unknown) => void): () => void
  /** Resolve the Session mode and workspace, with configured defaults when absent.
   * @param request - optional Session to inspect.
   * @returns the effective mode and writable-directory policy for the operation.
   */
  resolve(request?: { session?: Session }): SandboxExecutionPolicy
}

const sessionModes = new WeakMap<Session, { nextSeq: number; mode: SandboxMode | undefined }>()

function isSandboxMode(value: unknown): value is SandboxMode {
  return value === 'read-only' || value === 'workspace-write' || value === 'danger-full-access'
}

function sessionMode(session: Session): SandboxMode | undefined {
  const state = sessionModes.get(session) ?? { nextSeq: 0, mode: undefined }
  for (; state.nextSeq < session.seq; state.nextSeq += 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Native policy reads the live Session log; a projection Provider is not required.
    const event = session.eventAt(SessionSeq(state.nextSeq))
    if (event?.type === 'sandbox/mode') {
      const mode = (event.data as { mode?: unknown } | undefined)?.mode
      if (!isSandboxMode(mode)) {
        throw new Error(`sandbox/mode event ${event.seq} has an invalid mode`)
      }
      state.mode = mode
    }
  }
  sessionModes.set(session, state)
  return state.mode
}

/**
 * Latest explicit `sandbox/mode` recorded on a Session.
 * @param session - the Session whose logged mode is requested.
 * @returns that mode, or `undefined` when the Session never recorded one.
 * @throws when recorded policy data has an invalid mode.
 */
export function explicitSandboxMode(session: Session): SandboxMode | undefined {
  return sessionMode(session)
}

/** Native service implemented by a process-confinement Provider. */
export interface ProcessSandbox {
  /**
   * Wrap exact argv under a per-call file policy or fail closed.
   * @param argv - original program and arguments.
   * @param policy - complete confined policy for this call.
   * @returns enforcing runner argv and classification facts.
   */
  confine(argv: readonly string[], policy: SandboxPolicy): ConfinedArgv
  /**
   * Confine a fixed child runtime while exposing its selected cwd and private home.
   * The launcher-owned `privateHome` is an additional writable path. Existing
   * policy grants, including backend-managed temporary paths, remain in force.
   * The selected cwd is visible and read-only unless an existing policy grant
   * contains it.
   * @param argv - the exact child program and arguments.
   * @param policy - the child's resolved file-effect policy.
   * @param paths - canonical child cwd and launcher-owned private home.
   * @returns enforcing runner argv and classification facts.
   */
  confineChildProcess(argv: readonly string[], policy: SandboxPolicy, paths: ProcessSandboxChildPaths): ConfinedArgv
  /**
   * Prepare and return the existing per-session writable temp root for a policy, when this backend owns one.
   * @param policy - complete workspace-write policy for the owning session.
   * @returns the runner temp root reused by {@link confine}, or `undefined` when this backend does not expose one.
   */
  prepareWritableTempRoot?(policy: SandboxPolicy): string | undefined
}

/** Canonical paths required to start one confined SDK child. */
export interface ProcessSandboxChildPaths {
  /** Existing canonical directory used as the child's process cwd. */
  cwd: string
  /** Existing canonical directory created and owned by the child launcher. */
  privateHome: string
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    /** Filesystem confinement policy for the selected Session. */
    sandboxPolicy: SessionSandboxPolicy
    /** Selected process-confinement Provider for the current native scope. */
    sandbox: ProcessSandbox
  }
}

export { canonicalPath, writableRoots } from './roots.ts'
export { classifyRunnerFailure, isRunnerSpawnFailure } from './runner-failure.ts'
export {
  ESCALATION_TARGETS, WIDER_MODES, approveEscalation,
  escalationHintMarker, sandboxDenialMarker, validateEscalationArgs,
} from './escalation.ts'
export type { EscalationApproval, EscalationApprover, EscalationOutcome, EscalationRequest } from './escalation.ts'
export type {
  ConfinedArgv,
  ConfinedSandboxMode,
  RunnerFailureRule,
  SandboxEnforcement,
  SandboxExecutionPolicy,
  SandboxMode,
  SandboxPolicy,
} from './native-types.ts'

/**
 * Check runner exit evidence after the subprocess Provider confirms its managed range exited.
 * @param ownership - the selected runner's per-spawn ownership guarantee.
 * @param outcome - direct runner outcome, if one was observed.
 * @returns whether the observed exit and range completion prove quiescence.
 */
export function confirmsOwnedProcessExit(ownership: NonNullable<ConfinedArgv['processOwnership']>,
  outcome: { exitCode: number | null; signal: NodeJS.Signals | null } | undefined): boolean {
  if (outcome === undefined) return false
  // Bubblewrap's own namespace init stays in the managed range through kernel namespace shutdown.
  if (ownership.kind === 'pid-namespace') return outcome.exitCode !== null || outcome.signal !== null
  return outcome.signal === null && outcome.exitCode !== null
    && outcome.exitCode !== ownership.unconfirmedExitCode
}

/** Error code for a confined mode with no usable process-sandbox backend. */
export const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE'

/** A requested confined mode cannot run without weakening its file policy. */
export class SandboxUnavailableError extends HarnessError {
  /**
   * @param mode - the file-effect mode that could not be enforced.
   * @param detail - optional failure reported by the selected runner.
   */
  constructor(mode: ConfinedSandboxMode, detail?: string) {
    super(
      `sandbox mode "${mode}" is requested but no sandbox backend is usable on this host; `
      + 'refusing to run the command unconfined. Install bubblewrap or run a Landlock-enforcing '
      + 'kernel (Linux), ensure sandbox-exec is usable (macOS), or ensure the ACL '
      + 'restricted-token runner can start (Windows) — otherwise switch the consumer to '
      + 'danger-full-access.'
      + (detail === undefined ? '' : ` Runner failure: ${detail}`),
      SANDBOX_UNAVAILABLE,
    )
    this.name = 'SandboxUnavailableError'
  }
}
