import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  CODEX_CRATE_LICENSE, CODEX_CRATE_NOTICE, CODEX_SEA_LICENSE, CODEX_SEA_NOTICE, assertStagedCodexLegalAssets,
  stageCodexLegalAssets,
} from './build-exe-for-python-sdk-codex-legal.ts'

const root = resolve(import.meta.dirname, '..', '..', '..')
const script = resolve(root, 'rsh/Scripts/build/build-exe-for-python-sdk.ts')

describe('Python runtime executable assets', () => {
  it('packages only the headless Codex license and notice', () => {
    const result = spawnSync(process.execPath, [
      '--import',
      'tsx/esm',
      script,
      '--skip-build',
      '--dry-run',
      '--targets=node24-macos-arm64',
    ], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, npm_execpath: 'C:\\tools\\pnpm.cjs' },
    })

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('node_modules/@redspark/rsh-web-frontend/dist/**/*')
    expect(result.stdout).toContain('node_modules/@redspark/rsh-skill-badge/assets/**/*')
    expect(result.stdout).toContain(CODEX_SEA_LICENSE)
    expect(result.stdout).toContain(CODEX_SEA_NOTICE)
    expect(result.stdout).toContain('verify ' + CODEX_SEA_LICENSE)
    expect(result.stdout).not.toContain('node_modules/**/LICENSE')
    expect(result.stdout).not.toContain('node_modules/**/NOTICE')
    expect(result.stdout).not.toContain('node_modules/**/*.py')
  })

  it('copies the crate legal files into staging and rejects a different payload', async () => {
    const staging = await mkdtemp(join(tmpdir(), 'rsh-codex-legal-'))
    try {
      const manifest = join(staging, 'node_modules/@redspark/rsh-native-headless/package.json')
      await mkdir(join(staging, 'node_modules/@redspark/rsh-native-headless'), { recursive: true })
      await writeFile(manifest, '{}')
      await stageCodexLegalAssets(staging, root)
      const license = await readFile(join(staging, CODEX_SEA_LICENSE))
      const notice = await readFile(join(staging, CODEX_SEA_NOTICE))
      expect(license.equals(await readFile(join(root, CODEX_CRATE_LICENSE)))).toBe(true)
      expect(notice.equals(await readFile(join(root, CODEX_CRATE_NOTICE)))).toBe(true)
      await writeFile(join(staging, CODEX_SEA_NOTICE), Buffer.from('different notice'))
      await expect(assertStagedCodexLegalAssets(staging, root)).rejects.toThrow(/does not match/)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  })
})
