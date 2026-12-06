/** OS-enforced reads, write denial and process cleanup in the production Git sandbox. */
import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, mkdir, open, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openGitSandbox } from '../src/git-sandbox.ts'
import { gitSandboxAvailable } from './git-sandbox-fixture.ts'

const sandboxAvailable = await gitSandboxAvailable()

it.skipIf(!sandboxAvailable)('reads the pinned workspace after a rename and denies outside reads and writes', async ({ onTestFinished }) => {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'dsh-scm-confinement-'))
  onTestFinished(() => rm(temp, { recursive: true, force: true }))
  const cwd = join(temp, 'work')
  const outside = join(temp, 'outside')
  const moved = join(temp, 'moved')
  await mkdir(cwd)
  await mkdir(outside)
  await writeFile(join(cwd, 'proof'), '[fixture]\nanswer=pinned\n')
  await writeFile(join(outside, 'proof'), '[fixture]\nanswer=outside\n')
  await symlink(join(outside, 'proof'), join(cwd, 'symlink'))
  const signal = AbortSignal.timeout(5_000)
  const runner = await openGitSandbox(cwd, signal)
  if (typeof runner === 'string') throw new Error('Expected Git sandbox')
  onTestFinished(() => runner.close())

  await rename(cwd, moved)
  await symlink(outside, cwd)
  const run = (args: readonly string[]) => runner.run(args, 1_024, signal)
  const pinned = await run(['config', '--file', 'proof', '--get', 'fixture.answer'])
  expect(pinned.code).toBe(0)
  expect(pinned.output.toString()).toBe('pinned\n')
  for (const path of [join(outside, 'proof'), 'symlink']) {
    const refused = await run(['config', '--file', path, '--get', 'fixture.answer'])
    expect(refused.code).not.toBe(0)
    expect(refused.output.length).toBe(0)
  }
  expect((await run(['config', '--file', 'proof', 'fixture.answer', 'edit'])).code).not.toBe(0)
  expect(await readFile(join(moved, 'proof'), 'utf8')).toBe('[fixture]\nanswer=pinned\n')
})

it.skipIf(!sandboxAvailable)('reaps Git after cancellation while it is blocked reading a workspace FIFO', async ({ onTestFinished }) => {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'dsh-scm-sandbox-cancel-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const fifo = join(cwd, 'wait')
  execFileSync('/usr/bin/mkfifo', [fifo], { timeout: 5_000 })
  const signal = new AbortController()
  const runner = await openGitSandbox(cwd, signal.signal)
  if (typeof runner === 'string') throw new Error('Expected Git sandbox')
  onTestFinished(() => runner.close())

  const work = runner.run(['hash-object', '--', 'wait'], 1_024, signal.signal)
  const settlement = Promise.allSettled([work])
  try {
    const writer = await vi.waitFor(() => open(fifo, constants.O_WRONLY | constants.O_NONBLOCK), { timeout: 4_000 })
    try {
      signal.abort(new Error('cancel fixture'))
      await expect(work).rejects.toThrow('cancel fixture')
    } finally {
      await writer.close()
    }
    await expect(open(fifo, constants.O_WRONLY | constants.O_NONBLOCK)).rejects.toMatchObject({ code: 'ENXIO' })
  } finally {
    signal.abort()
    await settlement
  }
})

it('reports an unsupported workspace without a Linux seccomp filter or CI runner', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    await expect(openGitSandbox('/tmp', AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
  } finally {
    if (platform !== undefined) Object.defineProperty(process, 'platform', platform)
  }
  const previous = process.env.RSH_CI_GIT_BWRAP
  process.env.RSH_CI_GIT_BWRAP = '1'
  try {
    await expect(openGitSandbox('/tmp', AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
  } finally {
    if (previous === undefined) delete process.env.RSH_CI_GIT_BWRAP
    else process.env.RSH_CI_GIT_BWRAP = previous
  }
})
