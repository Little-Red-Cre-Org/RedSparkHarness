import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const builtEntry = join(packageRoot, 'lib', 'native.js')
const builtWorker = join(packageRoot, 'lib', 'worker.cjs')
const run = promisify(execFile)

/**
 * Keyless built-artifact guard: plain Node loads `lib/native.js` and its sibling
 * `lib/worker.cjs` without tsx. Skips until the build produces both bundles.
 */
describe.skipIf(!existsSync(builtEntry) || !existsSync(builtWorker))('built worker entry (lib/worker.cjs)', () => {
  it('the built engine spawns its built worker under plain node and completes a run', async () => {
    // Keep the driver in-package so bare imports resolve its node_modules.
    const driver = join(packageRoot, `.built-worker-driver-${process.pid}.mjs`)
    try {
      await writeFile(driver, `
import { NativeAgentRegistry, NativeAgentId } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import { NativeWorkflowWorkerProvider, resolveNativeWorkflowWorkerConfig } from '@redspark/rsh-workflow-worker-thread/native'

const agents = new NativeAgentRegistry({ emit() {} })
const agent = { id: NativeAgentId('built-smoke-parent'), scope: new NativeScope() }
agents.register(agent)
const signal = new AbortController().signal
let selectedStarts = 0
const provider = new NativeWorkflowWorkerProvider(resolveNativeWorkflowWorkerConfig({ subagentProvider: 'built-selected' }),
  agents, {
    providerName: 'built-selected',
    resolve(input) { return input },
    async start() {
      selectedStarts += 1
      return {
        id: 'built-child',
        result: Promise.resolve({ output: [], structured: { answer: 42 }, stopReason: 'completed' }),
        async dispose() {},
      }
    },
  }, { logger: console })
const run = provider.start({
  script: "const value = await agent('answer', { schema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] } }); return value.answer",
  meta: { name: 'built-smoke', description: 'Built worker smoke' },
  parent: { agent, signal },
  signal,
})
const result = await run.result
await provider.dispose()
await agents.dispose()
if (result.stopReason !== 'completed' || result.value !== 42 || selectedStarts !== 1) {
  console.error('unexpected result: ' + JSON.stringify(result))
  process.exit(1)
}
console.log('built-worker-smoke-ok')
`, 'utf8')
      const { stdout } = await run(process.execPath, [driver], { cwd: packageRoot, timeout: 60_000 })
      expect(stdout).toContain('built-worker-smoke-ok')
    } finally {
      await rm(driver, { force: true })
    }
  }, 120_000)
})
