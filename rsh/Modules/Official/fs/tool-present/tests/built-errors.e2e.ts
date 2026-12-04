/** Built tool and runtime bundles preserve structured filesystem and argument errors. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../../../../../../', import.meta.url))
const bundle = fileURLToPath(new URL('../lib/native.js', import.meta.url))
const execFileAsync = promisify(execFile)
const probe = String.raw`
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeHost, NativeScope, resolveInstallation } from './rsh/Core/runtime-diagnostics/native-runtime/lib/index.js'
import { plugin as agentsPlugin } from './rsh/Engine/core/native-agent/lib/index.js'
import { plugin as toolsPlugin } from './rsh/Engine/core/native-tools/lib/index.js'
import { localFilesystemPlugin } from './rsh/Modules/Official/fs/fs-local/lib/native.js'
import { Session, SESSION_FORMAT_VERSION } from './rsh/Engine/core/session/lib/native.js'
import { plugin as presentPlugin } from './rsh/Modules/Official/fs/tool-present/lib/native.js'

const root = await mkdtemp(join(tmpdir(), 'present-built-'))
const scope = new NativeScope()
let agents
let tools
const probe = {
  apiVersion: 1, name: 'present-error-probe', targets: ['host'], requires: ['agents', 'tools'], provides: [],
  resolve: () => context => {
    agents = context.require('agents')
    tools = context.require('tools')
  },
}
const host = new NativeHost(resolveInstallation([
  { plugin: agentsPlugin, scope, config: undefined },
  { plugin: toolsPlugin, scope, config: undefined },
  { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
  { plugin: presentPlugin, scope, config: { maxFiles: 2 } },
  { plugin: probe, scope, config: undefined },
], 'host'))
try {
  await host.start()
  const id = 'built-present'
  const session = Session.create(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: root, isSeeded: false })
  const agent = { id, scope }
  agents.register(agent)
  session.append('turn/start', { turn: 1 })
  let n = 0
  for (const [files, code] of [[[{ path: 'missing' }], 'FS_NOT_FOUND'], [[{ path: 42 }], 'INVALID_ARGS']]) {
    await assert.rejects(tools.execute({
      signal: new AbortController().signal, name: 'present', callId: 'call-' + (++n),
      arguments: { files }, turn: 1, agent, session, appendEvent: async () => assert.fail('unexpected append'),
    }), { code })
    console.log('built tool result preserved ' + code)
  }
} finally {
  try { await host.stop() }
  finally { await rm(root, { recursive: true, force: true }) }
}
`

it.skipIf(!existsSync(bundle))('preserves present error codes through built Native tool execution', { retry: 0 }, async ({ signal }) => {
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', probe], { cwd: repoRoot, signal })
  expect(stdout.trim().split('\n')).toEqual([
    'built tool result preserved FS_NOT_FOUND',
    'built tool result preserved INVALID_ARGS',
  ])
})
