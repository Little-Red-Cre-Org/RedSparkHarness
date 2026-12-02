/**
 * Expand the workspace path aliases that a wildcard would otherwise resolve by
 * probing every package group in turn.
 *
 * `tsconfig.base.json` is the resolution facade for the whole repository, and
 * two of its aliases used one key per *group* rather than per package:
 * `@redspark/rsh-*` listed 49 candidate globs and `@redspark/rsh-*\/invariant`
 * listed 45. TypeScript and tsx try those candidates in order, so a specifier
 * whose package sits late in the list pays for every earlier miss. Under tsx's
 * ESM hook each miss is an `ERR_MODULE_NOT_FOUND` that Node decorates with a
 * full CommonJS resolution walk, which dominated source-launch boot.
 *
 * This generator writes explicit package and Native entry aliases into a marked region of
 * `tsconfig.base.json`, leaving every hand-written alias and comment outside
 * that region untouched. `--check` reports drift instead of writing, so a new
 * package that needs an alias fails a gate rather than silently resolving
 * through a fallback that no longer exists.
 *
 * @module rsh/Scripts/gen-tsconfig-paths
 */

import { readFileSync, writeFileSync, existsSync, globSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeSafeSourceSubpaths } from './native-package-policy.ts'
import { WORKSPACE_MANIFEST_GLOBS } from './workspace-manifest-globs.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CONFIG = join(ROOT, 'tsconfig.base.json')
const BEGIN = '      // BEGIN generated package aliases — pnpm run gen-tsconfig-paths'
const END = '      // END generated package aliases'

/** Package-name prefix the expanded aliases cover. */
const PREFIX = '@redspark/rsh-'
const ALIAS_ROOTS = [
  'rsh/Core',
  'rsh/Engine',
  'rsh/Modules',
  'rsh/Compatibility',
  'rsh/Programs/ACP/packages',
  'rsh/Programs/SDK/packages',
  'rsh/Programs/Web/api',
  'rsh/Programs/Web/client',
  'rsh/Programs/Web/host',
  'rsh/Tests/test-support',
] as const

/** One workspace package the generated region maps. */
interface NativeEntryAlias {
  readonly specifier: string
  readonly source: string
}

interface PackageAlias {
  /** Bare specifier, e.g. `@redspark/rsh-session`. */
  readonly specifier: string
  /** Repository-relative source directory, e.g. `./rsh/Engine/session/session/src`. */
  readonly source: string
  /** Whether the package carries `src/invariant.ts`, which earns a second alias. */
  readonly hasInvariant: boolean
}

interface WorkspaceManifest {
  readonly name?: unknown
  readonly dsh?: { readonly native?: { readonly entry?: unknown } }
  readonly exports?: Readonly<Record<string, unknown>>
}

function readWorkspaceManifest(manifest: string): WorkspaceManifest | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifest, 'utf8'))
  } catch (_absentOrUnreadableManifest) {
    return undefined
  }
  return typeof parsed === 'object' && parsed !== null ? parsed as WorkspaceManifest : undefined
}

/** Root conditional exports and the legacy main field also allow bare imports. */
function hasRootExport(manifest: WorkspaceManifest): boolean {
  const exports = manifest.exports
  return exports == null || Object.hasOwn(exports, '.') || !Object.keys(exports).some(key => key.startsWith('.'))
}

/** One workspace package directory and the name its manifest declares. */
interface WorkspacePackage {
  readonly relativePath: string
  readonly packageDir: string
  readonly name: string
  readonly manifest: WorkspaceManifest
}

/**
 * Walk the physical RSH package roots once, in a stable order.
 * @returns Every directory whose manifest names a `@redspark/rsh-` package and that carries `src`.
 */
function workspacePackages(): WorkspacePackage[] {
  const found: WorkspacePackage[] = []
  for (const manifestPath of globSync('rsh/**/package.json', { cwd: ROOT }).sort()) {
    const relativeManifest = manifestPath.replaceAll('\\', '/')
    const packageDir = resolve(ROOT, dirname(manifestPath))
    const relativePath = relative(ROOT, packageDir).split(sep).join('/')
    if (!ALIAS_ROOTS.some(root => relativePath === root || relativePath.startsWith(`${root}/`))) continue
    const manifest = readWorkspaceManifest(join(packageDir, 'package.json'))
    const name = manifest?.name
    if (manifest === undefined || typeof name !== 'string' || !name.startsWith(PREFIX)) continue
    if (existsSync(join(packageDir, 'src'))) {
      found.push({
        relativePath: relativeManifest.slice(0, -'/package.json'.length),
        packageDir,
        name,
        manifest,
      })
    }
  }
  return found
}

/**
 * Collect native export subpaths and map each declaration to its TypeScript source.
 * @returns Native entry specifiers mapped to declaration source files.
 */
export function collectNativeEntryAliases(): NativeEntryAlias[] {
  const aliases: NativeEntryAlias[] = []
  for (const { relativePath, packageDir, name, manifest } of workspacePackages()) {
    const entries = new Set<string>(['./native'])
    const declaredEntry = manifest.dsh?.native?.entry
    if (typeof declaredEntry === 'string') entries.add(declaredEntry)
    for (const subpath of nativeSafeSourceSubpaths.get(relativePath) ?? []) entries.add(subpath)
    for (const entryName of entries) {
      const exported = manifest.exports?.[entryName]
      if (exported === null || typeof exported !== 'object' || Array.isArray(exported)) continue
      const types = (exported as { types?: unknown }).types
      if (typeof types !== 'string' || !types.startsWith('./lib/types/') || !types.endsWith('.d.ts')) continue
      const sourceRelative = types.slice('./lib/types/'.length, -'.d.ts'.length)
      const sourceRoot = resolve(packageDir, 'src')
      const sourcePath = resolve(sourceRoot, sourceRelative + '.ts')
      const sourceTsxPath = resolve(sourceRoot, sourceRelative + '.tsx')
      const resolvedSourcePath = existsSync(sourcePath) ? sourcePath : sourceTsxPath
      const within = relative(sourceRoot, sourcePath)
      if (within.startsWith('..') || isAbsolute(within)) {
        throw new Error('gen-tsconfig-paths: ' + name + ' native export ' + entryName + ' escapes its source directory')
      }
      if (!existsSync(resolvedSourcePath)) {
        throw new Error('gen-tsconfig-paths: ' + name + ' native export ' + entryName + ' has no source ' + sourcePath)
      }
      aliases.push({
        specifier: name + entryName.slice(1),
        source: './' + relativePath + '/src/' + relative(sourceRoot, resolvedSourcePath).replaceAll('\\', '/'),
      })
    }
  }
  return aliases.sort((left, right) => left.specifier.localeCompare(right.specifier))
}

/**
 * Collect every package the removed wildcards could resolve.
 *
 * A wildcard substituted the specifier's suffix into one old package group,
 * so it only ever resolved a package whose declared name is exactly
 * `@redspark/rsh-<directory>`. Packages named after something other than
 * their directory already carry a hand-written alias and are skipped here.
 *
 * @returns Aliases sorted by specifier.
 * @throws When two package directories claim one specifier, which the removed
 * wildcards resolved by group order and an explicit map cannot express.
 */
export function collectPackageAliases(): PackageAlias[] {
  const bySpecifier = new Map<string, PackageAlias & { directory: string }>()
  for (const { relativePath, packageDir, name, manifest } of workspacePackages()) {
    if (name !== `${PREFIX}${basename(packageDir)}` || !hasRootExport(manifest)) continue
    const previous = bySpecifier.get(name)
    if (previous !== undefined) {
      throw new Error(
        `gen-tsconfig-paths: ${name} is claimed by ${previous.directory} and ${relativePath}; `
        + 'an explicit alias cannot express the group-order tiebreak the wildcard used.',
      )
    }
    bySpecifier.set(name, {
      specifier: name,
      source: `./${relativePath}/src`,
      hasInvariant: existsSync(join(packageDir, 'src', 'invariant.ts')),
      directory: relativePath,
    })
  }
  return [...bySpecifier.values()]
    .map(({ specifier, source, hasInvariant }) => ({ specifier, source, hasInvariant }))
    .sort((left, right) => left.specifier.localeCompare(right.specifier))
}

/**
 * Collect every workspace package the aliases must cover.
 *
 * Unlike {@link collectPackageAliases} this keeps packages whose name does not
 * match their directory. The generator cannot map those — only a hand-written
 * alias can — but they still have to be mapped by something, because deleting
 * the group wildcards removed the fallback that used to catch them.
 *
 * @returns Declared names of packages with a source directory and a bare import.
 */
export function collectPackageNames(): string[] {
  return workspacePackages()
    .filter(({ manifest }) => hasRootExport(manifest))
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right))
}

/** Collect every native export and the package source root its alias must target. */
export function collectNativeExportAliases(root = ROOT): Map<string, string> {
  const aliases = new Map<string, string>()
  for (const manifestPath of globSync([...WORKSPACE_MANIFEST_GLOBS], { cwd: root }).sort()) {
    const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), 'utf8')) as {
      name?: unknown
      exports?: Record<string, unknown>
    }
    if (typeof manifest.name !== 'string' || !manifest.name.startsWith(PREFIX)) continue
    const nativeExport = manifest.exports?.['./native']
    if (nativeExport === undefined) continue
    if (nativeExport === null || typeof nativeExport !== 'object' || Array.isArray(nativeExport)) {
      throw new Error(`gen-tsconfig-paths: ${manifestPath} ./native export must declare a source-backed entry`)
    }
    const sourceRoot = `./${manifestPath.replaceAll('\\', '/').replace(/\/package\.json$/, '')}/src`
    if (!existsSync(resolve(root, sourceRoot))) throw new Error(`gen-tsconfig-paths: ${manifestPath} has no src directory`)
    aliases.set(`${manifest.name}/native`, sourceRoot)
  }
  return aliases
}

/**
 * Read the package and native subpath specifiers a config maps, generated region included.
 * @param text - `tsconfig.base.json` contents.
 * @returns Specifiers mapped without a subpath.
 */
export function mappedSpecifiers(text: string): Set<string> {
  const keys = new Set<string>()
  for (const match of text.matchAll(/^\s*"(@redspark\/rsh-[^"]+)":/gm)) {
    const key = match[1]
    if (key !== undefined) keys.add(key)
  }
  return keys
}

/** Read exact path targets from all explicit dsh paths aliases. */
export function mappedPathAliases(text: string): Map<string, string> {
  const aliases = new Map<string, string>()
  for (const match of text.matchAll(/^\s*"(@redspark\/[^\"]+)":\s*\[\s*"([^\"]+)"\s*\]/gm)) {
    const specifier = match[1]
    const target = match[2]
    if (specifier !== undefined && target !== undefined) aliases.set(specifier, target)
  }
  return aliases
}

/** Return native exports that are missing a source alias or point at the wrong source. */
export function uncoveredNativeAliases(
  expected: ReadonlyMap<string, string>,
  mapped: ReadonlyMap<string, string>,
  root = ROOT,
): string[] {
  return [...expected].flatMap(([specifier, sourceRoot]) => {
    const target = mapped.get(specifier)
    return target !== undefined && target.startsWith(`${sourceRoot}/`) && existsSync(resolve(root, target))
      ? [] : [`${specifier} -> source under ${sourceRoot}${target === undefined ? '' : ` (found ${target})`}`]
  })
}

/**
 * Report packages that no alias maps.
 *
 * A package missing from `paths` still resolves — through the workspace symlink
 * and the package's own `exports` — but to built `lib/` output rather than to
 * source, which is the artifact-plane leak the explicit aliases exist to avoid.
 * Naming it here turns that into a gate failure instead of a silent difference.
 *
 * @param packages - every workspace package that needs an alias.
 * @param mapped - bare specifiers the config maps.
 * @returns Unmapped package names, in the order given.
 */
export function uncoveredPackages(
  packages: readonly string[],
  mapped: ReadonlySet<string>,
): string[] {
  return packages.filter(name => !mapped.has(name))
}

/**
 * Render the generated region's alias lines.
 * @param aliases - packages to map, in emission order.
 * @param handWritten - specifiers already mapped outside the region; a duplicate key would shadow one silently.
 * @returns The region body, one JSON member per line.
 */
export function renderAliases(
  aliases: readonly PackageAlias[],
  handWritten: ReadonlySet<string>,
  nativeEntries: readonly NativeEntryAlias[] = [],
): string {
  const lines: string[] = []
  for (const alias of aliases) {
    if (!handWritten.has(alias.specifier)) {
      lines.push(`      ${JSON.stringify(alias.specifier)}: [${JSON.stringify(alias.source)}]`)
    }
    const invariant = `${alias.specifier}/invariant`
    if (alias.hasInvariant && !handWritten.has(invariant)) {
      lines.push(`      ${JSON.stringify(invariant)}: [${JSON.stringify(`${alias.source}/invariant.ts`)}]`)
    }
  }
  // The region closes `paths`, so the last member carries no trailing comma.
  for (const alias of nativeEntries) {
    if (!handWritten.has(alias.specifier)) {
      lines.push('      ' + JSON.stringify(alias.specifier) + ': [' + JSON.stringify(alias.source) + ']')
    }
  }
  return lines.join(',\n')
}

/**
 * Replace the generated region of a config's text.
 * @param text - current `tsconfig.base.json` contents.
 * @param body - rendered alias lines.
 * @returns The updated contents.
 * @throws When the markers are missing or out of order.
 */
export function writeRegion(text: string, body: string): string {
  const begin = text.indexOf(BEGIN)
  const end = text.indexOf(END)
  if (begin < 0 || end < begin) {
    throw new Error(`gen-tsconfig-paths: ${CONFIG} is missing the generated-region markers.`)
  }
  return `${text.slice(0, begin)}${BEGIN}\n${body}\n${END}${text.slice(end + END.length)}`
}

/**
 * Parse the config's `paths` keys, ignoring the generated region.
 * @param text - current `tsconfig.base.json` contents.
 * @returns Specifiers mapped by hand.
 */
function handWrittenSpecifiers(text: string): Set<string> {
  const begin = text.indexOf(BEGIN)
  const end = text.indexOf(END)
  const outside = begin < 0 || end < begin ? text : text.slice(0, begin) + text.slice(end)
  const keys = new Set<string>()
  for (const match of outside.matchAll(/^\s*"(@redspark\/[^"]+)":/gm)) {
    const key = match[1]
    if (key !== undefined) keys.add(key)
  }
  return keys
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const check = process.argv.includes('--check')
  const current = readFileSync(CONFIG, 'utf8')
  const next = writeRegion(current, renderAliases(
    collectPackageAliases(),
    handWrittenSpecifiers(current),
    collectNativeEntryAliases(),
  ))
  const uncovered = uncoveredPackages(collectPackageNames(), mappedSpecifiers(next))
  const uncoveredNative = uncoveredNativeAliases(collectNativeExportAliases(), mappedPathAliases(next))
  if (uncovered.length > 0 || uncoveredNative.length > 0) {
    console.error(
      [
        uncovered.length > 0
          ? 'gen-tsconfig-paths: no alias maps '
            + `${uncovered.join(', ')}; add a hand-written entry, because a package named after `
            + 'something other than its directory cannot be generated.'
          : undefined,
        uncoveredNative.length > 0
          ? `gen-tsconfig-paths: native exports lack exact source aliases: ${uncoveredNative.join(', ')}`
          : undefined,
      ].filter(Boolean).join('\n'),
    )
    process.exitCode = 1
  } else if (current === next) {
    console.log('gen-tsconfig-paths: tsconfig.base.json package aliases are current.')
  } else if (check) {
    console.error('gen-tsconfig-paths: tsconfig.base.json is stale; run `pnpm run gen-tsconfig-paths`.')
    process.exitCode = 1
  } else {
    writeFileSync(CONFIG, next)
    console.log('gen-tsconfig-paths: rewrote tsconfig.base.json package aliases.')
  }
}
