/**
 * Verify that the Python runtime or native CLI manifest supplies its shipped
 * compositions and every required workspace peer in its dependency graph.
 */
import { globSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { LEGACY_FRAMEWORK_PACKAGE_PATTERN } from '../shared/native-package-policy.ts'
import { OPTIONAL_EDGES_EXCLUDED_FOR, pythonRuntimePackageDependencies } from '../build/python-runtime-closure-prune.ts'
import { PACKAGE_MANIFEST_GLOBS } from '../shared/workspace-manifest-globs.ts'
import {
  SHIPPED_NATIVE_PROFILES,
  shippedNativeProfileClientComposition,
  shippedNativeProfileComposition,
} from '../../Programs/CLI/src/native-profile-template.ts'

interface PackageManifest {
  name?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

interface WorkspacePackage {
  path: string
  manifest: PackageManifest
}

interface RuntimePlatform {
  tag: string
  executable: string
}

type RuntimePlatformManifest = Record<string, RuntimePlatform>

const PYTHON_RUNTIME_MANIFEST = 'rsh/Programs/SDK/python/sdk-runtime/package.json'
/**
 * CLI package that owns the executable entry inside the Python runtime.
 *
 * The SDK checks its own required peers. The CLI manifest supplies dependency
 * edges for packages the executable keeps during staging.
 */
const CLI_MANIFEST_PACKAGE = '@redspark/rsh'
const CLI_MANIFEST = 'rsh/Programs/CLI/package.json'
type RuntimeClosureTarget = 'python-runtime' | 'native-cli'

export interface RuntimeClosureResult {
  failures: string[]
  workspacePackageCount: number
}

/**
 * Check a runtime manifest against its shipped profile compositions and required workspace peers.
 * @param root repository root containing the runtime manifest and workspace packages.
 * @param manifestPath runtime manifest path relative to {@link root}.
 * @param target selects the Python SDK runtime or the Native CLI dependency closure.
 * @returns the reachable package count and violations.
 */
export async function verifyRuntimeClosure(
  root: string,
  manifestPath = PYTHON_RUNTIME_MANIFEST,
  target: RuntimeClosureTarget = 'python-runtime',
): Promise<RuntimeClosureResult> {
  const runtimeManifest = await loadManifest(resolve(root, manifestPath))
  const runtimeName = runtimeManifest.name ?? manifestPath
  const workspace = await loadWorkspacePackages(root)
  const runtimeDependencies = runtimeManifest.dependencies ?? {}
  const platforms = await loadJson<RuntimePlatformManifest>(resolve(root, 'rsh/Programs/SDK/python/sdk-runtime/platforms.json'))
  const targets = Object.keys(platforms).sort()
  const parents = new Map<string, string | undefined>()
  const queue: string[] = []
  const failures: string[] = []

  if (target === 'native-cli') {
    for (const dependency of Object.keys(runtimeDependencies).sort()) {
      if (runtimeManifest.optionalDependencies?.[dependency] !== undefined) {
        failures.push(`${runtimeName} -> ${dependency} is declared in both dependencies and optionalDependencies`)
      }
    }
  }

  for (const dependency of Object.keys(runtimeDependencies).sort()) {
    if (LEGACY_FRAMEWORK_PACKAGE_PATTERN.test(dependency)) {
      failures.push(`${runtimeName} -> required legacy framework dependency ${dependency}`)
      continue
    }
    if (!workspace.has(dependency)) continue
    parents.set(dependency, undefined)
    queue.push(dependency)
  }

  if (targets.length === 0) failures.push('rsh/Programs/SDK/python/sdk-runtime/platforms.json defines no runtime targets')
  if (target === 'python-runtime') {
    failures.push(...missingNativeSdkPlugins(root, runtimeDependencies, targets))
  } else {
    failures.push(...missingNativeCliPlugins(root, runtimeDependencies, targets, workspace))
  }
  for (let index = 0; index < queue.length; index += 1) {
    const packageName = queue[index]
    if (packageName === undefined || (target === 'python-runtime' && packageName === CLI_MANIFEST_PACKAGE)) continue
    const current = workspace.get(packageName)
    if (current === undefined) continue
    const peers = current.manifest.peerDependencies ?? {}
    const peerMeta = current.manifest.peerDependenciesMeta ?? {}
    const dependencies = current.manifest.dependencies ?? {}
    if (target === 'native-cli') {
      for (const dependency of Object.keys(dependencies).sort()) {
        if (current.manifest.optionalDependencies?.[dependency] !== undefined) {
          failures.push(`${formatChain(runtimeName, packageName, parents)} -> ${dependency} is declared in both dependencies and optionalDependencies`)
        }
      }
    }
    for (const peer of Object.keys(peers).sort()) {
      if (peerMeta[peer]?.optional === true) continue
      if (LEGACY_FRAMEWORK_PACKAGE_PATTERN.test(peer)) {
        failures.push(`${formatChain(runtimeName, packageName, parents)} -> required legacy framework peer ${peer}`)
        continue
      }
      if (!workspace.has(peer)) continue
      if (runtimeDependencies[peer]?.startsWith('workspace:') === true) continue
      failures.push(`${formatChain(runtimeName, packageName, parents)} -> ${peer}`)
    }
    const packageDependencies = target === 'native-cli'
      ? dependencies
      : { ...dependencies, ...current.manifest.optionalDependencies }
    for (const dependency of Object.keys(packageDependencies).sort()) {
      if (LEGACY_FRAMEWORK_PACKAGE_PATTERN.test(dependency)) {
        failures.push(`${formatChain(runtimeName, packageName, parents)} -> legacy framework dependency ${dependency}`)
        continue
      }
      if (parents.has(dependency)) continue
      // A non-workspace dependency is packaging payload the wheel must still ship. Recording it as
      // reached keeps the equality check from reporting it as an uncovered declaration, while the
      // traversal below only walks workspace manifests.
      parents.set(dependency, packageName)
      queue.push(dependency)
    }
  }

  if (target === 'python-runtime') {
    failures.push(...uncoveredRuntimeDependencies(
      runtimeName, runtimeDependencies, queue, workspace, shippedProfilePlugins(root, targets),
    ))
  }
  return {
    failures,
    workspacePackageCount: queue.length,
  }
}

/**
 * Collect every plugin installed directly by a shipped Native profile.
 * @param root - repository root.
 * @param targets - runtime platform targets from the platform manifest.
 * @returns bare package names used as closure roots.
 */
function shippedProfilePlugins(root: string, targets: readonly string[]): Set<string> {
  const plugins = new Set<string>()
  for (const target of targets) {
    const platform = processPlatformForTarget(target)
    for (const profile of SHIPPED_NATIVE_PROFILES()) {
      const composition = shippedNativeProfileComposition(root, profile, platform)
      for (const row of [...composition.installations, ...shippedNativeProfileClientComposition(profile)]) {
        const name = barePackageName(row.plugin)
        if (name !== undefined) plugins.add(name)
      }
    }
  }
  return plugins
}

/**
 * Report manifest dependencies the shipped closure never reaches.
 *
 * Every direct dependency needs a shipped Native profile row or an incoming
 * edge followed during staging.
 * @param runtimeName - manifest name used in diagnostics.
 * @param runtimeDependencies - the manifest's declared dependencies.
 * @param reachable - packages considered by the manifest walk.
 * @param workspace - workspace package index.
 * @param profileRoots - workspace packages named directly by Native profiles.
 * @returns one failure per dependency outside the closure.
 */
function uncoveredRuntimeDependencies(
  runtimeName: string,
  runtimeDependencies: Readonly<Record<string, string>>,
  reachable: readonly string[],
  workspace: ReadonlyMap<string, WorkspacePackage>,
  profileRoots: ReadonlySet<string>,
): string[] {
  const visited = new Set(reachable)
  const failures: string[] = []
  // The traversal starts from every declared root, so `visited` alone proves nothing. A dependency
  // is justified only when some retained package, or a shipped profile row, names it as an edge.
  const edgeTargets = new Set<string>()
  for (const [name, current] of workspace) {
    if (!visited.has(name)) continue
    const followOptional = !OPTIONAL_EDGES_EXCLUDED_FOR.includes(name)
    for (const target of pythonRuntimePackageDependencies(current.manifest, followOptional)) edgeTargets.add(target)
  }
  for (const dependency of Object.keys(runtimeDependencies).sort()) {
    // The CLI entry owns the executable even though no plugin installation names it.
    if (dependency === CLI_MANIFEST_PACKAGE) continue
    if (profileRoots.has(dependency)) continue
    if (edgeTargets.has(dependency)) continue
    failures.push(`${runtimeName} -> ${dependency} is declared but no shipped profile or retained package requires it`)
  }
  return failures
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..', '..', '..')
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      manifest: { type: 'string' },
      target: { type: 'string' },
    },
  })
  const target = values.target ?? 'python-runtime'
  if (target !== 'python-runtime' && target !== 'native-cli') {
    throw new Error(`verify-runtime-closure: unknown target ${JSON.stringify(target)}`)
  }
  const manifestPath = values.manifest ?? (target === 'native-cli' ? CLI_MANIFEST : PYTHON_RUNTIME_MANIFEST)
  const result = await verifyRuntimeClosure(root, manifestPath, target)
  if (result.failures.length > 0) {
    const description = target === 'native-cli'
      ? 'native CLI profile packages, required dependency edges, or required workspace peers are invalid'
      : 'shipped profile plugins or required workspace peers are missing from rsh/Programs/SDK/python/sdk-runtime dependencies'
    console.error(`verify-runtime-closure: ${description}:`)
    for (const failure of result.failures) console.error(`  ${failure}`)
    process.exitCode = 1
  } else {
    const description = target === 'native-cli'
      ? `${SHIPPED_NATIVE_PROFILES().length} native CLI profile templates and ${result.workspacePackageCount} workspace packages form a closed runtime dependency graph.`
      : `The native-sdk profile and ${result.workspacePackageCount} workspace packages form a closed runtime dependency graph.`
    console.log(`verify-runtime-closure: ${description}`)
  }
}

function missingNativeCliPlugins(
  root: string,
  runtimeDependencies: Readonly<Record<string, string>>,
  targets: readonly string[],
  workspace: ReadonlyMap<string, WorkspacePackage>,
): string[] {
  const missing = new Map<string, Set<string>>()
  for (const target of targets) {
    const platform = processPlatformForTarget(target)
    for (const profile of SHIPPED_NATIVE_PROFILES()) {
      const composition = shippedNativeProfileComposition(root, profile, platform)
      const rows = [
        ...composition.installations,
        ...shippedNativeProfileClientComposition(profile),
      ]
      for (const row of rows) {
        const plugin = barePackageName(row.plugin)
        if (plugin === undefined) continue
        const isWorkspacePackage = workspace.has(plugin)
        const version = runtimeDependencies[plugin]
        if (isWorkspacePackage && version?.startsWith('workspace:') === true) continue
        let declaration = ''
        if (!isWorkspacePackage) declaration = ' [workspace package not found]'
        else if (version !== undefined) declaration = ` [CLI dependency is ${JSON.stringify(version)}; expected workspace:]`
        const key = `${plugin}${declaration}`
        const profiles = missing.get(key) ?? new Set<string>()
        profiles.add(`${profile} (${target})`)
        missing.set(key, profiles)
      }
    }
  }
  return [...missing.entries()].map(([plugin, profiles]) =>
    `${[...profiles].sort().join(', ')} -> ${plugin}`)
}

function missingNativeSdkPlugins(
  root: string,
  runtimeDependencies: Readonly<Record<string, string>>,
  targets: readonly string[],
): string[] {
  const missing = new Map<string, Set<string>>()
  for (const target of targets) {
    const profile = shippedNativeProfileComposition(root, 'native-sdk', processPlatformForTarget(target))
    for (const row of profile.installations) {
      const plugin = barePackageName(row.plugin)
      if (plugin === undefined || runtimeDependencies[plugin]?.startsWith('workspace:') === true) continue
      const version = runtimeDependencies[plugin]
      const declaration = version === undefined
        ? ''
        : ` [runtime dependency is ${JSON.stringify(version)}; expected workspace:]`
      const key = `native-sdk profile -> ${plugin}${declaration}`
      const affectedTargets = missing.get(key) ?? new Set<string>()
      affectedTargets.add(target)
      missing.set(key, affectedTargets)
    }
  }
  return [...missing.entries()].map(([plugin, affectedTargets]) =>
    `${plugin} (${[...affectedTargets].sort().join(', ')})`)
}

function processPlatformForTarget(target: string): NodeJS.Platform {
  if (target.startsWith('linux-')) return 'linux'
  if (target.startsWith('macos-')) return 'darwin'
  if (target.startsWith('win-')) return 'win32'
  throw new Error(`verify-runtime-closure: unsupported runtime target ${JSON.stringify(target)}`)
}

function barePackageName(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes(':')) return undefined
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  }
  return parts[0] || undefined
}

async function loadWorkspacePackages(root: string): Promise<Map<string, WorkspacePackage>> {
  const paths = globSync([...PACKAGE_MANIFEST_GLOBS, CLI_MANIFEST, 'rsh/Core/vendor/*/package.json'], { cwd: root })
    .sort()
    .map(relative => resolve(root, relative))
  const result = new Map<string, WorkspacePackage>()
  for (const path of paths) {
    const manifest = await loadManifest(path)
    if (manifest.name !== undefined) result.set(manifest.name, { path, manifest })
  }
  return result
}

async function loadManifest(path: string): Promise<PackageManifest> {
  return loadJson<PackageManifest>(path)
}

async function loadJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T
}

function formatChain(
  runtimeName: string,
  packageName: string,
  parents: ReadonlyMap<string, string | undefined>,
): string {
  const chain = [packageName]
  let parent = parents.get(packageName)
  while (parent !== undefined) {
    chain.unshift(parent)
    parent = parents.get(parent)
  }
  return [runtimeName, ...chain].join(' -> ')
}
