/** Program-owned immutable Workspace routes; directory choice never changes filesystem or policy Providers. */
import { realpathSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, resolve, parse } from 'node:path'
import { brandString } from '@redspark/rsh-brand'
import type { FileSystemOperations } from '@redspark/rsh-fs/native'
import type { Workspace, WorkspaceId } from '@redspark/rsh-workspace-definition'
import type { SessionSandboxPolicy } from '@redspark/rsh-sandbox/native'
import type { NativeRootRoute, NativeRootRouteId } from '@redspark/rsh-native-session-execution'

/** Explicit deployment admission for dynamic routes, separate from operation permission. */
export interface NativeWorkspaceRouteConfiguration {
  readonly maxRoutes: number
  readonly allowedRoots: readonly string[]
}

/** Validate deployment inputs without opening or advertising a dynamic route.
 * @param input - profile configuration value.
 * @returns immutable positive capacity and absolute directory admission roots.
 */
export function resolveWorkspaceRouteConfiguration(input: unknown): NativeWorkspaceRouteConfiguration {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('workspaceRoutes must be an object')
  const value = input as Record<string, unknown>
  if (Object.keys(value).some(key => key !== 'maxRoutes' && key !== 'allowedRoots')) throw new Error('workspaceRoutes contains an unknown field')
  if (typeof value.maxRoutes !== 'number' || !Number.isSafeInteger(value.maxRoutes) || value.maxRoutes <= 0) throw new Error('workspaceRoutes.maxRoutes must be a positive safe integer')
  const candidates: unknown = value.allowedRoots
  if (!Array.isArray(candidates) || candidates.length === 0) throw new Error('workspaceRoutes.allowedRoots must contain absolute directories')
  const allowedRoots: string[] = []
  for (const candidate of candidates) {
    const path: unknown = candidate
    if (typeof path !== 'string' || !isAbsolute(path)
      || process.platform === 'win32' && ['/', '\\'].includes(parse(path).root)) throw new Error('workspaceRoutes.allowedRoots must contain absolute directories')
    allowedRoots.push(path)
  }
  return Object.freeze({ maxRoutes: value.maxRoutes, allowedRoots: Object.freeze(allowedRoots) })
}

const within = (root: string, path: string): boolean => {
  const difference = relative(root, path)
  return difference === '' || !isAbsolute(difference) && difference !== '..' && !difference.startsWith('../') && !difference.startsWith('..\\')
}

const posixSystemDirectories = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/sbin', '/sys', '/usr', '/var',
  '/System', '/Library', '/private/etc', '/private/var']
const windowsSystemDirectories = ['windows', 'program files', 'program files (x86)', 'programdata']

/**
 * Apply the local system-directory exclusions used for workspace authority.
 * @param path - a canonical absolute filesystem path.
 * @returns whether the path belongs to a system directory or is a filesystem root.
 */
export function isProtectedSystemDirectory(path: string): boolean {
  if (parse(path).root === path) return true
  if (process.platform === 'win32') {
    // Drive and UNC roots alike, so \\host\C$\Windows is still protected.
    const root = parse(path).root
    return windowsSystemDirectories.some(name => within(resolve(root, name).toLowerCase(), path.toLowerCase()))
  }
  // The user temp tree (macOS keeps it under /private/var/folders) stays usable; /private itself is a parent only.
  if (within(realpathSync(tmpdir()), path)) return false
  return path === '/private' || posixSystemDirectories.some(root => within(root, path))
}

interface WorkspaceRouteRegistry {
  get(id: WorkspaceId): Workspace | undefined
  create?(path: string): Promise<Workspace>
}

/** One Program route map with owned selection cancellation and bounded dynamic capacity. */
export class NativeWorkspaceRoutes {
  private readonly selected = new Map<NativeRootRouteId, Readonly<NativeRootRoute>>()
  private readonly pending = new Map<WorkspaceId, Set<Promise<Readonly<NativeRootRoute>>>>()
  private readonly pendingPaths = new Map<string, Promise<Readonly<NativeRootRoute>>>()
  private readonly pendingCanonicalPaths = new Map<string, Promise<Readonly<NativeRootRoute>>>()
  private readonly releasing = new Set<NativeRootRouteId>()
  private readonly releases = new Set<Promise<void>>()
  private readonly controller = new AbortController()
  private closing: Promise<void> | undefined

  /**
   * @param base - Program configuration and policy scope already selected by assembly.
   * @param configuration - explicit capacity and directory admission roots; absent disables dynamic selection.
   * @param registry - the existing Workspace directory authority, never another Workspace store.
   * @param fs - selected filesystem used to verify that its execution path matches the registered directory.
   * @param policy - existing scoped confinement configuration; selection never changes it.
   * @param lifetime - Program shutdown cancellation.
   * @param busy - whether Agent, writer or admission ownership prevents route release.
   */
  constructor(private readonly base: Readonly<NativeRootRoute>,
    private readonly configuration: NativeWorkspaceRouteConfiguration | undefined,
    private readonly registry: WorkspaceRouteRegistry | undefined, private readonly fs: Pick<FileSystemOperations, 'resolve' | 'processPath' | 'sandboxMode'>,
    private readonly policy: SessionSandboxPolicy | undefined, private readonly lifetime: AbortSignal,
    private readonly busy: (route: NativeRootRouteId) => boolean) {
    if (configuration !== undefined && registry === undefined) throw new Error('workspaceRoutes requires the Workspace Registry')
  }

  /** Resolve one already advertised immutable route.
   * @param id - branded Program route identity.
   * @returns the base or selected route; unknown references throw.
   */
  resolve(id: NativeRootRouteId): Readonly<NativeRootRoute> {
    this.assertOpen()
    if (this.releasing.has(id)) throw new Error('Workspace route is busy')
    const route = id === this.base.id ? this.base : this.selected.get(id)
    if (route === undefined) throw new Error('native-headless: unknown root route')
    return route
  }

  /** Read currently advertised dynamic routes without opening or updating anything.
   * @returns immutable configurations in acceptance order; disabled selection advertises none.
   */
  list(): readonly Readonly<NativeRootRoute>[] { this.assertOpen(); return [...this.selected.values()] }

  /** Validate the registered directory and publish one immutable route through the same Program.
   * @param baseRoute - explicit configured route whose model and policy scope remain selected.
   * @param workspaceId - existing branded Workspace identity; no arbitrary cwd is accepted.
   * @param caller - authenticated caller cancellation composed with Program lifetime.
   * @returns accepted route after directory, policy, capacity and cancellation checks.
   */
  select(baseRoute: NativeRootRouteId, workspaceId: WorkspaceId, caller: AbortSignal,
    trusted = false): Promise<Readonly<NativeRootRoute>> {
    this.assertOpen()
    if (baseRoute !== this.base.id) throw new Error('workspace selection requires the configured base route')
    if (this.configuration === undefined || this.registry === undefined) throw new Error('Workspace route selection is disabled')
    const routeId = brandString<NativeRootRouteId>(JSON.stringify([this.base.id, workspaceId]))
    if (this.releasing.has(routeId)) throw new Error('Workspace route is busy')
    const signal = AbortSignal.any([caller, this.lifetime, this.controller.signal])
    signal.throwIfAborted()
    const operation = this.admit(workspaceId, this.configuration, this.registry, signal, trusted)
    let owned = this.pending.get(workspaceId)
    if (owned === undefined) { owned = new Set(); this.pending.set(workspaceId, owned) }
    owned.add(operation)
    const settle = () => { owned.delete(operation); if (owned.size === 0) this.pending.delete(workspaceId) }
    void operation.then(settle, settle)
    return operation
  }

  /** Create or reuse an admitted Workspace route without consuming capacity for a route already selected.
   * @param baseRoute - configured route whose model and policy scope remain selected.
   * @param path - absolute directory requested for the Workspace.
   * @param caller - request cancellation composed with Program lifetime.
   * @returns the selected route after Workspace and path admission.
   */
  createWorkspace(baseRoute: NativeRootRouteId, path: string, caller: AbortSignal, trusted = false): Promise<Readonly<NativeRootRoute>> {
    this.assertOpen()
    if (baseRoute !== this.base.id) throw new Error('workspace creation requires the configured base route')
    if (this.configuration === undefined || this.registry?.create === undefined) {
      throw new Error('Workspace route creation is unavailable')
    }
    const signal = AbortSignal.any([caller, this.lifetime, this.controller.signal])
    signal.throwIfAborted()
    const current = this.pendingPaths.get(path)
    if (current !== undefined) return current
    const pending = Promise.withResolvers<Readonly<NativeRootRoute>>()
    this.pendingPaths.set(path, pending.promise)
    void this.createAccepted(baseRoute, path, signal, pending.promise, trusted).then(pending.resolve, pending.reject)
    const settle = (): void => { if (this.pendingPaths.get(path) === pending.promise) this.pendingPaths.delete(path) }
    void pending.promise.then(settle, settle)
    return pending.promise
  }

  private async createAccepted(baseRoute: NativeRootRouteId, path: string, signal: AbortSignal,
    operation: Promise<Readonly<NativeRootRoute>>, trusted: boolean): Promise<Readonly<NativeRootRoute>> {
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute')
    const canonical = await realpath(path)
    // Trust was confirmed for this exact canonical path; a target that changed since must be confirmed again.
    if (trusted && canonical !== path) throw new Error('Workspace is outside the configured allowed roots')
    const configuration = this.configuration
    if (configuration === undefined) throw new Error('Workspace route creation is unavailable')
    await this.validatePath(canonical, configuration, signal, trusted)
    signal.throwIfAborted()
    this.assertOpen()
    const registry = this.registry
    if (registry?.create === undefined) throw new Error('Workspace route creation is unavailable')
    const current = this.pendingCanonicalPaths.get(canonical)
    if (current !== undefined) return current
    const existing = [...this.selected.values()].find(route => route.configuration.cwd === canonical)
    if (existing?.workspaceId !== undefined) return this.select(baseRoute, existing.workspaceId, signal, trusted)
    if (this.routeCapacityUsed() >= configuration.maxRoutes) throw new Error('Workspace route capacity is exhausted')
    this.pendingCanonicalPaths.set(canonical, operation)
    try {
      // Workspace creation is the durable commit point after canonical path and sandbox admission.
      // Later Session failure releases this temporary route but retains valid Workspace metadata.
      const workspace = await registry.create(canonical)
      if (trusted && workspace.path !== canonical) throw new Error('Workspace is outside the configured allowed roots')
      return await this.select(baseRoute, workspace.id, signal, trusted)
    } finally {
      if (this.pendingCanonicalPaths.get(canonical) === operation) this.pendingCanonicalPaths.delete(canonical)
    }
  }

  private async admit(id: WorkspaceId, configuration: NativeWorkspaceRouteConfiguration,
    registry: WorkspaceRouteRegistry, signal: AbortSignal, trusted: boolean): Promise<Readonly<NativeRootRoute>> {
    const workspace = registry.get(id)
    if (workspace === undefined) throw new Error('unknown Workspace identity')
    if (await workspace.status() !== 'ok') throw new Error('Workspace directory is unavailable')
    const path = await realpath(workspace.path)
    if (path !== workspace.path || !(await stat(path)).isDirectory()) throw new Error('Workspace directory identity changed')
    await this.validatePath(path, configuration, signal, trusted)
    signal.throwIfAborted()
    this.assertOpen()
    if (registry.get(id) !== workspace) throw new Error('Workspace was removed during route selection')
    const routeId = brandString<NativeRootRouteId>(JSON.stringify([this.base.id, id]))
    const existing = this.selected.get(routeId)
    if (existing !== undefined) {
      if (existing.configuration.cwd !== path) throw new Error('Workspace route directory changed')
      return existing
    }
    if (this.routeCapacityUsed(path) >= configuration.maxRoutes) throw new Error('Workspace route capacity is exhausted')
    const route: Readonly<NativeRootRoute> = Object.freeze({ id: routeId, workspaceId: id,
      configuration: Object.freeze({ ...this.base.configuration, cwd: path }) })
    this.selected.set(routeId, route)
    return route
  }

  private routeCapacityUsed(excludingPath?: string): number {
    const selectedPaths = new Set([...this.selected.values()].map(route => route.configuration.cwd))
    const pendingRoutes = [...this.pendingCanonicalPaths.keys()].filter(path => path !== excludingPath && !selectedPaths.has(path))
    return this.selected.size + pendingRoutes.length
  }

  private async validatePath(path: string, configuration: NativeWorkspaceRouteConfiguration, signal: AbortSignal,
    trusted: boolean): Promise<void> {
    if (!isAbsolute(path) || !(await stat(path)).isDirectory()) throw new Error('Workspace path must be an existing absolute directory')
    if (isProtectedSystemDirectory(path)) throw new Error('Workspace is a protected system directory')
    const roots = await Promise.all(configuration.allowedRoots.map(async (root) => {
      const canonical = await realpath(root)
      if (!(await stat(canonical)).isDirectory()) throw new Error('Workspace allowed root is not a directory')
      return canonical
    }))
    if (!trusted && !roots.some(root => within(root, path))) throw new Error('Workspace is outside the configured allowed roots')
    if (this.fs.sandboxMode !== undefined && this.policy === undefined) throw new Error('confined Workspace routing requires its selected sandbox policy')
    const target = await this.fs.resolve(path, { cwd: this.base.configuration.cwd, signal })
    if (resolve(this.fs.processPath(target)) !== resolve(path)) throw new Error('Workspace requires a matching filesystem execution directory')
    signal.throwIfAborted()
  }

  /** Retire quiescent route-owned Sessions before withdrawing a dynamic route.
   * Resolution is blocked during cleanup; failure keeps the route selected.
   * @param id - selected dynamic route identity; the base route cannot be released.
   * @param retire - cleanup for idle Sessions that have no live Program ownership.
   */
  release(id: NativeRootRouteId, retire: (route: Readonly<NativeRootRoute>) => Promise<void>): Promise<void> {
    this.assertOpen()
    const route = this.selected.get(id)
    if (route === undefined || route.workspaceId === undefined) throw new Error('unknown dynamic Workspace route')
    const workspaceId = route.workspaceId
    if (this.releasing.has(id) || this.busy(id) || this.pending.has(workspaceId)) throw new Error('Workspace route is busy')
    this.releasing.add(id)
    const release = (async () => {
      try {
        await retire(route)
        if (this.busy(id) || this.pending.has(workspaceId)) throw new Error('Workspace route is busy')
        this.selected.delete(id)
      } finally { this.releasing.delete(id) }
    })()
    this.releases.add(release)
    const settled = (): void => { this.releases.delete(release) }
    void release.then(settled, settled)
    return release
  }

  /** Close admission, cancel and drain actual directory selections, then withdraw all advertisements.
   * @returns idempotent settlement after all owned selections finish.
   */
  close(): Promise<void> {
    this.controller.abort({ kind: 'disposed' })
    return this.closing ??= Promise.allSettled([
      ...[...this.pending.values()].flatMap(tasks => [...tasks]),
      ...this.pendingPaths.values(),
      ...this.releases,
    ])
      .then(() => { this.selected.clear() })
  }

  private assertOpen(): void {
    this.lifetime.throwIfAborted(); this.controller.signal.throwIfAborted()
  }
}
