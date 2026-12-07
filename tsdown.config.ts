import { globSync } from 'node:fs'
import { dirname } from 'node:path'
import { defineConfig } from 'tsdown'
import { PACKAGE_MANIFEST_GLOBS } from './rsh/Scripts/shared/workspace-manifest-globs.ts'

function isBuildFaceClient(value: unknown): boolean {
  if (value === undefined || value === 'host') return false
  if (value === 'client') return true
  throw new Error(`tsdown: --env.RSH_BUILD_FACE must be host or client, received ${String(value)}`)
}

// tsdown treats each directory as a glob pattern, which uses forward slashes.
const workspace = globSync([
  ...PACKAGE_MANIFEST_GLOBS,
  'rsh/Core/vendor/*/package.json',
  'rsh/Programs/CLI/package.json',
  'rsh/Programs/Desktop/package.json',
  'rsh/Programs/DesktopHost/package.json',
], { cwd: import.meta.dirname }).map(file => dirname(file).replaceAll('\\', '/')).sort()

/** Build Host JavaScript and the package-local Client entries from TypeScript output. */
export default defineConfig(({ env }) => {
  const client = isBuildFaceClient(env?.RSH_BUILD_FACE)
  return {
    workspace,
    entry: client ? '' : ['lib/types/{index,invariant,startup,runtime,runtime-definition}.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  }
})
