/** Native Client builds preserve the map back to emitted TypeScript. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { staticLinked } from '../../Programs/Web/client/tsdown.client.ts'

interface SourceMapPlugin {
  name: string
  load?: (id: string) => Promise<unknown>
}

function sourceMapPlugin(): SourceMapPlugin {
  const config = staticLinked('@redspark/rsh-client-ui-renderer', ['lib/types/native.js'])({ env: { RSH_BUILD_FACE: 'client' } })[0]
  const plugin = (config?.plugins as SourceMapPlugin[] | undefined)?.find(entry => entry.name === 'dsh-tsc-sourcemap')
  if (plugin === undefined) throw new Error('Native Client sourcemap plugin missing')
  return plugin
}

describe('Native Client source maps', () => {
  it('chains emitted tsc maps when the production Client build consumes lib/types', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-client-sourcemap-'))
    try {
      const entry = join(root, 'lib', 'types', 'client', 'index.js')
      const source = join(root, 'src', 'client', 'index.ts')
      const map = { version: 3, names: [], mappings: 'AAAA', sources: ['../../../src/client/index.ts'] }
      mkdirSync(join(root, 'lib', 'types', 'client'), { recursive: true })
      mkdirSync(join(root, 'src', 'client'), { recursive: true })
      writeFileSync(entry, 'export const marker = true\n//# sourceMappingURL=index.js.map\n')
      writeFileSync(`${entry}.map`, JSON.stringify(map))
      writeFileSync(source, 'export const marker: true = true\n')

      await expect(sourceMapPlugin().load!(entry)).resolves.toEqual({
        code: 'export const marker = true',
        map: { ...map, sourcesContent: ['export const marker: true = true\n'] },
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
