/** Shared functional prerequisite for tests that need the production Git sandbox. */
import { realpath } from 'node:fs/promises'
import { openGitSandbox } from '../src/git-sandbox.ts'

let availability: Promise<boolean> | undefined

async function probeGitSandbox(): Promise<boolean> {
  const signal = AbortSignal.timeout(5_000)
  const sandbox = await openGitSandbox(await realpath(process.cwd()), signal)
  if (typeof sandbox === 'string') return false
  try {
    return (await sandbox.run(['--version'], 1_024, signal)).code === 0
  } finally {
    await sandbox.close()
  }
}

/** @returns whether the production Git sandbox works. The CI runner is required when selected. */
export function gitSandboxAvailable(): Promise<boolean> {
  return availability ??= probeGitSandbox().then((available) => {
    if (!available && process.env.RSH_CI_GIT_BWRAP === '1') {
      throw new Error('CI requires the provisioned Git sandbox to start Git')
    }
    return available
  })
}
