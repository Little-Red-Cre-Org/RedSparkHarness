/** Runnable keyless snapshot for the assembled translation request and consumed response. */

import { execFile } from 'node:child_process'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const root = resolve(import.meta.dirname, '..', '..', '..')
const expected = join(root, 'rsh/Scripts/snapshots/translation-prompt-v4/request-response.expected.json')
const refreshing = process.env.RSH_SNAPSHOT === 'record' || process.env.RSH_SNAPSHOT === 'refresh'

describe('translation prompt runnable snapshot', () => {
  it('assembles the reviewed examples and consumes a recorded new-pair response', async () => {
    const { stdout, stderr } = await execFileAsync(process.execPath, [
      join(root, 'rsh/Scripts/verify/verify-translation-prompt.ts'),
      '--snapshot',
    ], { cwd: root, maxBuffer: 4 * 1024 * 1024 })
    expect(stderr).toBe('')
    expect(() => {
      JSON.parse(stdout)
    }).not.toThrow()
    if (refreshing) {
      await mkdir(dirname(expected), { recursive: true })
      await writeFile(expected, stdout)
    } else {
      await access(expected)
    }
    await expect(stdout).toMatchFileSnapshot(expected)
  })
})
