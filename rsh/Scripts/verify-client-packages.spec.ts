/** Tests for client package modes and module requests. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectClientPackageViolations,
  collectLocalSourceSpecifiers,
  collectRuntimeSourcePackageUses,
  collectRuntimeSourceSpecifiers,
  collectSourcePackageUses,
  fixClientPackageManifests,
  readClientDeclarations,
  type ClientDeclaration,
  type ClientPackage,
  type ClientPackageFacts,
} from './verify-client-packages.ts'

const CORDIS = '@redspark/cordis'
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function declaration(
  short: string,
  fields: Partial<Omit<ClientDeclaration, 'name' | 'manifest'>> = {},
): ClientDeclaration {
  return {
    name: short.startsWith('@') ? short : '@redspark/rsh-client-' + short,
    manifest: 'rsh/Programs/Web/client/' + short.replace(/^.*\//, '') + '/package.json',
    dynamic: true,
    external: [],
    inject: [],
    runtimeSourceUses: {},
    runtimeSourceSpecifiers: {},
    ...fields,
  }
}

function pkg(
  short: string,
  fields: Partial<Omit<ClientPackage, 'name' | 'manifest'>> = {},
): ClientPackage {
  return {
    ...declaration(short),
    staticLinked: false,
    sourceUses: {},
    runtimeSourceUses: {},
    dependencies: {},
    peerDependencies: { [CORDIS]: 'workspace:^' },
    devDependencies: { [CORDIS]: 'workspace:^' },
    ...fields,
  }
}

function facts(
  packages: readonly ClientPackage[],
  options: Partial<Omit<ClientPackageFacts, 'packages'>> = {},
): ClientPackageFacts {
  return {
    packages,
    declarations: options.declarations ?? packages,
    staticLinkedPackages: options.staticLinkedPackages ?? new Set(
      packages.filter(item => item.staticLinked).map(item => item.name),
    ),
    platformModules: options.platformModules ?? [],
    preloadedExternals: options.preloadedExternals ?? [],
    parserPreloadIds: options.parserPreloadIds
      ?? (options.preloadedExternals ?? []).map(value => value.replace(/\/client$/, '')),
    malformed: options.malformed ?? [],
  }
}

describe('source package uses', () => {
  it('counts type imports, module augmentations, dynamic imports, and JSX', () => {
    const uses = collectSourcePackageUses('feature.tsx', [
      "import type { A } from '@redspark/rsh-a/subpath'",
      "declare module '@redspark/rsh-client-ui-slots' {}",
      "const load = () => import('@redspark/rsh-b/remote')",
      'export const view = <div />',
      "export type { Local } from './local.ts'",
    ].join('\n'))

    expect([...uses].sort()).toEqual([
      '@redspark/rsh-a',
      '@redspark/rsh-b',
      '@redspark/rsh-client-ui-slots',
      'react',
    ])
    expect([...collectRuntimeSourcePackageUses('feature.tsx', [
      "import type { A } from '@redspark/rsh-a/subpath'",
      "declare module '@redspark/rsh-client-ui-slots' {}",
      "const load = () => import('@redspark/rsh-b')",
      'export const view = <div />',
    ].join('\n'))].sort()).toEqual([
      '@redspark/rsh-b',
      'react',
    ])
    expect([...collectRuntimeSourceSpecifiers('feature.tsx', [
      "import type { A } from '@redspark/rsh-a/subpath'",
      "const load = () => import('@redspark/rsh-b/remote')",
      'export const view = <div />',
    ].join('\n'))].sort()).toEqual([
      '@redspark/rsh-b/remote',
      'react',
    ])
    expect([...collectLocalSourceSpecifiers('feature.ts', [
      "import type { A } from './types.ts'",
      "export { value } from './value.ts'",
      "const load = () => import('./lazy.ts')",
      "const legacy = require('./legacy.ts')",
      "declare module './augmentation.ts' {}",
      "import '@redspark/rsh-a'",
    ].join('\n'))].sort()).toEqual([
      './lazy.ts',
      './legacy.ts',
      './types.ts',
      './value.ts',
    ])
  })
})

describe('package modes', () => {
  it('accepts one dynamic package and one statically linked package', () => {
    const dynamic = pkg('feature')
    const shell = pkg('ui-slots', { dynamic: false, staticLinked: true })
    expect(collectClientPackageViolations(facts([dynamic, shell]))).toEqual([])
  })

  it('rejects a package with both modes or neither mode', () => {
    const both = pkg('both', { staticLinked: true })
    const neither = pkg('neither', { dynamic: false })
    const found = collectClientPackageViolations(facts([both, neither]))
    expect(found).toHaveLength(2)
    expect(found.join('\n')).toContain('must be dynamic or statically linked, not both')
    expect(found.join('\n')).toContain('has no supported client package mode')
  })

  it('classifies explicit native-profile packages outside the Cordis module-table modes', () => {
    const native = pkg('native-application', {
      dynamic: false,
      nativeProfileOnly: true,
      nativeProfileEntryValid: true,
    })
    expect(collectClientPackageViolations(facts([native]))).toEqual([])
    expect(collectClientPackageViolations(facts([{ ...native, dynamic: true }]))).toEqual([
      native.manifest + ': ' + native.name + ' must select the native Client target and export ./native, without'
      + ' declaring dsh.client or using the staticLinked preset',
    ])
    expect(collectClientPackageViolations(facts([{ ...native, nativeProfileEntryValid: false }]))).toEqual([
      native.manifest + ': ' + native.name + ' must select the native Client target and export ./native, without'
      + ' declaring dsh.client or using the staticLinked preset',
    ])
  })

  it('requires seeded workspace packages to use staticLinked and preloads to name dynamic rows', () => {
    const slots = declaration('ui-slots', { dynamic: false })
    const bootstrap = declaration('bootstrap', { dynamic: false })
    const found = collectClientPackageViolations(facts([], {
      declarations: [slots, bootstrap],
      platformModules: [slots.name],
      preloadedExternals: [bootstrap.name + '/client'],
    }))
    expect(found).toHaveLength(2)
    expect(found.join('\n')).toContain('does not use the staticLinked preset')
    expect(found.join('\n')).toContain('has no dynamic dsh.client row')
  })

  it('requires every preloaded external to have a parser preload row', () => {
    const bootstrap = declaration('bootstrap')
    expect(collectClientPackageViolations(facts([], {
      declarations: [bootstrap],
      preloadedExternals: [bootstrap.name + '/client'],
      parserPreloadIds: [],
    }))).toEqual([
      'rsh/Compatibility/DSH/web/frontend/src/platform.ts: parser-preloaded external '
      + '"@redspark/rsh-client-bootstrap/client" has no matching PARSER_PRELOAD_IDS row in '
      + 'rsh/Programs/Web/client/modules/src/index.ts',
    ])
  })
})

describe('module requests', () => {
  it('rejects runtime requests from one client feature package to another dynamic row', () => {
    const ui = declaration('ui', {
      external: ['@redspark/rsh-client-slots/client'],
      runtimeSourceUses: {
        '@redspark/rsh-client-slots': ['rsh/Programs/Web/client/ui/src/client/index.ts'],
      },
    })
    const slots = declaration('slots')
    expect(collectClientPackageViolations(facts([], { declarations: [ui, slots] }))).toEqual([
      ui.manifest + ': client feature package requests runtime external '
      + '"@redspark/rsh-client-slots/client"; import shared types only or call an injected Cordis service',
    ])
  })

  it('rejects stale externals and accepts a runtime import outside client feature packages', () => {
    const gateway = {
      ...declaration('@redspark/rsh-api-fixture-provider'), manifest: 'rsh/Programs/Web/api/fixture-provider/package.json',
    }
    const stale = { ...declaration('@redspark/rsh-api-stale', {
      external: ['@redspark/rsh-api-fixture-provider/client'],
    }), manifest: 'rsh/Programs/Web/api/stale/package.json' }
    const live = { ...declaration('@redspark/rsh-api-live', {
      external: ['@redspark/rsh-api-fixture-provider/client'],
      runtimeSourceUses: {
        '@redspark/rsh-api-fixture-provider': ['rsh/Programs/Web/api/live/src/client/index.ts'],
      },
      runtimeSourceSpecifiers: {
        '@redspark/rsh-api-fixture-provider/client': ['rsh/Programs/Web/api/live/src/client/index.ts'],
      },
    }), manifest: 'rsh/Programs/Web/api/live/package.json' }
    expect(collectClientPackageViolations(facts([], {
      declarations: [gateway, stale, live],
    }))).toEqual([
      stale.manifest + ': dsh.client.external "@redspark/rsh-api-fixture-provider/client"'
      + ' has no runtime import or re-export in production source; remove the stale declaration',
    ])
  })

  it('requires the exact external subpath to be imported at runtime', () => {
    const gateway = {
      ...declaration('@redspark/rsh-api-fixture-provider'), manifest: 'rsh/Programs/Web/api/fixture-provider/package.json',
    }
    const subject = { ...declaration('@redspark/rsh-api-fixture-consumer', {
      external: ['@redspark/rsh-api-fixture-provider/client'],
      runtimeSourceUses: {
        '@redspark/rsh-api-fixture-provider': ['rsh/Programs/Web/api/fixture-consumer/src/client/index.ts'],
      },
      runtimeSourceSpecifiers: {
        '@redspark/rsh-api-fixture-provider/remote': ['rsh/Programs/Web/api/fixture-consumer/src/client/index.ts'],
      },
    }), manifest: 'rsh/Programs/Web/api/fixture-consumer/package.json' }
    expect(collectClientPackageViolations(facts([], { declarations: [gateway, subject] }))).toEqual([
      subject.manifest + ': dsh.client.external "@redspark/rsh-api-fixture-provider/client"'
      + ' has no runtime import or re-export in production source; remove the stale declaration',
    ])
  })

  it('rejects an explicit baseline request', () => {
    const ui = declaration('ui', { external: ['react'] })
    expect(collectClientPackageViolations(facts([], {
      declarations: [ui],
      platformModules: ['react'],
    }))).toEqual([
      ui.manifest + ': dsh.client.external repeats baseline module "react"; remove the explicit declaration',
    ])
  })

  it('rejects duplicates, empty values, self-requests, and missing suppliers', () => {
    const ui = declaration('ui', {
      external: ['', '@redspark/rsh-client-ui', '@redspark/rsh-missing', '@redspark/rsh-missing'],
      inject: ['', '@redspark/rsh-a', '@redspark/rsh-a'],
    })
    const found = collectClientPackageViolations(facts([], { declarations: [ui] }))
    expect(found).toHaveLength(6)
    expect(found.join('\n')).toContain('dsh.client.external contains an empty value')
    expect(found.join('\n')).toContain('dsh.client.inject contains an empty value')
    expect(found.join('\n')).toContain('names its own row')
    expect(found.join('\n')).toContain('has no supplier')
  })

  it('rejects synchronous module-request cycles but ignores inject cycles', () => {
    const a = { ...declaration('@redspark/rsh-api-a', {
      external: ['@redspark/rsh-api-b'],
      inject: ['@redspark/rsh-api-b'],
      runtimeSourceUses: { '@redspark/rsh-api-b': ['rsh/Programs/Web/api/a/src/client.ts'] },
      runtimeSourceSpecifiers: { '@redspark/rsh-api-b': ['rsh/Programs/Web/api/a/src/client.ts'] },
    }), manifest: 'rsh/Programs/Web/api/a/package.json' }
    const b = { ...declaration('@redspark/rsh-api-b', {
      external: ['@redspark/rsh-api-a'],
      inject: ['@redspark/rsh-api-a'],
      runtimeSourceUses: { '@redspark/rsh-api-a': ['rsh/Programs/Web/client/b/src/client.ts'] },
      runtimeSourceSpecifiers: { '@redspark/rsh-api-a': ['rsh/Programs/Web/client/b/src/client.ts'] },
    }), manifest: 'rsh/Programs/Web/api/b/package.json' }
    const found = collectClientPackageViolations(facts([], { declarations: [a, b] }))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('synchronous dsh.client.external cycle')
  })
})

describe('manifest declarations', () => {
  it('reports malformed arrays without hiding other packages', () => {
    const root = mkdtempSync(join(tmpdir(), 'client-packages-'))
    roots.push(root)
    const files: Record<string, unknown> = {
      'rsh/g/a/package.json': {
        name: '@f/a', dsh: { client: { external: 'react', inject: ['@f/b', 1] } },
      },
      'rsh/g/b/package.json': { name: '@f/b', dsh: { client: {} } },
      'rsh/Programs/SDK/python/sdk-runtime/src/redspark_harness_runtime/runtime/node/package.json': {
        name: '@f/deployed', dsh: { client: { external: 'not-source' } },
      },
      'rsh/Programs/SDK/python/sdk-runtime/src/redspark_harness_runtime/runtime/node/node_modules/@f/b/package.json': {
        name: '@f/b', dsh: { client: {} },
      },
    }
    for (const [path, value] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), JSON.stringify(value))
    }

    const result = readClientDeclarations(root)
    expect(result.declarations).toHaveLength(2)
    expect(result.malformed).toEqual([
      'rsh/g/a/package.json: @f/a dsh.client.external must be a string array',
      'rsh/g/a/package.json: @f/a dsh.client.inject must be a string array',
    ])
  })

  it('fixes malformed declaration entries without changing dependency sections', () => {
    const root = mkdtempSync(join(tmpdir(), 'client-packages-fix-'))
    roots.push(root)
    const subject = pkg('feature', {
      external: ['', 'react', '@redspark/rsh-client-feature', '@redspark/rsh-missing'],
      inject: ['', '@redspark/rsh-agent', '@redspark/rsh-agent'],
      sourceUses: {
        '@redspark/rsh-agent': ['rsh/Programs/Web/client/feature/src/index.ts'],
        '@redspark/rsh-client-ui-slots': ['rsh/Programs/Web/client/feature/src/view.tsx'],
      },
      dependencies: {
        [CORDIS]: 'workspace:^',
        '@redspark/rsh-agent': 'workspace:*',
      },
      peerDependencies: {
        '@redspark/rsh-client-ui-slots': 'workspace:^',
        '@redspark/cordis-plugin-loader': 'workspace:^',
      },
      devDependencies: {},
    })
    const slots = declaration('ui-slots', { dynamic: false })
    const manifest = {
      name: subject.name,
      dsh: { client: { external: subject.external, inject: subject.inject, platform: 'web' } },
      dependencies: subject.dependencies,
      peerDependencies: subject.peerDependencies,
      devDependencies: subject.devDependencies,
    }
    mkdirSync(dirname(join(root, subject.manifest)), { recursive: true })
    writeFileSync(join(root, subject.manifest), JSON.stringify(manifest))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ private: true }))

    expect(fixClientPackageManifests(root, facts([subject], {
      declarations: [subject, slots],
      staticLinkedPackages: new Set([slots.name]),
      platformModules: ['react', slots.name],
    }))).toEqual([subject.manifest])

    const fixed = JSON.parse(readFileSync(join(root, subject.manifest), 'utf8')) as {
      dsh: { client: { external: string[]; inject: string[] } }
      dependencies?: Record<string, string>
      peerDependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
    expect(fixed.dsh.client).toMatchObject({
      external: ['@redspark/rsh-missing'],
      inject: ['@redspark/rsh-agent'],
    })
    expect(fixed.dependencies).toEqual(subject.dependencies)
    expect(fixed.peerDependencies).toEqual(subject.peerDependencies)
    expect(fixed.devDependencies).toEqual(subject.devDependencies)
  })
})
