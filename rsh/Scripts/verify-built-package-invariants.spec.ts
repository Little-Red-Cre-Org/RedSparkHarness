import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

const verifier = fileURLToPath(new URL('./verify-built-package-invariants.mjs', import.meta.url))
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(options: {
  companion?: boolean
  invariantSource?: string
  invariantExport?: string
  runtimeChunk?: string
} = {}): { root: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-built-package-invariants-'))
  roots.push(root)
  const packageDir = join(root, 'rsh/Engine/core/probe')
  mkdirSync(join(packageDir, 'lib'), { recursive: true })
  const companion = options.companion ?? true
  writeFileSync(join(packageDir, 'package.json'), `${JSON.stringify({
    name: '@redspark/rsh-probe',
    type: 'module',
    files: companion ? ['lib/invariant.js'] : [],
    exports: companion ? {
      './invariant': {
        default: options.invariantExport ?? './lib/invariant.js',
      },
    } : {},
  }, null, 2)}\n`)
  if (companion) {
    writeFileSync(
      join(packageDir, 'lib/invariant.js'),
      options.invariantSource ?? "export const registerInvariant = registry => registry.register('@redspark/rsh-probe', () => {})\n",
    )
  }
  if (options.runtimeChunk !== undefined) {
    writeFileSync(join(packageDir, 'lib/chunk.js'), options.runtimeChunk)
  }
  return { root }
}

function verify(root: string, timeout: number) {
  const result = spawnSync(process.execPath, [
    verifier,
    '--packages-root', root,
  ], {
    encoding: 'utf8',
    // Plain-Node startup and staged imports share the runner's platform budget.
    timeout,
  })
  expect(result.error).toBeUndefined()
  expect(result.signal, result.stderr).toBeNull()
  return result
}

describe('built package invariant verifier', () => {
  it('loads the staged compiled self-reference through plain Node and the Native registry', ({ task }) => {
    const { root } = fixture()
    const result = verify(root, task.timeout)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('1 compiled companion(s) passed plain-Node Native registration checks')
  })

  it('accepts packages that do not publish a companion', ({ task }) => {
    const { root } = fixture({ companion: false })
    const result = verify(root, task.timeout)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('0 compiled companion(s) passed plain-Node Native registration checks')
  })

  it('rejects a default export and a broken invariant export map', ({ task }) => {
    const withDefault = fixture({
      invariantSource: "export default {}\nexport const registerInvariant = registry => registry.register('@redspark/rsh-probe', () => {})\n",
    })
    const defaultResult = verify(withDefault.root, task.timeout)
    expect(defaultResult.status).toBe(1)
    expect(defaultResult.stderr).toContain('companion has a default export')

    const brokenExport = fixture({ invariantExport: './lib/missing.js' })
    const exportResult = verify(brokenExport.root, task.timeout)
    expect(exportResult.status).toBe(1)
    expect(exportResult.stderr).toContain('@redspark/rsh-probe')
  })

  it('rejects an invariant bundle that needs an unstaged runtime chunk', ({ task }) => {
    const { root } = fixture({
      invariantSource: "export * from './chunk.js'\n",
      runtimeChunk: "export const registerInvariant = registry => registry.register('@redspark/rsh-probe', () => {})\n",
    })
    const result = verify(root, task.timeout)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('chunk.js')
  })
})
