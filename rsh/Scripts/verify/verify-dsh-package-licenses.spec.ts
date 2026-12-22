import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectRshPackageLicenses } from './verify-dsh-package-licenses.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeManifest(root: string, file: string, manifest: Record<string, unknown>): void {
  const path = join(root, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
}

function writeText(root: string, file: string, contents: string): void {
  const path = join(root, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

function createWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-package-licenses-'))
  roots.push(root)
  writeManifest(root, 'package.json', {
    name: '@redspark/rsh-root',
    license: 'MIT',
    workspaces: ['rsh/Programs/*', 'rsh/Engine/*/*', 'rsh/Modules/Official/*/*', 'rsh/Core/vendor/*'],
  })
  return root
}

const ACP_CHILD = 'rsh/Modules/Official/subagent/acp-child'
const ACP_LICENSE_FILES = ['LICENSE-MITNC-TEMPLATE.txt', 'LICENSE-REDSPARK-RESEARCH.txt', 'LICENSE-UPSTREAM-MIT.txt']

function writeAcpLicenseFiles(root: string): void {
  writeText(root, `${ACP_CHILD}/LICENSE`, 'Package license index\n')
  for (const file of ACP_LICENSE_FILES) {
    writeText(root, file, `${file} fixture\n`)
    writeText(root, `${ACP_CHILD}/${file}`, `${file} fixture\n`)
  }
}

describe('DSH package license gate', () => {
  it('checks unhyphenated CLI and rsh-prefixed package names while ignoring private root and other families', () => {
    const root = createWorkspace()
    writeManifest(root, 'rsh/Programs/CLI/package.json', { name: '@redspark/rsh', license: 'MIT' })
    writeText(root, 'rsh/Programs/CLI/LICENSE', 'CLI MIT fixture\n')
    writeManifest(root, 'rsh/Engine/core/agent/package.json', {
      name: '@redspark/rsh-agent',
      license: 'BSD-3-Clause',
    })
    writeManifest(root, 'rsh/Core/vendor/cordis/package.json', {
      name: '@redspark/cordis',
      license: 'BSD-3-Clause',
    })

    expect(inspectRshPackageLicenses(root)).toEqual({
      packageCount: 2,
      failures: [
        'rsh/Engine/core/agent/package.json: @redspark/rsh-agent must declare "license": "MIT"; found "BSD-3-Clause".',
      ],
    })
  })

  it('rejects a CLI package that would fall back to the repository index', () => {
    const root = createWorkspace()
    writeManifest(root, 'rsh/Programs/CLI/package.json', { name: '@redspark/rsh', license: 'MIT' })

    expect(inspectRshPackageLicenses(root).failures).toEqual([
      'rsh/Programs/CLI/package.json: missing package MIT license LICENSE.',
    ])
  })

  it('rejects a missing license declaration', () => {
    const root = createWorkspace()
    writeManifest(root, 'rsh/Engine/core/agent/package.json', { name: '@redspark/rsh-agent' })

    expect(inspectRshPackageLicenses(root).failures).toEqual([
      'rsh/Engine/core/agent/package.json: @redspark/rsh-agent must declare "license": "MIT"; found undefined.',
    ])
  })

  it('accepts the exact ACP child research-license package and payload', () => {
    const root = createWorkspace()
    const manifestPath = 'rsh/Modules/Official/subagent/acp-child/package.json'
    writeAcpLicenseFiles(root)
    writeManifest(root, manifestPath, {
      name: '@redspark/rsh-acp-child',
      license: 'SEE LICENSE IN LICENSE-REDSPARK-RESEARCH.txt',
      files: [...ACP_LICENSE_FILES, 'lib/index.js'],
    })

    expect(inspectRshPackageLicenses(root)).toEqual({ packageCount: 1, failures: [] })
  })

  it('rejects the research license for another package identity or repository path', () => {
    const root = createWorkspace()
    const researchLicense = 'SEE LICENSE IN LICENSE-REDSPARK-RESEARCH.txt'
    writeManifest(root, 'rsh/Modules/Official/subagent/acp-child/package.json', {
      name: '@redspark/rsh-subagent-acp',
      license: researchLicense,
      files: ['LICENSE-REDSPARK-RESEARCH.txt'],
    })
    writeManifest(root, 'rsh/Engine/subagent/acp-child/package.json', {
      name: '@redspark/rsh-acp-child',
      license: researchLicense,
      files: ['LICENSE-REDSPARK-RESEARCH.txt'],
    })

    expect(inspectRshPackageLicenses(root)).toEqual({
      packageCount: 2,
      failures: [
        'rsh/Engine/subagent/acp-child/package.json: @redspark/rsh-acp-child must declare "license": "MIT"; '
        + 'found "SEE LICENSE IN LICENSE-REDSPARK-RESEARCH.txt".',
        'rsh/Modules/Official/subagent/acp-child/package.json: expected package name '
        + '@redspark/rsh-acp-child; found "@redspark/rsh-subagent-acp".',
      ],
    })
  })

  it('requires the research declaration and packaged license file entry', () => {
    const root = createWorkspace()
    writeAcpLicenseFiles(root)
    writeManifest(root, 'rsh/Modules/Official/subagent/acp-child/package.json', {
      name: '@redspark/rsh-acp-child',
      license: 'MIT',
      files: 'lib/index.js',
    })

    expect(inspectRshPackageLicenses(root).failures).toEqual([
      'rsh/Modules/Official/subagent/acp-child/package.json: @redspark/rsh-acp-child must declare '
      + '"license": "SEE LICENSE IN LICENSE-REDSPARK-RESEARCH.txt"; found "MIT".',
      ...ACP_LICENSE_FILES.map(file => (
        `${ACP_CHILD}/package.json: @redspark/rsh-acp-child must include "${file}" in "files".`
      )),
    ])
  })

  it.each(ACP_LICENSE_FILES)('rejects a missing or changed package copy of %s', (file) => {
    const root = createWorkspace()
    const manifestPath = `${ACP_CHILD}/package.json`
    const packageLicense = `${ACP_CHILD}/${file}`
    writeAcpLicenseFiles(root)
    writeManifest(root, manifestPath, {
      name: '@redspark/rsh-acp-child',
      license: 'SEE LICENSE IN LICENSE-REDSPARK-RESEARCH.txt',
      files: ACP_LICENSE_FILES,
    })
    rmSync(join(root, file))
    rmSync(join(root, packageLicense))

    expect(inspectRshPackageLicenses(root).failures).toEqual([
      `${manifestPath}: missing repository license ${file}.`,
      `${manifestPath}: missing package license ${file}.`,
    ])

    writeText(root, file, 'license fixture\n')
    expect(inspectRshPackageLicenses(root).failures).toEqual([
      `${manifestPath}: missing package license ${file}.`,
    ])

    writeText(root, packageLicense, 'different license text\n')
    expect(inspectRshPackageLicenses(root).failures).toEqual([
      `${manifestPath}: package license ${file} must match repository ${file}.`,
    ])
  })
})
