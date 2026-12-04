import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectPackageInvariantViolations,
  packageInvariantOwners,
} from './package-invariants.ts'
import { usesFlattenedPackageDependencies } from './package-dependency-policy.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function handwrittenInvariant(packageName: string): string {
  return `
export function registerInvariant(invariants, values) {
  return invariants.register(${JSON.stringify(packageName)}, (host, fail) => {
    host.on('probe/value', (key) => {
      if (!values.has(key)) fail('missing tracked value')
    })
  })
}
`
}

function fixture(options: {
  companion?: boolean
  packageName?: string
  packageDirectory?: string
  source?: string
  clientDeclaration?: boolean
  clientExport?: boolean
  invariantExport?: boolean
  invariantFile?: boolean
  invariantDependency?: boolean
  invariantReference?: boolean
  buildEntry?: boolean | string
  omissionReason?: boolean
} = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-package-invariants-'))
  roots.push(root)
  const packageDirectory = options.packageDirectory ?? 'rsh/Engine/core/probe'
  const dir = join(root, packageDirectory)
  mkdirSync(join(dir, 'src'), { recursive: true })
  const packageName = options.packageName ?? '@redspark/rsh-probe'
  const companion = options.companion ?? true
  const invariantExport = options.invariantExport ?? companion
  const invariantFile = options.invariantFile ?? companion
  const invariantDependency = options.invariantDependency ?? companion
  const invariantReference = options.invariantReference ?? companion
  const buildEntry = options.buildEntry ?? companion
  const exports = {
    ...(invariantExport ? { './invariant': {
      types: './lib/types/invariant.d.ts',
      default: './lib/invariant.js',
    } } : {}),
    ...(options.clientExport === true ? {
      './client': {
        types: './lib/types/client/index.d.ts',
        default: './lib/client.js',
      },
    } : {}),
  }
  const dsh = options.clientDeclaration === true ? { client: {} } : undefined
  const developmentOnlyInvariant = usesFlattenedPackageDependencies(
    `${packageDirectory}/package.json`,
    packageName,
    dsh,
  )
  const invariantReferencePath = packageDirectory.startsWith('rsh/Programs/Web/')
    ? '../../../../Core/runtime-diagnostics/invariants'
    : '../../../Core/runtime-diagnostics/invariants'
  const manifest = {
    name: packageName,
    ...(dsh === undefined ? {} : { dsh }),
    exports,
    files: ['lib/index.js', ...invariantFile ? ['lib/invariant.js'] : []],
    peerDependencies: !invariantDependency || developmentOnlyInvariant ? {} : {
      '@redspark/rsh-invariants': 'workspace:^',
    },
    devDependencies: !invariantDependency ? {} : {
      '@redspark/rsh-invariants': 'workspace:^',
    },
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(join(dir, 'tsconfig.json'), `${JSON.stringify({
    references: invariantReference ? [{ path: invariantReferencePath }] : [],
  }, null, 2)}\n`)
  if (companion) {
    writeFileSync(join(dir, 'src/invariant.ts'), options.source ?? handwrittenInvariant(packageName))
  }
  const buildConfig = typeof buildEntry === 'string'
    ? buildEntry
    : buildEntry ? "export default { entry: ['lib/types/index.js', 'lib/types/invariant.js'] }\n"
      : "export default { entry: ['lib/types/index.js'] }\n"
  writeFileSync(join(dir, 'tsdown.config.ts'), buildConfig)
  writeFileSync(
    join(dir, 'README.md'),
    options.omissionReason === false ? '# Probe\n' : '# Probe\n\nNo runtime invariant companion is published because this fixture owns no diverging observations.\n',
  )
  return root
}

function configSource(...lines: string[]): string {
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10)
}

describe('package invariant gate', () => {
  it('accepts a hand-owned checking companion with publication metadata', () => {
    expect(collectPackageInvariantViolations(fixture())).toEqual([])
  })

  it('checks the owner and failure reporter used by a Native companion', () => {
    const source = (packageName: string, check: string) => `
export const registerInvariant = (invariants, cache) =>
  invariants.register('${packageName}', (host, fail) => {
    host.on('domain/changed', (change) => { ${check} })
  })
`
    expect(collectPackageInvariantViolations(fixture({
      source: source('@redspark/rsh-probe', "if (!cache.has(change.key)) fail('missing record')"),
    }))).toEqual([])
    const violations = collectPackageInvariantViolations(fixture({
      source: source('@redspark/rsh-foreign', 'cache.has(change.key)'),
    }))
    expect(violations.map(({ message }) => message)).toEqual([
      'install function must use its bound failure reporter',
      expect.stringContaining('must register exactly its own package name'),
    ])
  })

  it('accepts a package that cleanly omits an invariant companion', () => {
    const root = fixture({ companion: false })
    expect(collectPackageInvariantViolations(root)).toEqual([])
    expect(packageInvariantOwners(root)).toEqual([])
  })

  it('requires an omitted companion to have a README reason sentence', () => {
    const violations = collectPackageInvariantViolations(fixture({
      companion: false,
      omissionReason: false,
    }))
    expect(violations).toContainEqual({
      path: 'rsh/Engine/core/probe/README.md',
      message: 'omitted companion requires a README "No ... companion is published" reason sentence',
    })
  })

  it('accepts development-only invariants for configured Host dependencies', () => {
    expect(collectPackageInvariantViolations(fixture({ packageName: '@redspark/rsh-llm' }))).toEqual([])
  })

  it('accepts development-only invariants for client packages', () => {
    expect(collectPackageInvariantViolations(fixture({
      packageName: '@redspark/rsh-client-probe',
      packageDirectory: 'rsh/Programs/Web/client/probe',
    }))).toEqual([])
  })

  it('accepts development-only invariants for packages with a dsh.client entry', () => {
    expect(collectPackageInvariantViolations(fixture({ clientDeclaration: true, clientExport: true }))).toEqual([])
  })

  it('keeps invariant peers for packages that only export a Client API', () => {
    expect(collectPackageInvariantViolations(fixture({ clientExport: true }))).toEqual([])
  })

  it('keeps invariant peers for experimental packages with a dsh.client entry', () => {
    expect(collectPackageInvariantViolations(fixture({
      packageDirectory: 'rsh/Modules/Community/experimental/probe',
      clientDeclaration: true,
      clientExport: true,
    }))).toEqual([])
  })

  it('accepts an invariant reference owned by a package-local leaf project', () => {
    const root = fixture({ invariantReference: false })
    const dir = join(root, 'rsh/Engine/core/probe')
    writeFileSync(join(dir, 'tsconfig.json'), `${JSON.stringify({
      files: [],
      references: [{ path: './tsconfig.host.json' }],
    }, null, 2)}\n`)
    writeFileSync(join(dir, 'tsconfig.host.json'), `${JSON.stringify({
      references: [{ path: '../../../Core/runtime-diagnostics/invariants' }],
    }, null, 2)}\n`)

    expect(collectPackageInvariantViolations(root)).toEqual([])
  })

  it('rejects missing publication metadata and build output', () => {
    const violations = collectPackageInvariantViolations(fixture({
      invariantExport: false,
      invariantFile: false,
      invariantDependency: false,
      invariantReference: false,
      buildEntry: false,
    }))
    expect(violations.map(violation => violation.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('exports["./invariant"]'),
      expect.stringContaining('peerDependency'),
      expect.stringContaining('devDependency'),
      expect.stringContaining('TypeScript project references'),
      expect.stringContaining('must bundle lib/types/invariant.js'),
    ]))
  })

  it('rejects publication and build wiring left behind after omission', () => {
    const violations = collectPackageInvariantViolations(fixture({
      companion: false,
      invariantExport: true,
      invariantFile: true,
      invariantReference: true,
      buildEntry: true,
    }))
    expect(violations.map(violation => violation.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('exports["./invariant"] must be omitted'),
      expect.stringContaining('files must omit lib/invariant.js'),
      expect.stringContaining('TypeScript project references must omit ../../../Core/runtime-diagnostics/invariants'),
      expect.stringContaining('build override must omit lib/types/invariant.js'),
    ]))
  })

  it.each([
    {
      name: 'supported brace entry list',
      companion: true,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "export default defineConfig({ entry: ['lib/types/{index,invariant,native,types}.js'] })"),
      message: undefined,
    },
    {
      name: 'missing companion entry',
      companion: true,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "export default defineConfig({ entry: ['lib/types/{index,native,types}.js'] })"),
      message: 'package build override must bundle lib/types/invariant.js',
    },
    {
      name: 'omitted companion entry',
      companion: false,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "export default defineConfig({ entry: ['lib/types/{index,invariant,native,types}.js'] })"),
      message: 'package build override must omit lib/types/invariant.js when src/invariant.ts is absent',
    },
    {
      name: 'supported entry helper',
      companion: true,
      buildEntry: configSource("import { defineConfig, entry } from 'tsdown'", "export default defineConfig([entry('lib/types/index.js'), entry('lib/types/invariant.js')])"),
      message: undefined,
    },
    {
      name: 'dynamic callback config without companion',
      companion: false,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "function configFactory(){ return { entry: ['lib/types/invariant.js'] } }; export default defineConfig(() => configFactory())"),
      message: 'package build override has an unsupported entry declaration',
    },
    {
      name: 'unknown identifier config without companion',
      companion: false,
      buildEntry: "const config = { entry: ['lib/types/invariant.js'] }; export default config",
      message: 'package build override has an unsupported entry declaration',
    },
    {
      name: 'computed entry map key collision',
      companion: true,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "const collision = String('index'); export default defineConfig({ entry: {[collision]: 'lib/types/invariant.js', index: 'lib/types/index.js'} })"),
      message: 'package build override has an unsupported entry declaration',
    },
    {
      name: 'local clientLibrary helper decoy',
      companion: true,
      buildEntry: "function clientLibrary(_name: string, _entries: readonly string[]){return {entry:['lib/types/index.js']}}; export default clientLibrary('@redspark/rsh-probe',['lib/types/invariant.js'])",
      message: 'package build override has an unsupported entry declaration',
    },
    {
      name: 'imported clientLibrary wrapper preserves entry',
      companion: false,
      packageDirectory: 'rsh/Programs/Web/client/ui-sidebar-documentpreview',
      packageName: '@redspark/rsh-client-ui-sidebar-documentpreview',
      buildEntry: configSource(
        "import { clientLibrary } from '../tsdown.client.ts'",
        "const bundle = clientLibrary('@redspark/rsh-client-ui-sidebar-documentpreview', ['lib/types/index.js'])",
        'const pdfWorker = []',
        "function pdfLicenseBanner() { return 'license' }",
        "function pdfAssets() { return '{}' }",
        'export default (options) => bundle(options).map(config =>',
        "  config.name?.endsWith('/client') === true ? { ...config,",
        '    banner: pdfLicenseBanner(), plugins: [config.plugins, pdfWorker],',
        '    define: { ...config.define, __RSH_PDFJS_ASSETS__: pdfAssets() },',
        '  } : config,',
        ')',
      ),
      message: undefined,
    },
    {
      name: 'canonical Client wrappers preserve static linked leaves',
      companion: false,
      packageDirectory: 'rsh/Programs/Web/client/ui-conversation',
      packageName: '@redspark/rsh-client-ui-conversation',
      buildEntry: configSource(
        "import { clientLibrary, staticLinkedLeaf } from '../tsdown.client.ts'",
        "const node = clientLibrary('@redspark/rsh-client-ui-conversation', ['lib/types/index.js'])",
        "const native = staticLinkedLeaf('@redspark/rsh-client-ui-conversation', ['lib/types/tool-records.js', 'lib/types/conversation-copy.js'])",
        'export default (args) => [...node(args), ...native(args)]',
      ),
      message: undefined,
    },
    {
      name: 'canonical Client-only wrapper preserves literal entry maps',
      companion: false,
      packageDirectory: 'rsh/Programs/Web/client/native-application',
      packageName: '@redspark/rsh-client-native-application',
      buildEntry: configSource(
        "import { defineConfig } from 'tsdown'",
        "import { clientOnly } from '../tsdown.client.ts'",
        "export default clientOnly([defineConfig({ name: '@redspark/rsh-client-native-application/client', entry: ['lib/types/index.js', 'lib/types/native.js', 'lib/types/controller.js'], outDir: 'lib', format: ['esm'], platform: 'browser', target: 'es2024', fixedExtension: false, dts: false, clean: false })])",
      ),
      message: undefined,
    },
    {
      name: 'entry map records emitted paths',
      companion: true,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "export default defineConfig({ entry: { invariant: 'lib/types/index.js' } })"),
      message: 'package build override must bundle lib/types/invariant.js',
    },
    {
      name: 'nested entry metadata is unsupported',
      companion: true,
      buildEntry: configSource("import { defineConfig } from 'tsdown'", "export default defineConfig({ entry: { index: 'lib/types/index.js', metadata: { note: 'lib/types/invariant.js' } } })"),
      message: 'package build override has an unsupported entry declaration',
    },
  ])('$name', ({ companion, packageDirectory, packageName, buildEntry, message }) => {
    const root = fixture({
      companion,
      ...(packageDirectory === undefined ? {} : { packageDirectory }),
      ...(packageName === undefined ? {} : { packageName }),
      buildEntry,
    })
    expect(existsSync(join(root, packageDirectory ?? 'rsh/Engine/core/probe', 'lib'))).toBe(false)
    const buildViolations = collectPackageInvariantViolations(root)
      .filter(violation => violation.path.endsWith('/tsdown.config.ts'))
    if (message === undefined) expect(buildViolations).toEqual([])
    else expect(buildViolations.map(violation => violation.message)).toContain(message)
  })

  it('rejects foreign, duplicate, and unresolved registrations', () => {
    const source = `
const selected = process.env.PACKAGE_NAME
export function registerInvariant(invariants) {
  invariants.register('@redspark/rsh-foreign', (host, fail) => { fail('foreign observation') })
  return invariants.register(selected!, (host, fail) => { fail('unknown owner observation') })
}
`
    const violations = collectPackageInvariantViolations(fixture({ source }))
    expect(violations.map(violation => violation.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('must resolve to a local string constant'),
      expect.stringContaining('must register exactly its own package name'),
    ]))
  })

  it('rejects generated companions and checks the bound failure reporter', () => {
    const generated = fixture({
      source: `/** @generated */
${handwrittenInvariant('@redspark/rsh-probe')}`,
    })
    expect(collectPackageInvariantViolations(generated).map(violation => violation.message))
      .toContain('invariant companions must be hand-owned and may not carry @generated markers')

    const reporterFree = fixture({
      source: "export const registerInvariant = invariants => invariants.register('@redspark/rsh-probe', host => { void host })",
    })
    expect(collectPackageInvariantViolations(reporterFree).map(violation => violation.message))
      .toContain('install function must accept the bound failure reporter as its second parameter')

    const unused = fixture({
      source: "export const registerInvariant = invariants => invariants.register('@redspark/rsh-probe', (host, fail) => { void host })",
    })
    expect(collectPackageInvariantViolations(unused).map(violation => violation.message))
      .toContain('install function must use its bound failure reporter')
  })

  it('rejects an installer the verifier cannot check', () => {
    const source = `
const install = (host, fail) => { fail('decoy') }
export const registerInvariant = invariants => invariants.register('@redspark/rsh-probe', install)
`
    expect(collectPackageInvariantViolations(fixture({ source })).map(violation => violation.message))
      .toContain('line 3: invariant registration must use an inline callback')
  })

  it.each([
    'export default { registerInvariant }',
    "export * as default from './probe.ts'",
  ])('rejects a default companion export', (defaultExport) => {
    const source = `${handwrittenInvariant('@redspark/rsh-probe')}
${defaultExport}
`
    expect(collectPackageInvariantViolations(fixture({ source })).map(violation => violation.message))
      .toContain('must publish registerInvariant as a named export only')
  })

  it('rejects empty installers because packages without a check omit the companion', () => {
    const source = "export const registerInvariant = invariants => invariants.register('@redspark/rsh-probe', () => {})"
    expect(collectPackageInvariantViolations(fixture({ source })).map(violation => violation.message))
      .toContain('empty install function is unnecessary; omit the companion and its publication wiring')
  })
})
