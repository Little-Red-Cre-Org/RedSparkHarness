/**
 * Quick comprehensive documentation-standard tests: the reference example
 * stays valid, the consolidated `dsh-doc` skill carries no stale copied
 * website values or prototype-era language, and the kind system maps each
 * label to exactly one skill template. Session release records match the
 * writer bound, bilingual counterpart, and evidence links. These run in `pnpm run test` and
 * `pnpm run test:docs` to guard the standard between heavier corpus gates.
 * @module rsh/Scripts/doc-standard.spec
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { JSON_SCHEMA, load } from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { readCurrentSessionFormatVersion } from './gen-session-format-catalog.ts'
import { PACKAGE_MANIFEST_GLOBS } from './workspace-manifest-globs.ts'

const root = resolve(import.meta.dirname, '..', '..')
const PACKAGE_DIRECTORIES = [...new Set(PACKAGE_MANIFEST_GLOBS
  .flatMap(pattern => globSync(pattern, { cwd: root, exclude: ['**/node_modules/**'] }))
  .map(file => dirname(file).replaceAll('\\', '/')))]
const PACKAGE_GROUP_DIRECTORIES = new Set(PACKAGE_DIRECTORIES.map(dirname))

function packageReadmes(): string[] {
  const owners = [...new Set(['rsh', ...PACKAGE_GROUP_DIRECTORIES, ...PACKAGE_DIRECTORIES])]
  return owners
    .flatMap(owner => ['README.md', 'README.zh.md'].map(file => `${owner}/${file}`))
    .filter(file => existsSync(resolve(root, file)))
    .sort()
}

/**
 * The kind system: each label maps to exactly one template in the dsh-doc
 * skill. The check derives the expected kind from the same mechanical facts
 * the skill documents; a kind without a template, a template without a kind,
 * or a document whose kind does not match its position fails here.
 */
const KIND_TEMPLATES: Readonly<Record<string, string>> = {
  'package-group': '.agents/skills/dsh-doc/templates/package-group.md',
  'package-reference': '.agents/skills/dsh-doc/templates/package-reference.md',
  'package-library': '.agents/skills/dsh-doc/templates/package-library.md',
  'package-bundle': '.agents/skills/dsh-doc/templates/package-bundle.md',
}

/**
 * Audited packages whose entry is a plain module API rather than a Cordis
 * plugin (`apply` export or a default service export) or an installable
 * bundle (`dsh.bundle.patch`). Each entry names why the package is a
 * library; the check re-derives the entry shape so a stale entry fails loud.
 */
const PACKAGE_LIBRARIES: Readonly<Record<string, string>> = {
  'rsh/Core/util/errors': 'Portable error values and diagnostics without a service registration.',
  'rsh/Core/runtime-diagnostics/native-runtime': 'Portable native installation and resource ownership API; no Cordis plugin entry.',
  'rsh/Compatibility/DSH/boot/app-boot': 'Boot library the app bins import; plain helper exports.',
  'rsh/Compatibility/DSH/boot/cmdline': 'Command-line library the app bins import; plain module exports.',
  'rsh/Compatibility/DSH/bridge/http-routes-cordis': 'Cordis service and event declaration augmentation; it has no Cordis Provider entry.',
  'rsh/Programs/Web/client/store': 'Browser-side state primitives; plain function/type exports.',
  'rsh/Programs/Web/client/ui-primitives': 'Browser-side UI component library; plain component exports.',
  'rsh/Programs/Web/client/ui-slots': 'Browser-side slot-map declarations; plain type exports.',
  'rsh/Programs/Web/client/web': 'Browser application boot library; exports the app entry and static module table.',
  'rsh/Compatibility/DSH/web/frontend': 'Compatibility browser shell library; exports AppWebEntry and its static module table without a Cordis plugin entry.',
  'rsh/Engine/core/scope': 'Scoped-context primitives; exports functions and types without a plugin entry.',
  'rsh/Engine/workspace/workspace-definition': 'Workspace identity and consumer types without a plugin entry.',
  'rsh/Modules/Community/experimental/webworker-packer': 'Build-time VFS image packer and command library.',
  'rsh/Modules/Community/experimental/webworker-runtime': 'Browser worker runtime library with explicit host entry points.',
  'rsh/Modules/Official/hooks/hook-protocol': 'Shared wire-protocol library between the hook bridges.',
  'rsh/Core/identity/anonymous-user-id': 'Harness-home identity helper with no plugin registration.',
  'rsh/Modules/Official/sandbox/sandbox-windows-acl': 'Windows ACL sandbox library consumed by sandbox-local.',
  'rsh/Programs/SDK/packages/client': 'Client-process library; the spawned runtime owns plugin behavior.',
  'rsh/Engine/subagent/sdk-protocol': 'Wire-protocol library with type declarations and transport helpers only.',
  'rsh/Modules/Official/subagent/acp-protocol': 'Versioned ACP policy-metadata library with validation helpers and no plugin entry.',
  'rsh/Engine/subagent/sdk-runtime': 'Shared SDK client and Session API implementation without a plugin entry.',
  'rsh/Engine/session/session-format': 'Pure Session format planning, codec dispatch, and lossless JSON library.',
  'rsh/Engine/session/session-format-catalog': 'Generated build-static Session format inventory with no plugin registration.',
  'rsh/Engine/session/session-format-v0-to-v1': 'Pure released-v0 codec and adjacent migration library.',
  'rsh/Engine/session/session-format-v2-to-v3': 'Pure released-v2 codec and adjacent migration library.',
  'rsh/Engine/session/session-telemetry': 'Telemetry Service Definition and capture library; providers mount the backend.',
  'rsh/Engine/core/approval-definition': 'Portable approval contracts and audit types without a plugin entry.',
  'rsh/Engine/context/tmux-context-definition': 'Native service declarations shared by the Provider and application without a plugin entry.',
  'rsh/Engine/context/request-context-definition': 'Native request-context service declarations shared by Providers and applications without a plugin entry.',
  'rsh/Engine/core/code-runtime-definition': 'Portable code-runtime contracts without a plugin entry.',
  'rsh/Engine/session/session-title-llm': 'Shared LLM title-provider registration and request policy.',
  'rsh/Engine/subagent/subagent-in-process-driver': 'Shared one-shot child-agent driver used by provider plugins.',
  'rsh/Core/subprocess/win32-process': 'Low-level Win32 process and Job Object primitives.',
  'rsh/Tests/test-support/session-snapshot': 'Test infrastructure; mounts nothing into a product composition.',
  'rsh/Tests/test-support/agent-loop-testkit': 'Test helper library; mounts nothing into a product composition.',
  'rsh/Tests/test-support/client-runtime': 'Browser-side test infrastructure.',
  'rsh/Programs/Web/api/workspace-files': 'Shared file response types and bounded text paging without a plugin entry.',
  'rsh/Programs/Web/client/ui-conversation': 'Conversation types, tool records, and dictionaries without a plugin entry.',
  'rsh/Tests/test-support/llm-mock-server': 'Test server library; substitutes provider wire behavior.',
  'rsh/Tests/test-support/loader-smoke': 'Test harness library; mounts nothing into a product composition.',
  'rsh/Tests/test-support/remote-mock': 'Browser-side test infrastructure; mounts nothing into a product composition.',
  'rsh/Core/typert/generator': 'Build-time generator run outside any agent runtime.',
  'rsh/Core/typert/protocol': 'Compiler-independent protocol declarations.',
  'rsh/Programs/TUI/terminal-ui': 'Pure shared Ink presentation and terminal text helpers.',
  'rsh/Core/util/atomic-write': 'Zero-dependency filesystem write utility.',
  'rsh/Core/util/brand': 'Stateless nominal-string and canonical-key constructors.',
  'rsh/Core/util/crypto': 'Zero-dependency identifier minting utility.',
  'rsh/Core/util/deque': 'Zero-dependency circular deque utility.',
  'rsh/Core/util/chunked-list': 'Persistent collection operations and checkpoint validation without a plugin surface.',
  'rsh/Core/util/json-rpc-line': 'Caller-owned Node stream transport with no plugin registration.',
  'rsh/Core/util/home-paths': 'Zero-dependency harness-home path resolver.',
  'rsh/Core/util/launch-environment': 'Zero-dependency environment resolver.',
  'rsh/Core/util/native-command': 'Host-side subprocess runner utility.',
  'rsh/Core/util/output-retention': 'Zero-dependency retention utility.',
  'rsh/Core/util/package-manifest': 'Shared package manifest declarations with type-only exports.',
  'rsh/Core/util/time': 'Zero-dependency time-zone canonicalization utility.',
  'rsh/Core/util/timeout': 'Zero-dependency timeout utility.',
  'rsh/Core/util/values': 'Stateless lossless-JSON and immutable-value helpers.',
  'rsh/Core/util/workspace-path': 'Zero-dependency Workspace path formatter.',
  'rsh/Core/util/http-routes': 'Framework-neutral HTTP route contracts and a drainable table; plain module exports without a plugin entry.',
}

const SUBPATH_LIBRARY_ENTRIES: Readonly<Record<string, readonly string[]>> = {
  'rsh/Programs/Web/api/workspace-files': ['src/types.ts', 'src/native-helpers.ts'],
  'rsh/Programs/Web/client/ui-conversation': ['src/native-types.ts', 'src/tool-records.ts', 'src/conversation-copy.ts'],
}

function readFrontmatter(file: string): Record<string, unknown> {
  const source = readFileSync(resolve(root, file), 'utf8')
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(source)
  expect(match, `${file}: YAML frontmatter`).not.toBeNull()
  const metadata = load(match?.[1] ?? '')
  expect(metadata, `${file}: frontmatter object`).toBeTypeOf('object')
  expect(Array.isArray(metadata), `${file}: frontmatter object`).toBe(false)
  return metadata as Record<string, unknown>
}

function packageDir(file: string): string {
  return file.replaceAll('\\', '/').replace(/\/README\.zh\.md$/, '').replace(/\/README\.md$/, '')
}

/** Whether the package manifest declares `dsh.bundle.patch`. */
function declaresBundle(dir: string): boolean {
  const manifest = resolve(root, dir, 'package.json')
  if (!existsSync(manifest)) return false
  const metadata = JSON.parse(readFileSync(manifest, 'utf8')) as { dsh?: { bundle?: { patch?: string } } }
  return metadata.dsh?.bundle?.patch !== undefined
}

/** The expected kind for one package README, from the facts the skill documents. */
function expectedKind(file: string): string {
  const normalized = file.replaceAll('\\', '/')
  const dir = packageDir(normalized)
  if (normalized.split('/').length <= 3 || dir === 'rsh' || PACKAGE_GROUP_DIRECTORIES.has(dir)) return 'package-group'
  if (declaresBundle(dir)) return 'package-bundle'
  if (Object.hasOwn(PACKAGE_LIBRARIES, dir)) return 'package-library'
  return 'package-reference'
}

function packageReadmeMetadataErrors(file: string, metadata: Record<string, unknown>): string[] {
  const errors: string[] = []
  if (metadata.kind !== expectedKind(file)) errors.push(`kind must be ${expectedKind(file)}`)
  if (typeof metadata.description !== 'string' || metadata.description.trim() === '') {
    errors.push('description must be a non-empty string')
  }
  for (const field of ['name', 'audience', 'tags', 'i18n']) {
    if (field in metadata) errors.push(`${field} is redundant or has no governed consumer`)
  }
  return errors
}

function packageReadmeStructureErrors(file: string, source: string): string[] {
  const chinese = file.endsWith('.zh.md')
  const required = chinese
    ? [[/^## 概述$/m, '概述'], [/^## 目录$/m, '目录'], [/^#{2,3} 开发备注$/m, '开发备注']] as const
    : [[/^## Summary$/m, 'Summary'], [/^## Table of Contents$/m, 'Table of Contents'], [/^#{2,3} Dev Note$/m, 'Dev Note']] as const
  return required.flatMap(([pattern, label]) => pattern.test(source) ? [] : [`missing ${label}`])
}

interface SessionFormatRelease {
  latestReleasedVersion: number
  evidenceTag: string
}

/** Validate the release record and evidence links; throw on malformed or inconsistent input. */
function validateSessionFormatRelease(source: string, currentWriterVersion: number): SessionFormatRelease {
  const normalized = source.replaceAll('\r\n', '\n')
  const openings = [...normalized.matchAll(/^```yaml session-format-release[ \t]*$/gmu)]
  if (openings.length !== 1) throw new Error('Expected exactly one session-format-release record')
  const block = /^```yaml session-format-release[ \t]*\n([\s\S]*?)^```[ \t]*$/mu.exec(normalized)
  if (block === null) throw new Error('Expected a closed session-format-release record')
  const metadata: unknown = load(block[1]!, { schema: JSON_SCHEMA })
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('Session format release record must be a mapping')
  }
  const fields = Object.keys(metadata).sort()
  if (fields.join(',') !== 'evidenceTag,latestReleasedVersion') {
    throw new Error('Session format release record requires exactly latestReleasedVersion and evidenceTag')
  }
  const { latestReleasedVersion, evidenceTag } = metadata as Record<string, unknown>
  if (typeof latestReleasedVersion !== 'number' || !Number.isSafeInteger(latestReleasedVersion)
    || latestReleasedVersion < 0) {
    throw new Error('latestReleasedVersion must be a non-negative safe integer')
  }
  if (latestReleasedVersion > currentWriterVersion) {
    throw new Error('latestReleasedVersion must not exceed the current writer version')
  }
  if (typeof evidenceTag !== 'string'
    || !/^dsh-v\d+\.\d+\.\d+(?:-[\dA-Za-z]+(?:[.-][\dA-Za-z]+)*)?(?:\+[\dA-Za-z]+(?:[.-][\dA-Za-z]+)*)?$/u.test(evidenceTag)) {
    throw new Error('evidenceTag must be a non-empty dsh-v version tag without URL delimiters')
  }
  const repository = 'https://github.com/redspark-harness/redspark-harness'
  for (const link of [
    `${repository}/releases/tag/${evidenceTag}`,
    `${repository}/blob/${evidenceTag}/packages/core/session/src/types.ts`,
  ]) {
    if (!normalized.includes(`](${link})`)) throw new Error(`Missing matching evidence link: ${link}`)
  }
  return { latestReleasedVersion, evidenceTag }
}

function sessionFormatReleaseFixture(): { record: SessionFormatRelease; body: string; links: string; source: string } {
  const record = validateSessionFormatRelease(
    readFileSync(resolve(root, 'rsh/Docs/session-format-status.md'), 'utf8'),
    readCurrentSessionFormatVersion(root),
  )
  const body = `latestReleasedVersion: ${record.latestReleasedVersion}\nevidenceTag: ${record.evidenceTag}`
  const repository = 'https://github.com/redspark-harness/redspark-harness'
  const links = `[release](${repository}/releases/tag/${record.evidenceTag})\n`
    + `[source](${repository}/blob/${record.evidenceTag}/packages/core/session/src/types.ts)`
  return { record, body, links, source: releaseDocument(body, links) }
}

function releaseDocument(body: string, links: string): string {
  return `\`\`\`yaml session-format-release\n${body}\n\`\`\`\n\n${links}\n`
}

describe('Session format release authority', () => {
  it('keeps the bilingual release records equal and consistent with the writer and evidence links', () => {
    const records = ['rsh/Docs/session-format-status.md', 'rsh/Docs/session-format-status.zh.md'].map(file =>
      validateSessionFormatRelease(readFileSync(resolve(root, file), 'utf8'), readCurrentSessionFormatVersion(root)),
    )
    expect(records[0]).toEqual(records[1])
  })

  it('accepts a released writer and a newer development writer, including format zero', () => {
    const { record, body, links, source } = sessionFormatReleaseFixture()
    expect(validateSessionFormatRelease(source, record.latestReleasedVersion)).toEqual(record)
    expect(validateSessionFormatRelease(source, record.latestReleasedVersion + 1)).toEqual(record)
    const zero = releaseDocument(body.replace(`latestReleasedVersion: ${record.latestReleasedVersion}`, 'latestReleasedVersion: 0'), links)
    expect(validateSessionFormatRelease(zero, 0)).toEqual({ ...record, latestReleasedVersion: 0 })
  })

  it('rejects missing, duplicated, unclosed, and malformed release records', () => {
    const { record, body, links, source } = sessionFormatReleaseFixture()
    for (const invalid of [
      links,
      source + source,
      source + '\n```yaml session-format-release\n',
      `\`\`\`yaml session-format-release\n${body}`,
      releaseDocument('[unterminated', links),
      releaseDocument('', links),
      releaseDocument('null', links),
      releaseDocument('scalar', links),
      releaseDocument(`- latestReleasedVersion: ${record.latestReleasedVersion}`, links),
      releaseDocument(`${body}\n---\n${body}`, links),
    ]) {
      expect(() => validateSessionFormatRelease(invalid, record.latestReleasedVersion), invalid).toThrow()
    }
  })

  it('rejects missing, duplicate, and extra record fields', () => {
    const { record, body, links } = sessionFormatReleaseFixture()
    for (const invalid of [
      '{}',
      `evidenceTag: ${record.evidenceTag}`,
      `latestReleasedVersion: ${record.latestReleasedVersion}`,
      `${body}\nlatestReleasedVersion: ${record.latestReleasedVersion}`,
      `${body}\nevidenceTag: ${record.evidenceTag}`,
      `${body}\nreleased: true`,
    ]) {
      expect(() => validateSessionFormatRelease(releaseDocument(invalid, links), record.latestReleasedVersion), invalid).toThrow()
    }
  })

  it('rejects invalid released versions and releases beyond the current writer', () => {
    const { record, links } = sessionFormatReleaseFixture()
    for (const value of ['-1', '1.5', String(Number.MAX_SAFE_INTEGER + 1), '.inf', '.nan', 'null', 'true', '"0"']) {
      const source = releaseDocument(`latestReleasedVersion: ${value}\nevidenceTag: ${record.evidenceTag}`, links)
      expect(() => validateSessionFormatRelease(source, Number.MAX_SAFE_INTEGER), value).toThrow('non-negative safe integer')
    }
    const writer = readCurrentSessionFormatVersion(root)
    const future = releaseDocument(`latestReleasedVersion: ${writer + 1}\nevidenceTag: ${record.evidenceTag}`, links)
    expect(() => validateSessionFormatRelease(future, writer)).toThrow('must not exceed the current writer')
  })

  it('rejects empty, malformed, and URL-injecting evidence tags', () => {
    const { record, links } = sessionFormatReleaseFixture()
    for (const tag of [
      null, true, 1, '', ' ', 'dsh-v', record.evidenceTag.replace('dsh-v', 'v'),
      `${record.evidenceTag}/other`, `${record.evidenceTag}?query`, `${record.evidenceTag}#fragment`,
      `${record.evidenceTag}%2Fother`, `${record.evidenceTag})`, `${record.evidenceTag}\n`,
    ]) {
      const source = releaseDocument(`latestReleasedVersion: ${record.latestReleasedVersion}\nevidenceTag: ${JSON.stringify(tag)}`, links)
      expect(() => validateSessionFormatRelease(source, record.latestReleasedVersion), String(tag)).toThrow('dsh-v version tag')
    }
  })

  it('rejects absent or mismatched release and tagged-source links', () => {
    const { record, body, links } = sessionFormatReleaseFixture()
    for (const invalid of [
      '',
      links.replace(`/releases/tag/${record.evidenceTag}`, `/releases/tag/${record.evidenceTag}-other`),
      links.replace(`/blob/${record.evidenceTag}/`, '/blob/main/'),
      links.replace('/packages/core/session/src/types.ts', '/packages/core/session/src/other.ts'),
      links.replaceAll('github.com', 'example.com'),
      links.replace(`${record.evidenceTag})`, `${record.evidenceTag}?query)`),
      links.replace('types.ts)', 'types.ts#fragment)'),
    ]) {
      expect(() => validateSessionFormatRelease(releaseDocument(body, invalid), record.latestReleasedVersion), invalid).toThrow('Missing matching evidence link')
    }
  })
})

describe('dsh-doc skill consolidation', () => {
  it('carries no prototype-era language', () => {
    const files = [
      '.agents/skills/dsh-doc/SKILL.md',
      '.agents/skills/dsh-doc/references/metadata-links-i18n.md',
      '.agents/skills/dsh-doc/references/structure-hierarchy.md',
      '.agents/skills/dsh-doc/references/style.md',
      '.agents/skills/dsh-doc/references/review.md',
      '.agents/skills/dsh-doc/references/website-sync.md',
    ]
    for (const file of files) {
      const source = readFileSync(resolve(root, file), 'utf8')
      expect(source, file).not.toMatch(/\bprototype\b/i)
    }
  })

  it('copies no stale website sidebar or section-owner values', () => {
    const source = readFileSync(resolve(root, '.agents/skills/dsh-doc/references/website-sync.md'), 'utf8')
    expect(source).not.toContain('en-docs')
    expect(source).not.toContain('sectionOrder')
  })

  it('keeps the reference example linked from the skill', () => {
    const skill = readFileSync(resolve(root, '.agents/skills/dsh-doc/SKILL.md'), 'utf8')
    expect(skill).toContain('session-persistence-jsonl/README.md')
    expect(skill).toContain('session-persistence-jsonl/README.zh.md')
  })

  it('defines controlled English as a precision-preserving review discipline', () => {
    const skill = readFileSync(resolve(root, '.agents/skills/dsh-doc/SKILL.md'), 'utf8')
    const style = readFileSync(resolve(root, '.agents/skills/dsh-doc/references/style.md'), 'utf8')
    expect(skill).toContain('references/style.md#controlled-technical-english')
    expect(style).toContain('not certified ASD-STE100 compliance')
    expect(style).toContain('review prompts, not mechanical gates')
    expect(style).toContain('Never remove or strengthen `must`, `may`, `never`')
  })

  it('maps every kind label to exactly one skill template that exists', () => {
    const templateFiles = globSync('.agents/skills/dsh-doc/templates/*.md', { cwd: root }).map(path => path.split(sep).join('/')).sort()
    const registered = Object.values(KIND_TEMPLATES).sort()
    expect(templateFiles).toEqual(registered)
    for (const [kind, template] of Object.entries(KIND_TEMPLATES)) {
      expect(existsSync(resolve(root, template)), `${kind}: template ${template}`).toBe(true)
    }
  })

  it('maps package README kinds to their documentation standards', () => {
    const files = packageReadmes()
    expect(files.length).toBeGreaterThan(0)

    for (const file of files) {
      const metadata = readFrontmatter(file)
      expect(packageReadmeMetadataErrors(file, metadata), file).toEqual([])
    }
  })

  it('keeps the audited library registry accurate: every entry has a plain module entry and no bundle declaration', () => {
    for (const [dir, reason] of Object.entries(PACKAGE_LIBRARIES)) {
      expect(reason.trim().length, `${dir}: library justification`).toBeGreaterThan(0)
      expect(declaresBundle(dir), `${dir}: a bundle declaration makes this package-bundle, not a library`).toBe(false)
      const entries = SUBPATH_LIBRARY_ENTRIES[dir] ?? ['src/index.ts']
      for (const entry of entries) {
        const path = resolve(root, dir, entry)
        expect(existsSync(path), `${dir}/${entry}: library entry`).toBe(true)
        const source = readFileSync(path, 'utf8')
        expect(source, `${dir}/${entry}: must be a plain module`).not.toMatch(/export (?:default|\{[^}]*default[^}]*\} from)/u)
        expect(source, `${dir}/${entry}: must be a plain module`).not.toMatch(/export (?:async )?(?:function|const) apply\b/u)
      }
    }
  })

  it('keeps every package README on the summary, contents, and Dev Note skeleton', () => {
    for (const file of packageReadmes().filter((file) => {
      const dir = packageDir(file)
      return dir !== 'rsh' && !PACKAGE_GROUP_DIRECTORIES.has(dir)
    })) {
      const source = readFileSync(resolve(root, file), 'utf8')
      expect(packageReadmeStructureErrors(file, source), file).toEqual([])
    }
  })

  it('rejects redundant fields and a kind that does not match the README position', () => {
    expect(packageReadmeMetadataErrors('rsh/example/README.md', {
      description: 'Example group.',
      kind: 'package-reference',
      name: 'example',
      audience: ['developer'],
      tags: ['example'],
      i18n: { counterpart: 'README.zh.md' },
    })).toEqual([
      'kind must be package-group',
      'name is redundant or has no governed consumer',
      'audience is redundant or has no governed consumer',
      'tags is redundant or has no governed consumer',
      'i18n is redundant or has no governed consumer',
    ])
    expect(packageReadmeMetadataErrors('packages\\example\\package\\README.md', {
      description: 'Example package.',
      kind: 'package-reference',
    })).toEqual([])
  })

  it('rejects README-local i18n metadata', () => {
    expect(packageReadmeMetadataErrors('packages\\example\\package\\README.md', {
      description: 'Example package.',
      kind: 'package-reference',
      i18n: {
        'counterpart': 'rsh/example/package/README.zh.md',
        'line-aligned': true,
      },
    })).toEqual([
      'i18n is redundant or has no governed consumer',
    ])
  })
})

describe('reference-example README pair', () => {
  const dir = 'rsh/Engine/session/session-persistence-jsonl'

  it('keeps exact English/Chinese physical line alignment', () => {
    const sourceLines = readFileSync(resolve(root, dir, 'README.md'), 'utf8').split('\n').length
    const zhLines = readFileSync(resolve(root, dir, 'README.zh.md'), 'utf8').split('\n').length
    expect(sourceLines).toBe(zhLines)
  })

  it('keeps the sidecar consistency record present', () => {
    const sidecar = readFileSync(resolve(root, dir, 'README.i18n.yaml'), 'utf8')
    expect(sidecar).toMatch(/^README\.md: [0-9a-f]{40}$/m)
    expect(sidecar).toMatch(/^README\.zh\.md: [0-9a-f]{40}$/m)
  })
})
