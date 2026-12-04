/**
 * Prune a deployed Python runtime closure to the packages its shipped profiles actually reach.
 *
 * `pnpm deploy` may install CLI addons outside the wheel's shipped profiles. This module
 * walks the staged tree from the declared dependencies and removes unreachable packages.
 */

import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** One package found in the deployed node_modules tree. */
export interface StagedPackage {
  readonly name: string
  readonly directory: string
  readonly manifest: {
    readonly version?: string
    readonly dependencies?: Record<string, string>
    readonly optionalDependencies?: Record<string, string>
    readonly peerDependencies?: Record<string, string>
    readonly peerDependenciesMeta?: Record<string, { readonly optional?: boolean }>
  }
}

/**
 * Read the installed packages at the root of a staged node_modules directory.
 * @param nodeModules - absolute path of the deployed node_modules directory.
 * @returns packages keyed by installed name.
 */
export function readStagedPackages(nodeModules: string): Map<string, StagedPackage> {
  const packages = new Map<string, StagedPackage>()
  const record = (directory: string, fallbackName: string): void => {
    const manifestPath = join(directory, 'package.json')
    if (!existsSync(manifestPath)) return
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as StagedPackage['manifest'] & { name?: unknown }
      const name = typeof manifest.name === 'string' ? manifest.name : fallbackName
      if (!packages.has(name)) packages.set(name, { name, directory, manifest })
    } catch {
      // A malformed manifest cannot be resolved as a dependency; leave it for the caller to report.
    }
  }
  if (!existsSync(nodeModules)) return packages
  for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    if (entry.name.startsWith('.')) continue
    if (entry.name.startsWith('@')) {
      if (!entry.isDirectory()) continue
      for (const scoped of readdirSync(join(nodeModules, entry.name), { withFileTypes: true })) {
        if (!scoped.isDirectory() && !scoped.isSymbolicLink()) continue
        record(join(nodeModules, entry.name, scoped.name), `${entry.name}/${scoped.name}`)
      }
    } else {
      record(join(nodeModules, entry.name), entry.name)
    }
  }
  return packages
}

/**
 * Packages whose optional installs are selected separately by the wheel manifest.
 *
 * A Native profile or a retained dependency brings in any addon the wheel needs.
 */
export const OPTIONAL_EDGES_EXCLUDED_FOR: readonly string[] = ['@redspark/rsh']

/**
 * List the dependency names the Python staging tree follows for one package.
 * @param manifest - runtime dependency and peer declarations.
 * @param followOptionalDependencies - whether the package's optional installs belong to the runtime.
 * @returns dependencies, eligible optional dependencies and required peers.
 */
export function pythonRuntimePackageDependencies(
  manifest: StagedPackage['manifest'],
  followOptionalDependencies: boolean,
): string[] {
  const peers = Object.keys(manifest.peerDependencies ?? {}).filter(name =>
    manifest.peerDependenciesMeta?.[name]?.optional !== true)
  return [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(followOptionalDependencies ? manifest.optionalDependencies ?? {} : {}),
    ...peers,
  ]
}

/**
 * Compute the packages a staged closure can reach from its declared dependencies.
 *
 * Native installations bring their own packages. The walk follows required
 * peers and optional platform dependencies of non-leaf packages.
 * @param packages - installed packages keyed by name.
 * @param declared - names the runtime manifest declares.
 * @param leafPackages - names whose optional dependency edges must not be followed.
 * @returns reachable names, and names that were declared but could not be resolved.
 */
export function reachableStagedPackages(
  packages: ReadonlyMap<string, StagedPackage>,
  declared: readonly string[],
  leafPackages: readonly string[] = [],
): { reachable: Set<string>; unresolved: string[] } {
  const leaves = new Set(leafPackages)
  const reachable = new Set<string>()
  const unresolved: string[] = []
  const queue = [...declared]
  while (queue.length > 0) {
    const name = queue.pop() as string
    if (reachable.has(name)) continue
    const staged = packages.get(name)
    if (staged === undefined) {
      unresolved.push(name)
      reachable.add(name)
      continue
    }
    reachable.add(name)
    queue.push(...pythonRuntimePackageDependencies(staged.manifest, !leaves.has(name)))
  }
  return { reachable, unresolved: unique(unresolved) }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
}

/** Outcome of one closure prune. */
export interface PruneResult {
  readonly removed: readonly string[]
  readonly unresolved: readonly string[]
  /** `owner -> nested package` entries whose nested tree was kept because it is not equivalent. */
  readonly retainedNested?: readonly string[]
}

/**
 * Remove staged packages the declared closure cannot reach.
 * @param nodeModules - absolute path of the deployed node_modules directory.
 * @param declared - dependency names the runtime manifest declares.
 * @param leafPackages - packages whose optional dependency edges must not be followed.
 * @param dryRun - report the plan without deleting.
 * @returns removed and unresolved package names, plus nested trees kept for a divergence.
 */
export function pruneStagedClosure(
  nodeModules: string,
  declared: readonly string[],
  leafPackages: readonly string[] = [],
  dryRun = false,
): PruneResult {
  const packages = readStagedPackages(nodeModules)
  const { reachable, unresolved } = reachableStagedPackages(packages, declared, leafPackages)
  const pruned = [...packages.keys()].filter(name => !reachable.has(name))
  if (dryRun) return { removed: pruned.sort(), unresolved }
  for (const name of pruned) {
    const staged = packages.get(name)
    if (staged === undefined) continue
    rmSync(staged.directory, { recursive: true, force: true })
  }
  // The virtual store holds the same trees; removing it after the links are gone drops the copies.
  rmSync(join(nodeModules, '.pnpm'), { recursive: true, force: true })
  // Nested node_modules trees under retained packages are only weight when they duplicate the
  // staging root exactly; a divergent copy is what Node would actually resolve, so it stays.
  const retainedNested = pruneNestedNodeModules(reachable, packages)
  return { removed: pruned.sort(), unresolved, ...(retainedNested.length === 0 ? {} : { retainedNested }) }
}

/**
 * Delete the nested node_modules trees of retained packages that duplicate the staging root.
 *
 * Node resolves `<package>/node_modules/<dep>` before the staging root, so a nested copy decides
 * which module the runtime loads. A tree is removed only when every package it holds, at every
 * depth, is equivalent to its same-named root package: same version, same `dependencies`, and
 * same `peerDependencies`. Linked packages contribute their own manifests.
 * Their workspace dependencies stay outside the staged tree.
 * @param reachable - package names the closure keeps.
 * @param rootPackages - packages read from the staging root before any deletion.
 * @returns `owner -> nested package` entries whose divergence kept the nested tree.
 */
function pruneNestedNodeModules(
  reachable: ReadonlySet<string>,
  rootPackages: ReadonlyMap<string, StagedPackage>,
): string[] {
  const retained: string[] = []
  const inspect = (candidate: string, label: string, divergent: string[]): void => {
    if (!existsSync(candidate) || !lstatSync(candidate).isDirectory()) return
    for (const [name, staged] of readStagedPackages(candidate)) {
      const path = label === '' ? name : `${label}/${name}`
      if (!isEquivalentToRoot(staged, rootPackages.get(name))) {
        divergent.push(path)
        continue
      }
      // The materializer copies linked packages without their workspace node_modules.
      if (!lstatSync(staged.directory).isDirectory()) continue
      inspect(join(staged.directory, 'node_modules'), path, divergent)
    }
  }
  for (const [owner, staged] of rootPackages) {
    if (!reachable.has(owner) || !lstatSync(staged.directory).isDirectory()) continue
    const nested = join(staged.directory, 'node_modules')
    if (!existsSync(nested) || !lstatSync(nested).isDirectory()) continue
    const divergent: string[] = []
    inspect(nested, '', divergent)
    if (divergent.length === 0) {
      rmSync(nested, { recursive: true, force: true })
    } else {
      for (const name of divergent) retained.push(`${owner} -> ${name}`)
    }
  }
  return retained.sort()
}

/**
 * Report whether a nested package resolves to the same module as the staging root copy.
 * @param nested - package found below a retained package's own `node_modules`.
 * @param root - same-named package in the staging root, when one exists.
 * @returns true when both declare the same version and the same neighbour maps.
 */
function isEquivalentToRoot(nested: StagedPackage, root: StagedPackage | undefined): boolean {
  if (root === undefined) return false
  // Two manifests that both omit `version` are not evidence of the same release, so absence
  // leaves the copy unproven and the tree is kept.
  if (nested.manifest.version === undefined || root.manifest.version === undefined) return false
  if (nested.manifest.version !== root.manifest.version) return false
  return sameMap(nested.manifest.dependencies, root.manifest.dependencies)
    && sameMap(nested.manifest.peerDependencies, root.manifest.peerDependencies)
}

/**
 * Compare two dependency maps regardless of key order.
 * @param left - first map.
 * @param right - second map.
 * @returns true when both name the same keys with the same ranges.
 */
function sameMap(left: Record<string, string> | undefined, right: Record<string, string> | undefined): boolean {
  const leftMap = left ?? {}
  const rightMap = right ?? {}
  const leftKeys = Object.keys(leftMap).sort()
  const rightKeys = Object.keys(rightMap).sort()
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key, index) => key === rightKeys[index] && leftMap[key] === rightMap[key])
}

/**
 * Report neighbours of retained packages that the tree no longer holds.
 *
 * Only workspace packages count: platform-specific optional payloads (`@esbuild/*`, `@img/*`,
 * `@vscode/ripgrep-*`) are never installed for every target, and the CLI's own manifest is the
 * legacy superset. A missing workspace neighbour means the packaged runtime fails on import, so the
 * build stops here instead of at launch.
 * @param nodeModules - absolute path of the deployed node_modules directory.
 * @param excludedDependents - packages whose own edges are the legacy superset.
 * @param scopePrefix - package-name prefix whose neighbours the check covers.
 * @returns `dependent -> neighbour` entries that are absent from the tree.
 */
export function missingStagedNeighbours(
  nodeModules: string,
  excludedDependents: readonly string[] = [],
  scopePrefix = '@redspark/',
): string[] {
  const packages = readStagedPackages(nodeModules)
  const excluded = new Set(excludedDependents)
  const missing: string[] = []
  for (const [name, staged] of packages) {
    if (excluded.has(name)) continue
    for (const neighbour of pythonRuntimePackageDependencies(staged.manifest, true)) {
      if (!neighbour.startsWith(scopePrefix)) continue
      if (packages.has(neighbour)) continue
      missing.push(`${name} -> ${neighbour}`)
    }
  }
  return missing.sort()
}

/**
 * Report packages matching a forbidden pattern anywhere in the staged tree.
 * @param nodeModules - absolute path of the deployed node_modules directory.
 * @param pattern - case-insensitive pattern matched against package names.
 * @returns offending package names.
 */
export function installedMatching(nodeModules: string, pattern: RegExp): string[] {
  const matching = new Set<string>()
  const directories = [nodeModules]
  for (const directory of directories) {
    for (const [name, staged] of readStagedPackages(directory)) {
      if (pattern.test(name)) matching.add(name)
      if (!lstatSync(staged.directory).isDirectory()) continue
      const nested = join(staged.directory, 'node_modules')
      if (existsSync(nested) && lstatSync(nested).isDirectory()) directories.push(nested)
    }
  }
  return [...matching].sort()
}
