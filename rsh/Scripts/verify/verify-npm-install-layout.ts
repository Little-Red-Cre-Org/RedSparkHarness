/** Verify npm's physical package placement for two incompatible DSH releases. */

import { readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { satisfies } from 'semver'
import {
  buildRegistryIndex,
  resolveNpmPackageLock,
  type NpmLockPackage,
  type NpmPackageLock,
  type RegistryIndex,
} from '../bench/benchmark-npm-resolution.ts'
import { checkRetiredFrameworkDependencies } from './check-workspace-constraints.ts'

const RSH_PACKAGE = '@redspark/rsh'
const SDK_CLIENT_PACKAGE = '@redspark/rsh-sdk-client'
const NESTED_CLI_ALIAS = 'dsh-previous'
const NESTED_CLI_PATH = `node_modules/${NESTED_CLI_ALIAS}`
const ROOT_SDK_CLIENT_PATH = `node_modules/${SDK_CLIENT_PACKAGE}`
const REACT_PACKAGES = ['react', 'react-dom'] as const
const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'] as const
const TIMEOUT_MS = 300_000

/** Synthetic incompatible versions used to expose cross-release placement errors. */
export const SYNTHETIC_RSH_VERSIONS = ['0.1.0', '0.2.0'] as const

interface MutableRegistryManifest {
  name: string
  version: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  [key: string]: unknown
}

/** Summary of a verified two-release npm layout. */
export interface DshInstallLayoutSummary {
  readonly dshPackagesPerVersion: number
  readonly checkedRshEdges: number
}

function isRshPackage(name: string): boolean {
  return name === RSH_PACKAGE || name.startsWith(`${RSH_PACKAGE}-`)
}

function cloneForVersion(manifest: object, sourceVersion: string, version: string): MutableRegistryManifest {
  const cloned = structuredClone(manifest) as MutableRegistryManifest
  cloned.version = version
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = cloned[field]
    if (dependencies === undefined) continue
    for (const [name, dependencyRange] of Object.entries(dependencies)) {
      if (isRshPackage(name)) dependencies[name] = dependencyRange.replaceAll(sourceVersion, version)
    }
  }
  return cloned
}

/**
 * Replace the working release with two incompatible, internally consistent DSH releases.
 * @param index - Registry metadata containing the working release.
 * @param sourceVersion - Workspace version copied into each synthetic release.
 * @returns Registry metadata containing both synthetic DSH releases and unchanged external packages.
 */
export function buildDualRshRegistry(index: RegistryIndex, sourceVersion: string): RegistryIndex {
  const output = new Map(index)
  let dshPackages = 0
  for (const [name, versions] of index) {
    if (!isRshPackage(name)) {
      output.set(name, versions)
      continue
    }
    const source = versions.get(sourceVersion)
    if (source === undefined) throw new Error(`${name} has no workspace version ${sourceVersion}`)
    dshPackages++
    output.set(name, new Map(SYNTHETIC_RSH_VERSIONS.map(version => [
      version,
      cloneForVersion(source, sourceVersion, version),
    ])))
  }
  if (dshPackages === 0) throw new Error('registry contains no DSH packages')
  return output
}

function packageNameAtPath(path: string, manifest: NpmLockPackage): string | undefined {
  if (manifest.name !== undefined) return manifest.name
  const marker = 'node_modules/'
  const markerIndex = path.lastIndexOf(marker)
  if (markerIndex < 0) return undefined
  const segments = path.slice(markerIndex + marker.length).split('/')
  if (segments[0]?.startsWith('@')) {
    return segments[1] === undefined ? undefined : `${segments[0]}/${segments[1]}`
  }
  return segments[0]
}

function resolvePackagePath(
  packages: Readonly<Record<string, NpmLockPackage>>,
  sourcePath: string,
  dependency: string,
): string | undefined {
  let directory = sourcePath
  while (directory !== '.') {
    const candidate = posix.join(directory, 'node_modules', dependency)
    if (packages[candidate] !== undefined) return candidate
    directory = posix.dirname(directory)
  }
  const rootCandidate = posix.join('node_modules', dependency)
  return packages[rootCandidate] === undefined ? undefined : rootCandidate
}

function setDifference(left: ReadonlySet<string>, right: ReadonlySet<string>): string[] {
  return [...left].filter(value => !right.has(value)).sort()
}

/**
 * Assert that npm isolates both Native releases and shares their React runtime.
 * @param packageLock - Metadata-only package lock produced by npm.
 * @returns Counts for the verified DSH packages and dependency edges.
 */
export function assertDualRshInstallLayout(packageLock: NpmPackageLock): DshInstallLayoutSummary {
  const [nestedVersion, rootVersion] = SYNTHETIC_RSH_VERSIONS
  const errors: string[] = []
  const namesByVersion = new Map<string, Set<string>>([
    [nestedVersion, new Set()],
    [rootVersion, new Set()],
  ])
  const installed = Object.entries(packageLock.packages)
  let checkedRshEdges = 0

  for (const [path, manifest] of installed) {
    const name = packageNameAtPath(path, manifest)
    errors.push(...checkRetiredFrameworkDependencies({
      dir: path === '' ? '.' : path,
      manifest: { ...manifest, ...name === undefined ? {} : { name } },
    }))
    if (name === undefined || !isRshPackage(name)) continue
    const version = manifest.version
    if (version !== nestedVersion && version !== rootVersion) {
      errors.push(`${path}: expected DSH version ${nestedVersion} or ${rootVersion}, got ${String(version)}`)
      continue
    }
    namesByVersion.get(version)?.add(name)
    const expectedPaths = version === rootVersion
      ? [`node_modules/${name}`]
      : name === RSH_PACKAGE
        ? [NESTED_CLI_PATH]
        : [`${NESTED_CLI_PATH}/node_modules/${name}`]
    if (!expectedPaths.includes(path)) {
      const expectedPath = expectedPaths.join(' or ')
      errors.push(`${path}: expected ${name}@${version} at ${expectedPath}`)
    }

    for (const field of DEPENDENCY_FIELDS) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!isRshPackage(dependency)) continue
        const targetPath = resolvePackagePath(packageLock.packages, path, dependency)
        const optionalPeer = field === 'peerDependencies'
          && manifest.peerDependenciesMeta?.[dependency]?.optional === true
        if (targetPath === undefined) {
          if (field === 'optionalDependencies' || optionalPeer) continue
          errors.push(`${path}: ${field} ${dependency} does not resolve`)
          continue
        }
        checkedRshEdges++
        const targetManifest = packageLock.packages[targetPath]
        const targetVersion = targetManifest?.version
        if (packageNameAtPath(targetPath, targetManifest ?? {}) !== dependency) {
          errors.push(`${path}: ${field} ${dependency} resolves to ${targetPath} with a different package identity`)
        }
        if (targetVersion !== version) {
          errors.push(
            `${path}: ${field} ${dependency} resolves to ${targetPath}@${String(targetVersion)}, expected ${version}`,
          )
        }
        const range = manifest[field]?.[dependency]
        if (range !== undefined && targetVersion !== undefined && !satisfies(targetVersion, range)) {
          errors.push(`${path}: ${field} ${dependency} range ${range} does not include ${targetVersion}`)
        }
      }
    }
  }

  const sharedReactPaths = new Map<string, string>()
  for (const dependency of REACT_PACKAGES) {
    const rootPath = `node_modules/${dependency}`
    sharedReactPaths.set(dependency, rootPath)
    const copies = installed.filter(([path, manifest]) => packageNameAtPath(path, manifest) === dependency)
    if (copies.length !== 1 || copies[0]?.[0] !== rootPath) {
      errors.push(`expected one shared ${dependency} at ${rootPath}, got ${copies.map(([path]) => path).join(', ')}`)
    }
    if (packageNameAtPath(rootPath, packageLock.packages[rootPath] ?? {}) !== dependency) {
      errors.push(`${rootPath}: expected package identity ${dependency}`)
    }
  }

  const cliPaths = [`node_modules/${RSH_PACKAGE}`, NESTED_CLI_PATH]
  for (const cliPath of cliPaths) {
    const cli = packageLock.packages[cliPath]
    if (cli === undefined) continue
    for (const dependency of REACT_PACKAGES) {
      const range = cli.dependencies?.[dependency]
      if (range === undefined) {
        errors.push(`${cliPath}: missing declared ${dependency} dependency`)
        continue
      }
      const targetPath = resolvePackagePath(packageLock.packages, cliPath, dependency)
      const target = targetPath === undefined ? undefined : packageLock.packages[targetPath]
      if (targetPath === undefined || targetPath !== sharedReactPaths.get(dependency) || target === undefined) {
        errors.push(`${cliPath}: ${dependency} must resolve to the shared ${String(sharedReactPaths.get(dependency))}`)
        continue
      }
      if (packageNameAtPath(targetPath, target) !== dependency) {
        errors.push(`${cliPath}: ${dependency} resolves to ${targetPath} with a different package identity`)
      }
      if (target.version === undefined || !satisfies(target.version, range)) {
        errors.push(`${cliPath}: ${dependency} range ${range} does not include ${String(target.version)}`)
      }
    }
  }

  const reactDomPath = sharedReactPaths.get('react-dom')
  const reactPath = sharedReactPaths.get('react')
  const reactDom = reactDomPath === undefined ? undefined : packageLock.packages[reactDomPath]
  const react = reactPath === undefined ? undefined : packageLock.packages[reactPath]
  const reactPeerRange = reactDom?.peerDependencies?.react
  if (reactDomPath !== undefined && reactPath !== undefined && reactPeerRange !== undefined) {
    const peerPath = resolvePackagePath(packageLock.packages, reactDomPath, 'react')
    if (peerPath !== reactPath || react?.version === undefined || !satisfies(react.version, reactPeerRange)) {
      errors.push(`${reactDomPath}: react peer ${reactPeerRange} must resolve to ${reactPath}`)
    }
  }

  const nestedNames = namesByVersion.get(nestedVersion) ?? new Set<string>()
  const rootNames = namesByVersion.get(rootVersion) ?? new Set<string>()
  if (!nestedNames.has(RSH_PACKAGE)) errors.push(`${NESTED_CLI_PATH}: missing ${RSH_PACKAGE}@${nestedVersion}`)
  if (!rootNames.has(RSH_PACKAGE)) errors.push(`node_modules/${RSH_PACKAGE}: missing ${RSH_PACKAGE}@${rootVersion}`)
  const onlyNested = setDifference(nestedNames, rootNames)
  const onlyRoot = setDifference(rootNames, nestedNames)
  if (onlyNested.length > 0) errors.push(`only ${nestedVersion} contains: ${onlyNested.join(', ')}`)
  if (onlyRoot.length > 0) errors.push(`only ${rootVersion} contains: ${onlyRoot.join(', ')}`)

  if (errors.length > 0) throw new Error(`invalid npm install layout:\n${errors.map(error => `  - ${error}`).join('\n')}`)
  return { dshPackagesPerVersion: rootNames.size, checkedRshEdges }
}

/**
 * Verify that a fresh consumer installing the current SDK gets the exact CLI
 * release selected by that SDK.
 * @param packageLock - npm's computed install layout for an SDK consumer.
 * @param version - exact SDK and CLI release selected by the consumer.
 */
export function assertSdkInstallLayout(packageLock: NpmPackageLock, version: string): void {
  const sdk = packageLock.packages[ROOT_SDK_CLIENT_PATH]
  if (sdk?.version !== version || packageNameAtPath(ROOT_SDK_CLIENT_PATH, sdk) !== SDK_CLIENT_PACKAGE) {
    throw new Error(`${ROOT_SDK_CLIENT_PATH}: expected ${SDK_CLIENT_PACKAGE}@${version}`)
  }
  const range = sdk.dependencies?.[RSH_PACKAGE]
  if (range !== version) {
    throw new Error(`${ROOT_SDK_CLIENT_PATH}: expected an exact ${RSH_PACKAGE}@${version} dependency, got ${String(range)}`)
  }
  const cliPath = resolvePackagePath(packageLock.packages, ROOT_SDK_CLIENT_PATH, RSH_PACKAGE)
  const cli = cliPath === undefined ? undefined : packageLock.packages[cliPath]
  if (cliPath === undefined || cli?.version !== version || packageNameAtPath(cliPath, cli) !== RSH_PACKAGE) {
    throw new Error(`${ROOT_SDK_CLIENT_PATH}: installed CLI must resolve to ${RSH_PACKAGE}@${version}`)
  }
  for (const [path, manifest] of Object.entries(packageLock.packages)) {
    const name = packageNameAtPath(path, manifest)
    const errors = checkRetiredFrameworkDependencies({
      dir: path === '' ? '.' : path,
      manifest: { ...manifest, ...name === undefined ? {} : { name } },
    })
    if (errors.length > 0) throw new Error(errors.join('\n'))
  }
}

function workspaceVersion(root: string): string {
  const manifest = JSON.parse(readFileSync(resolve(root, 'rsh/Programs/CLI/package.json'), 'utf8')) as { version?: unknown }
  if (typeof manifest.version !== 'string') throw new Error('rsh/Programs/CLI/package.json has no string version')
  return manifest.version
}

async function main(): Promise<void> {
  const root = resolve(import.meta.dirname, '..', '..', '..')
  const index = buildDualRshRegistry(buildRegistryIndex(root), workspaceVersion(root))
  const [nestedVersion, rootVersion] = SYNTHETIC_RSH_VERSIONS
  const result = await resolveNpmPackageLock(index, {
    [RSH_PACKAGE]: rootVersion,
    [NESTED_CLI_ALIAS]: `npm:${RSH_PACKAGE}@${nestedVersion}`,
  }, TIMEOUT_MS)
  if (result.archiveRequests !== 0) throw new Error(`npm requested ${String(result.archiveRequests)} package archive(s)`)
  const summary = assertDualRshInstallLayout(result.packageLock)
  const sdk = await resolveNpmPackageLock(index, { [SDK_CLIENT_PACKAGE]: rootVersion }, TIMEOUT_MS)
  if (sdk.archiveRequests !== 0) throw new Error(`npm requested ${String(sdk.archiveRequests)} SDK archive(s)`)
  assertSdkInstallLayout(sdk.packageLock, rootVersion)
  console.log(
    `verify-npm-install-layout: ${String(summary.dshPackagesPerVersion)} DSH package(s) per release and `
    + `${String(summary.checkedRshEdges)} internal edge(s) verified in ${(result.durationMs / 1000).toFixed(2)} s; `
    + `both releases share React and a fresh SDK install selects its exact CLI; ${String(result.unknownPackages.length)} unavailable optional `
    + 'package name(s) ignored by npm.',
  )
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(`verify-npm-install-layout: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
