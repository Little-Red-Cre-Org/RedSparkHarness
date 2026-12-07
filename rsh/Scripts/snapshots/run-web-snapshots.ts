/** Run the Web snapshot lane in one bounded worker pool. */
import { spawn } from 'node:child_process'
import { pnpmInvocation } from '../shared/pnpm-invocation.ts'

const workerRaw = process.env.RSH_WEB_SNAPSHOT_WORKERS
const workers = Number.parseInt(workerRaw ?? '', 10)
if (!Number.isSafeInteger(workers) || workers < 2 || String(workers) !== workerRaw) {
  throw new Error(`RSH_WEB_SNAPSHOT_WORKERS must be an integer greater than 1, got ${JSON.stringify(workerRaw)}.`)
}
const invocation = pnpmInvocation(['exec', 'vitest', 'run', '--config', 'config/vitest/web.config.ts'])
process.exitCode = await run(invocation.command, [
  ...invocation.args,
  '--fileParallelism',
  `--maxWorkers=${String(workers)}`,
])

function run(command: string, args: string[]): Promise<number> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (exitCode, signalCode) => {
      if (signalCode !== null) {
        console.error(`web snapshots terminated by ${signalCode}`)
        resolveRun(1)
        return
      }
      resolveRun(exitCode ?? 1)
    })
  })
}
