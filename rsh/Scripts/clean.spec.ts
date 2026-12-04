import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { RepositoryCleaner } from './clean.ts'

const roots: string[] = []

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-clean-'))
  roots.push(root)
  return root
}

function write(path: string, content = ''): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function addProject(root: string, path: string, outDir = 'lib/types'): void {
  write(join(root, 'tsconfig.json'), JSON.stringify({ files: [], references: [{ path }] }))
  write(join(root, path, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { composite: true, outDir },
    include: ['src'],
  }))
  write(join(root, path, 'src/index.ts'), 'export {}\n')
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('RepositoryCleaner', () => {
  it.each([
    'rsh/Core/util', 'rsh/Engine/core', 'rsh/Modules/Official/fs',
    'rsh/Modules/Community/experimental', 'rsh/Core/storage',
    'rsh/Programs/Web/client', 'rsh/Programs/SDK/packages', 'rsh/Tests/test-support',
  ])('cleans residue and protects source in migrated group %s', async (group) => {
    const root = fixture()
    addProject(root, 'products/shell')
    write(join(root, group, 'ghost/lib/index.js'))
    write(join(root, group, 'live/package.json'), '{}')
    write(join(root, group, 'live/node_modules/owned.txt'))
    await new RepositoryCleaner(root).clean()
    expect(existsSync(join(root, group, 'ghost'))).toBe(false)
    expect(existsSync(join(root, group, 'live/node_modules/owned.txt'))).toBe(true)

    write(join(root, 'products/shell/lib/index.js'))
    write(join(root, group, 'ghost/src/index.ts'), 'export {}\n')
    await expect(new RepositoryCleaner(root).clean()).rejects.toThrow(`${group}/ghost/src`)
    expect(existsSync(join(root, 'products/shell/lib/index.js'))).toBe(true)
    expect(existsSync(join(root, group, 'ghost/src/index.ts'))).toBe(true)
  })

  it.each(['lib/types', 'lib/definition-runtime', 'lib/types/host'])('cleans project output %s and safe stale package residue', async (outDir) => {
    const root = fixture()
    addProject(root, 'products/shell', outDir)
    write(join(root, 'products/shell', outDir, 'index.js'))
    write(join(root, 'products/shell/lib/index.js'))
    write(join(root, '.typecheck/legacy.tsbuildinfo'))
    write(join(root, '.dsh-build/client-build-environment.json'))
    write(join(root, 'root.tsbuildinfo'))
    write(join(root, 'rsh/removed/ghost/node_modules/.bin/tool'))

    await new RepositoryCleaner(root).clean()

    expect(existsSync(join(root, 'products/shell/lib'))).toBe(false)
    expect(existsSync(join(root, 'products/shell/src/index.ts'))).toBe(true)
    expect(existsSync(join(root, '.typecheck'))).toBe(false)
    expect(existsSync(join(root, '.dsh-build'))).toBe(false)
    expect(existsSync(join(root, 'root.tsbuildinfo'))).toBe(false)
    expect(existsSync(join(root, 'rsh/removed/ghost'))).toBe(false)
  })

  it('does not delete any target when a manifest-less package contains an unknown file', async () => {
    const root = fixture()
    addProject(root, 'products/shell')
    write(join(root, 'products/shell/lib/types/index.js'))
    write(join(root, 'rsh/removed/ghost/notes.txt'))

    await expect(new RepositoryCleaner(root).clean()).rejects.toThrow('rsh/removed/ghost/notes.txt')
    expect(existsSync(join(root, 'products/shell/lib'))).toBe(true)
  })

  it('cleans generated files beside a retained Session generation without removing the fixture', async () => {
    const root = fixture()
    addProject(root, 'products/shell')
    const retired = join(root, 'rsh/Modules/Community/experimental/webworker-runtime')
    const generation = join(retired, 'tests/fixtures/vfs-example/home/sessions/recorded/session.v2.jsonl')
    write(generation, '{"version":2}\n')
    write(join(retired, 'lib/index.js'))
    write(join(retired, 'node_modules/.bin/tool'))

    await new RepositoryCleaner(root).clean()

    expect(existsSync(generation)).toBe(true)
    expect(existsSync(join(retired, 'lib'))).toBe(false)
    expect(existsSync(join(retired, 'node_modules'))).toBe(false)
  })

  it('removes the native Landlock entry output and solution build info', async () => {
    const root = fixture()
    const entry = 'rsh/Core/native/system/packages/entry'
    addProject(root, entry, 'lib')
    write(join(root, entry, 'lib/index.js'))
    write(join(root, 'rsh/Core/native/system/tsconfig.tsbuildinfo'))

    await new RepositoryCleaner(root).clean()

    expect(existsSync(join(root, entry, 'lib'))).toBe(false)
    expect(existsSync(join(root, entry, 'src/index.ts'))).toBe(true)
    expect(existsSync(join(root, 'rsh/Core/native/system/tsconfig.tsbuildinfo'))).toBe(false)
  })

  it('refuses project outputs reached through a symlink outside the repository', async () => {
    const root = fixture()
    const externalProject = fixture()
    write(join(root, 'tsconfig.json'), JSON.stringify({ files: [], references: [{ path: './linked' }] }))
    write(join(externalProject, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { composite: true, outDir: 'lib/types' },
      include: ['src'],
    }))
    write(join(externalProject, 'src/index.ts'), 'export {}\n')
    write(join(externalProject, 'lib/types/index.js'))
    symlinkSync(externalProject, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

    await expect(new RepositoryCleaner(root).clean()).rejects.toThrow('outside repository')

    expect(existsSync(join(externalProject, 'lib/types/index.js'))).toBe(true)
  })
})
