/** Native filesystem policy resolved for the calling Session. */
import { isAbsolute, resolve } from 'node:path'
import type { SandboxExecutionPolicy, SandboxMode } from '@redspark/rsh-sandbox/native-types'

import type { Session } from '@redspark/rsh-session/native'
import { explicitSandboxMode, type SessionSandboxPolicy } from '@redspark/rsh-sandbox/native'
import { writableRoots } from '@redspark/rsh-sandbox/roots'

export type { SandboxMode }
export { explicitSandboxMode }

/** Required deployment choices; the bridge never falls back to bare local storage. */
export interface Config {
  readonly mode: SandboxMode
  readonly workspaceRoot: string
}

/**
 * Validate explicit policy before any Provider is activated.
 * @param input - profile configuration value.
 * @returns immutable native policy configuration.
 */
export function resolveConfig(input: unknown): Config {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('native-sandbox-policy: configuration must be an object')
  const fields = input as Record<string, unknown>
  for (const key of Object.keys(fields)) {
    if (key !== 'mode' && key !== 'workspaceRoot') throw new Error(`native-sandbox-policy: unsupported configuration field ${key}`)
  }
  if (fields.mode !== 'read-only' && fields.mode !== 'workspace-write' && fields.mode !== 'danger-full-access') {
    throw new Error('native-sandbox-policy: mode must be read-only, workspace-write or danger-full-access')
  }
  if (typeof fields.workspaceRoot !== 'string' || !isAbsolute(fields.workspaceRoot)) {
    throw new Error('native-sandbox-policy: workspaceRoot must be an absolute path')
  }
  return Object.freeze({ mode: fields.mode, workspaceRoot: resolve(fields.workspaceRoot) })
}

/** Per-Session sandbox policy for filesystem and process Providers. */
export class NativeSandboxPolicy implements SessionSandboxPolicy {
  private readonly grants = new WeakMap<Session, Required<Pick<SandboxExecutionPolicy, 'additionalWritableRoots' | 'onProcessDrainFailure'>>>()

  constructor(readonly config: Config) {}

  /** Deployment mode advertised by a sandboxing filesystem. */
  get defaultMode(): SandboxMode { return this.config.mode }

  /**
   * Bind Host grants to a single live root Session with workspace-write policy.
   * @param session - exact Session admitted by the one-shot CLI.
   * @param roots - existing canonical writable directories.
   * @param onProcessDrainFailure - report an unconfirmed process drain to that invocation.
   * @returns removal of the Session's binding after settlement.
   */
  bindAdditionalWritableRoots(session: Session, roots: readonly string[], onProcessDrainFailure: (cause: unknown) => void): () => void {
    if ((session.header.delegationDepth ?? 0) !== 0 || session.header.origin === 'subagent' || this.grants.has(session)) {
      throw new Error('native-sandbox-policy: additionalWritableRoots requires an unbound root Session')
    }
    const standing = this.resolve({ session })
    if (standing.mode !== 'workspace-write') {
      throw new Error('native-sandbox-policy: additionalWritableRoots requires workspace-write mode')
    }
    writableRoots({ ...standing, additionalWritableRoots: roots })
    const unguard = session.onBeforeAppend((event) => {
      if (event.type === 'sandbox/mode' && event.data.mode !== 'workspace-write') {
        throw new Error('native-sandbox-policy: cannot change sandbox mode while additionalWritableRoots are bound')
      }
    })
    this.grants.set(session, { additionalWritableRoots: Object.freeze([...roots]), onProcessDrainFailure })
    return () => {
      unguard()
      this.grants.delete(session)
    }
  }

  /**
   * Use the Session workspace when present and the explicit deployment root otherwise.
   * @param request - optional current Session.
   * @returns the file-effect policy for one operation, including any bound Host grants.
   */
  resolve(request: { session?: Session } = {}): SandboxExecutionPolicy {
    const { session } = request
    const mode = session === undefined ? this.config.mode : explicitSandboxMode(session) ?? this.config.mode
    const grant = session === undefined ? undefined : this.grants.get(session)
    return { mode, workspaceRoot: session?.header.cwd ?? this.config.workspaceRoot,
      ...mode === 'workspace-write' ? grant : undefined }
  }
}

export { plugin } from './native.ts'
