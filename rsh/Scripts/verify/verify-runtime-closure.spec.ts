import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyRuntimeClosure } from './verify-runtime-closure.ts'
import {
  SHIPPED_NATIVE_PROFILES,
  shippedNativeProfileClientComposition,
  shippedNativeProfileComposition,
} from '../../Programs/CLI/src/native-profile-template.ts'

const roots: string[] = []

function fixture(files: Record<string, string | Record<string, unknown>>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-runtime-closure-'))
  roots.push(root)
  for (const [relative, value] of Object.entries(files)) {
    const path = join(root, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`)
  }
  return root
}

const platforms = {
  'linux-x64': { tag: 'manylinux_2_28_x86_64', executable: 'runtime-linux-x64' },
  'linux-arm64': { tag: 'manylinux_2_28_aarch64', executable: 'runtime-linux-arm64' },
  'macos-arm64': { tag: 'macosx_14_0_arm64', executable: 'runtime-macos-arm64' },
  'macos-x64': { tag: 'macosx_14_0_x86_64', executable: 'runtime-macos-x64' },
  'win-x64': { tag: 'win_amd64', executable: 'runtime-win-x64.exe' },
}

function workspace(root: string, name: string, manifest: Record<string, unknown>): void {
  const packageName = name.replace('@scope/', '')
  const path = join(root, 'rsh/Engine/core', packageName, 'package.json')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ name, ...manifest }, null, 2)}\n`)
}

/**
 * Every plugin a shipped Native profile installs, so the fixture manifest equals the closure the
 * equality check validates.
 * @returns dependency map for the runtime manifest fixture.
 */
function nativeSdkDependencies(): Record<string, string> {
  const plugins = new Set<string>()
  for (const platform of ['linux', 'darwin', 'win32'] as const) {
    for (const profile of SHIPPED_NATIVE_PROFILES()) {
      const composition = shippedNativeProfileComposition('/dsh-test', profile, platform)
      for (const row of [...composition.installations, ...shippedNativeProfileClientComposition(profile)]) {
        plugins.add(row.plugin)
      }
    }
  }
  return Object.fromEntries([...plugins].map(plugin => [plugin, 'workspace:^']))
}

function nativeCliPlugins(): string[] {
  const plugins = new Set<string>()
  for (const platform of ['linux', 'darwin', 'win32'] as const) {
    for (const profile of SHIPPED_NATIVE_PROFILES()) {
      const composition = shippedNativeProfileComposition('/dsh-test', profile, platform)
      for (const row of [...composition.installations, ...shippedNativeProfileClientComposition(profile)]) {
        plugins.add(row.plugin)
      }
    }
  }
  return [...plugins].sort()
}

function workspacePackages(root: string, names: readonly string[]): Map<string, string> {
  const paths = new Map<string, string>()
  names.forEach((name, index) => {
    const path = join(root, 'rsh/Engine/closure-fixtures', `package-${index}`, 'package.json')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify({ name }, null, 2)}\n`)
    paths.set(name, path)
  })
  return paths
}

function runtimeDependencies(
  overrides: Record<string, string> = {},
  missing: readonly string[] = [],
): Record<string, string> {
  const dependencies = { ...nativeSdkDependencies(), ...overrides }
  return Object.fromEntries(Object.entries(dependencies).filter(([name]) => !missing.includes(name)))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('verifyRuntimeClosure', () => {
  it('checks Native SDK profile dependencies for the targets that use them', async () => {
    const root = fixture({
      'rsh/Programs/SDK/python/sdk-runtime/package.json': {
        name: 'runtime',
        dependencies: runtimeDependencies({
          '@redspark/rsh-tool-pwsh-persistent': '1.2.3',
        }, ['@redspark/rsh-native-sdk-server', '@redspark/rsh-tool-bash-persistent']),
      },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': platforms,
    })

    expect((await verifyRuntimeClosure(root)).failures).toEqual([
      'native-sdk profile -> @redspark/rsh-native-sdk-server (linux-arm64, linux-x64, macos-arm64, macos-x64, win-x64)',
      'native-sdk profile -> @redspark/rsh-tool-bash-persistent (linux-arm64, linux-x64, macos-arm64, macos-x64)',
      'native-sdk profile -> @redspark/rsh-tool-pwsh-persistent [runtime dependency is "1.2.3"; expected workspace:] (win-x64)',
    ])
  })

  it('accepts a Native runtime with retired preset files absent or still present', async () => {
    const files = {
      'rsh/Programs/SDK/python/sdk-runtime/package.json': { name: 'runtime', dependencies: runtimeDependencies() },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': platforms,
    }
    expect((await verifyRuntimeClosure(fixture(files))).failures).toEqual([])
    expect((await verifyRuntimeClosure(fixture({
      ...files,
      'rsh/Engine/preset/agent-presets/presets/standard/agent.cordis.yml': '- id: old\n  name: "@scope/legacy-plugin"\n',
    }))).failures).toEqual([])
  })

  it('fails when the runtime platform manifest has no targets', async () => {
    const root = fixture({
      'rsh/Programs/SDK/python/sdk-runtime/package.json': { name: 'runtime', dependencies: runtimeDependencies() },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': {},
    })

    const result = await verifyRuntimeClosure(root)

    expect(result.failures).toContain('rsh/Programs/SDK/python/sdk-runtime/platforms.json defines no runtime targets')
  })

  it('rejects a dependency used only by a retired preset or an optional CLI edge', async () => {
    const root = fixture({
      'rsh/Programs/SDK/python/sdk-runtime/package.json': {
        name: 'runtime',
        dependencies: runtimeDependencies({ '@redspark/rsh': 'workspace:^', '@scope/legacy-bundle': 'workspace:^' }),
      },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': platforms,
      'rsh/Engine/preset/agent-presets/presets/standard/agent.cordis.yml': '- id: old\n  name: "@scope/legacy-bundle"\n',
      'rsh/Programs/CLI/package.json': {
        name: '@redspark/rsh',
        optionalDependencies: { '@scope/legacy-bundle': 'workspace:^' },
      },
    })

    const result = await verifyRuntimeClosure(root)

    expect(result.failures).toEqual([
      'runtime -> @scope/legacy-bundle is declared but no shipped profile or retained package requires it',
    ])
  })

  it('accepts a required CLI dependency and rejects a declaration justified only by an optional peer', async () => {
    const root = fixture({
      'rsh/Programs/SDK/python/sdk-runtime/package.json': {
        name: 'runtime',
        dependencies: runtimeDependencies({
          '@redspark/rsh': 'workspace:^',
          '@scope/cli-required': 'workspace:^',
          '@scope/optional-peer': 'workspace:^',
        }),
      },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': platforms,
      'rsh/Programs/CLI/package.json': {
        name: '@redspark/rsh',
        dependencies: { '@scope/cli-required': 'workspace:^' },
      },
    })
    workspace(root, '@scope/cli-required', {
      peerDependencies: { '@scope/optional-peer': 'workspace:^' },
      peerDependenciesMeta: { '@scope/optional-peer': { optional: true } },
    })
    workspace(root, '@scope/optional-peer', {})

    expect((await verifyRuntimeClosure(root)).failures).toEqual([
      'runtime -> @scope/optional-peer is declared but no shipped profile or retained package requires it',
    ])
  })

  it('retains the required workspace-peer closure check', async () => {
    const root = fixture({
      'rsh/Programs/SDK/python/sdk-runtime/package.json': { name: 'runtime', dependencies: runtimeDependencies({ '@scope/root': 'workspace:^' }) },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': platforms,
    })
    workspace(root, '@scope/root', {
      peerDependencies: { '@scope/required': 'workspace:^', '@scope/optional': 'workspace:^' },
      peerDependenciesMeta: { '@scope/optional': { optional: true } },
    })
    workspace(root, '@scope/required', {})
    workspace(root, '@scope/optional', {})

    const result = await verifyRuntimeClosure(root)

    expect(result.workspacePackageCount).toBe(1)
    expect(result.failures).toContain('runtime -> @scope/root -> @scope/required')
  })

  it('checks Native CLI profile dependencies, required peers, and legacy framework edges', async () => {
    const plugins = nativeCliPlugins()
    const dependencies = Object.fromEntries(plugins.map(plugin => [plugin, 'workspace:^']))
    const root = fixture({
      'rsh/Programs/CLI/package.json': {
        name: '@redspark/rsh',
        dependencies,
        optionalDependencies: { '@redspark/cordis': 'workspace:^' },
      },
      'rsh/Programs/SDK/python/sdk-runtime/platforms.json': platforms,
      'rsh/Programs/CLI/src/bin.ts': "import('@redspark/rsh-launch-environment/layers')\n",
    })
    const workspacePaths = workspacePackages(root, [...new Set([
      ...plugins,
      '@scope/required',
      '@redspark/rsh-api-workspace-files',
      '@redspark/rsh-typert-protocol',
      '@redspark/rsh-host-directory-picker-native',
      '@redspark/rsh-host-directory-picker',
    ])])
    const packageManifests = [
      ['@redspark/rsh-client-native-session', {
        dependencies: { '@redspark/rsh-api-workspace-files': 'workspace:^' },
      }],
      ['@redspark/rsh-api-workspace-files', {
        dependencies: { '@redspark/rsh-typert-protocol': 'workspace:^' },
        peerDependencies: { '@redspark/cordis': 'workspace:^' },
        peerDependenciesMeta: { '@redspark/cordis': { optional: true } },
      }],
      ['@redspark/rsh-typert-protocol', {
        peerDependencies: { '@redspark/cordis': 'workspace:^' },
        peerDependenciesMeta: { '@redspark/cordis': { optional: true } },
      }],
      ['@redspark/rsh-native-web-session-controller', {
        dependencies: { '@redspark/rsh-host-directory-picker-native': 'workspace:^' },
      }],
      ['@redspark/rsh-host-directory-picker-native', {
        dependencies: { '@redspark/rsh-host-directory-picker': 'workspace:^' },
        peerDependencies: { '@redspark/cordis': 'workspace:^' },
        peerDependenciesMeta: { '@redspark/cordis': { optional: true } },
      }],
      ['@redspark/rsh-host-directory-picker', {
        peerDependencies: { '@redspark/cordis': 'workspace:^' },
      }],
    ] as const
    for (const [name, manifest] of packageManifests) {
      const path = workspacePaths.get(name)
      if (path === undefined) throw new Error(`${name} fixture is missing`)
      writeFileSync(path, `${JSON.stringify({ name, ...manifest }, null, 2)}\n`)
    }

    const legacyEdges = await verifyRuntimeClosure(root, 'rsh/Programs/CLI/package.json', 'native-cli')
    expect(legacyEdges.failures).toEqual(expect.arrayContaining([
      expect.stringContaining('@redspark/rsh-host-directory-picker -> required legacy framework peer @redspark/cordis'),
      expect.stringContaining('@redspark/rsh-api-workspace-files -> legacy framework dependency @redspark/rsh-typert-protocol'),
    ]))

    const pickerPath = workspacePaths.get('@redspark/rsh-host-directory-picker')
    if (pickerPath === undefined) throw new Error('directory-picker fixture is missing')
    writeFileSync(pickerPath, `${JSON.stringify({
      name: '@redspark/rsh-host-directory-picker',
      peerDependencies: { '@redspark/cordis': 'workspace:^' },
      peerDependenciesMeta: { '@redspark/cordis': { optional: true } },
    }, null, 2)}\n`)
    const workspaceFilesPath = workspacePaths.get('@redspark/rsh-api-workspace-files')
    if (workspaceFilesPath === undefined) throw new Error('workspace-files fixture is missing')
    writeFileSync(workspaceFilesPath, `${JSON.stringify({
      name: '@redspark/rsh-api-workspace-files',
      peerDependencies: { '@redspark/cordis': 'workspace:^' },
      peerDependenciesMeta: { '@redspark/cordis': { optional: true } },
    }, null, 2)}\n`)
    expect((await verifyRuntimeClosure(root, 'rsh/Programs/CLI/package.json', 'native-cli')).failures).toEqual([])

    const cliPath = join(root, 'rsh/Programs/CLI/package.json')
    const cli = JSON.parse(readFileSync(cliPath, 'utf8')) as {
      dependencies: Record<string, string>
      optionalDependencies: Record<string, string>
    }
    cli.optionalDependencies['@redspark/rsh-task-scheduler'] = 'workspace:^'
    writeFileSync(cliPath, `${JSON.stringify(cli, null, 2)}\n`)

    const missingPlugin = plugins.find(plugin =>
      plugin !== '@redspark/rsh-task-scheduler' && plugin !== '@redspark/rsh-native-agent')
    if (missingPlugin === undefined) throw new Error('native CLI fixture has no other shipped plugin')
    const missingPluginPath = workspacePaths.get(missingPlugin)
    if (missingPluginPath === undefined) throw new Error(`${missingPlugin} fixture is missing`)
    rmSync(missingPluginPath)

    const nativeAgentPath = workspacePaths.get('@redspark/rsh-native-agent')
    if (nativeAgentPath === undefined) throw new Error('native-agent fixture is missing')
    writeFileSync(nativeAgentPath, `${JSON.stringify({
      name: '@redspark/rsh-native-agent',
      dependencies: { '@scope/required': 'workspace:^' },
      optionalDependencies: { '@scope/required': 'workspace:^' },
    }, null, 2)}\n`)
    const duplicateResult = await verifyRuntimeClosure(root, 'rsh/Programs/CLI/package.json', 'native-cli')
    expect(duplicateResult.failures).toEqual(expect.arrayContaining([
      expect.stringContaining('@redspark/rsh-task-scheduler is declared in both dependencies and optionalDependencies'),
      expect.stringContaining('@redspark/rsh-native-agent -> @scope/required is declared in both dependencies and optionalDependencies'),
    ]))

    delete cli.dependencies['@redspark/rsh-task-scheduler']
    cli.optionalDependencies['@redspark/rsh-task-scheduler'] = 'workspace:^'
    writeFileSync(cliPath, `${JSON.stringify(cli, null, 2)}\n`)

    writeFileSync(nativeAgentPath, `${JSON.stringify({
      name: '@redspark/rsh-native-agent',
      peerDependencies: {
        '@redspark/cordis': 'workspace:^',
        '@scope/required': 'workspace:^',
      },
    }, null, 2)}\n`)

    const result = await verifyRuntimeClosure(root, 'rsh/Programs/CLI/package.json', 'native-cli')

    expect(result.failures).toEqual(expect.arrayContaining([
      expect.stringContaining('@redspark/rsh-task-scheduler'),
      expect.stringContaining(`${missingPlugin} [workspace package not found]`),
      expect.stringContaining('required legacy framework peer @redspark/cordis'),
      expect.stringContaining('@scope/required'),
    ]))
  })
})
