/** Live model calls through the Native filesystem tools and selected Workspace routes. */

import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@redspark/rsh-brand'
import { SessionId } from '@redspark/rsh-session/native'
import type { NativeRootRouteId } from '@redspark/rsh-native-session-execution'
import { plugin as fileObservation } from '@redspark/rsh-fs-observation-policy/native'
import { plugin as storage } from '@redspark/rsh-storage/native'
import { plugin as jsonStorage } from '@redspark/rsh-storage-json/native'
import { plugin as storageDomain } from '@redspark/rsh-storage-domain/native'
import { plugin as workspace } from '@redspark/rsh-workspace/native'
import { nativeDeepSeekHeadless } from '../../../llm/llm-deepseek/tests/native-headless-fixture.ts'
import { plugin as fileTools } from '../src/native.ts'

const SYSTEM = 'You are a coding assistant. Use the write tool to create files, the read tool to inspect '
  + 'them, and the edit tool for literal replacements. Read a file before editing it. Keep replies terse.'

async function withFixture(run: (fixture: Awaited<ReturnType<typeof nativeDeepSeekHeadless>>, cwd: string, home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'rsh-native-fs-e2e-'))
  const cwd = join(home, 'work')
  try {
    await mkdir(cwd)
    const fixture = await nativeDeepSeekHeadless({
      home, cwd, systemPrompt: SYSTEM,
      appConfig: { workspaceRoutes: { maxRoutes: 2, allowedRoots: [home] } },
      plugins: [
        { plugin: fileObservation, config: undefined },
        { plugin: fileTools, config: undefined },
        { plugin: storage, config: undefined },
        { plugin: jsonStorage, config: { root: join(home, 'domains') } },
        { plugin: storageDomain, config: { backend: 'json' } },
        { plugin: workspace, config: undefined },
      ],
    })
    try { await run(fixture, cwd, home) } finally { await fixture.close() }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('fs tools with-key smoke', () => {
  it('creates, reads, and edits a file through the registered tools', async () => {
    await withFixture(async (fixture, cwd) => {
      const turn = await fixture.turn(
        'Create a file named note.txt containing exactly the line: status: draft. '
        + 'Then read it back, then edit it to replace the literal word draft with final. Tell me when done.',
        { id: SessionId('fs-e2e'), resume: false },
      )
      expect(turn.exitCode).toBe(0)
      const content = await readFile(join(cwd, 'note.txt'), 'utf8')
      expect(content).toContain('status: final')
      expect(content).not.toContain('draft')
      const calls = turn.events.filter(event => event.type === 'tool/call').map(event => event.data.name)
      expect(calls).toEqual(expect.arrayContaining(['write', 'read', 'edit']))
    })
  }, 180_000)

  it('resolves a relative path against the selected Workspace route', async () => {
    await withFixture(async (fixture, cwd, home) => {
      const selectedDir = join(home, 'selected')
      await mkdir(selectedDir)
      const roots = fixture.app.rootExecution
      if (roots.createWorkspaceRoute === undefined) throw new Error('missing Native Workspace route admission')
      const route = await roots.createWorkspaceRoute({
        baseRoute: brandString<NativeRootRouteId>('root'), path: selectedDir,
      }, new AbortController().signal)

      const result = await fixture.turn(
        'Use the write tool to create a file named where.txt containing exactly the line: here. Tell me when done.',
        { id: SessionId('fs-e2e-cwd'), route: route.id, resume: false },
      )
      expect(result.exitCode).toBe(0)
      expect(await readFile(join(selectedDir, 'where.txt'), 'utf8')).toContain('here')
      await expect(readFile(join(cwd, 'where.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    })
  }, 180_000)
})
