import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { packedWorkspaceClosure, readWorkspacePackages } from './packed-workspace-closure.ts'

/**
 * Keyless publish-path rehearsal. It packs the provider, its current workspace dependency closure,
 * and the current repository's Landlock entry/platform packages, then installs those exact
 * tarballs in an external plain-Node consumer. The host launcher comes from the exact local tarballs,
 * so no registry copy, tsx, path mapping, or workspace resolution can hide missing files, dependency
 * errors, or lost executable modes. npm may still query registry metadata for an incompatible optional platform
 * package that cannot supply the host launcher.
 *
 * The installed launcher must match the host architecture, remain executable, and either confine a
 * real process with bwrap disabled or fail closed on a non-enforcing kernel. Skips off Linux or
 * before the harness and native packages are built.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../../../../..', import.meta.url))
const nativeDir = join(repoRoot, 'rsh/Core/native/system')
const sourceLauncher = join(nativeDir, 'packages', `linux-${process.arch}`, 'bin', 'landlock-run')
const platformPackageName = `@redspark/node-addon-system-linux-${process.arch}`

const NATIVE_PACKAGE_PREFIX = '@redspark/node-addon-system'

/** ELF `e_machine` (offset 18, LE) for this host: x86-64 = 62, AArch64 = 183. */
const E_MACHINE = { x64: 62, arm64: 183 }[process.arch as 'x64' | 'arm64']

const packable = process.platform === 'linux'
  && E_MACHINE !== undefined
  && existsSync(join(packageDir, 'lib', 'index.js'))
  && existsSync(join(nativeDir, 'packages/entry/lib/index.js'))
  && existsSync(sourceLauncher)

let consumerDir = ''
let workDir = ''
/** The consumer script's JSON verdict (see its source below). */
let verdict: {
  launcher: string
  launcherExists: boolean
  enforcing: boolean
  wrapArgv0?: string
  enforcement?: string
  /** One confined write. Every denial fact below comes from this same spawn. */
  write?: {
    argv0: string
    target: string
    spawnError: string | null
    signal: NodeJS.Signals | null
    exitCode: number | null
    stdout: string
  }
  confineOutcome?: string
} = { launcher: '', launcherExists: false, enforcing: false }

describe.skipIf(!packable)('sandbox-local: packed-tarball distribution (publish-path rehearsal)', () => {
  beforeAll(async () => {
    const packDest = mkdtempSync(join(tmpdir(), 'dsh-pack-'))
    consumerDir = mkdtempSync(join(tmpdir(), 'dsh-packed-consumer-'))
    workDir = mkdtempSync(join(tmpdir(), 'dsh-packed-work-'))

    const nativePackDest = join(packDest, 'native')
    const nativePack = spawnSync('node', ['./scripts/pack-release.mjs', nativePackDest, '--current-platform-only'], {
      cwd: nativeDir,
      encoding: 'utf8',
      timeout: 120_000,
    })
    expect(nativePack.status, `native pack failed:\n${nativePack.stdout}\n${nativePack.stderr}`).toBe(0)

    const nativeTarballs = readFileSync(join(nativePackDest, 'publish-order.txt'), 'utf8')
      .trim()
      .split('\n')
      .map(tarball => join(nativePackDest, tarball))

    // Derive the current runtime closure so a newly introduced workspace
    // dependency cannot fall through to an unpublished registry version.
    // The walk skips optional peers; the Native packed consumer depends on that.
    const workspacePackages = readWorkspacePackages(repoRoot)
    const closure = packedWorkspaceClosure('@redspark/rsh-sandbox-local', workspacePackages)
    const closureNames = new Set(closure.map(member => member.name))
    for (const name of [
      '@redspark/rsh-sandbox-local',
      '@redspark/rsh-native-runtime',
      '@redspark/rsh-sandbox',
      '@redspark/rsh-session',
      '@redspark/rsh-util-values',
      '@redspark/rsh-sandbox-windows-acl',
      '@redspark/node-addon-system',
    ]) {
      expect(closureNames.has(name), `packed closure is missing ${name}`).toBe(true)
    }
    expect(closureNames.has('@redspark/cordis'), 'the deleted Cordis package is not a runtime dependency').toBe(false)
    // Native packages are packed by pack-release below. The workspace tarballs are the remaining closure.
    const workspaceClosure = closure.filter(member => !member.name.startsWith(NATIVE_PACKAGE_PREFIX))
    expect(workspaceClosure.every(member => closureNames.has(member.name))).toBe(true)

    // Pack each harness closure member with the exact bytes publish would upload.
    const tarballs: string[] = []
    for (const pkg of workspaceClosure) {
      const pack = spawnSync('pnpm', ['pack', '--pack-destination', packDest], {
        cwd: pkg.directory,
        encoding: 'utf8',
        timeout: 120_000,
      })
      expect(pack.status, `pnpm pack failed for ${pkg.name}:\n${pack.stdout}\n${pack.stderr}`).toBe(0)
      const lines = pack.stdout.trim().split('\n')
      tarballs.push(lines[lines.length - 1] as string)
    }
    tarballs.push(...nativeTarballs)

    // Peer ranges resolve to the tarballs. Do not omit optional
    // dependencies because the launcher selects its OS/CPU package through one.
    writeFileSync(join(consumerDir, 'package.json'), JSON.stringify({ name: 'dsh-packed-consumer', private: true, type: 'module' }))
    const install = spawnSync('npm', ['install', '--no-audit', '--no-fund', ...tarballs], {
      cwd: consumerDir,
      encoding: 'utf8',
      timeout: 300_000,
    })
    expect(install.status, `npm install failed:\n${install.stdout}\n${install.stderr}`).toBe(0)

    // The consumer script runs under PLAIN node against the installed
    // packages and reports a JSON verdict; every assertion happens back in
    // the test. bwrap is forced off so the wrap must select the INSTALLED
    // launcher; a non-enforcing kernel must surface the fail-closed error.
    writeFileSync(join(consumerDir, 'consumer.mjs'), `
      import { spawnSync } from 'node:child_process'
      import { existsSync } from 'node:fs'
      import { NativeHost, NativeScope, resolveInstallation } from '@redspark/rsh-native-runtime'
      import { launcherPath } from '@redspark/node-addon-system/landlock-run'
      import { plugin } from '@redspark/rsh-sandbox-local/native'
      const scope = new NativeScope()
      let sandbox
      const capture = { apiVersion: 1, name: 'packed-sandbox-capture', targets: ['host'], requires: ['sandbox'], provides: [],
        resolve: () => context => { sandbox = context.require('sandbox') } }
      const host = new NativeHost(resolveInstallation([{ plugin, scope, config: {} }, { plugin: capture, scope }], 'host'))
      await host.start()
      sandbox.internals = { probeBwrap: () => false }
      const launcher = launcherPath()
      const probe = spawnSync(launcher, ['--probe'], { encoding: 'utf8', timeout: 5000 })
      const out = { launcher, launcherExists: existsSync(launcher), enforcing: probe.status === 0 }
      const workdir = process.argv[2]
      if (out.enforcing) {
        const target = \`\${workdir}/denied.txt\`
        const confined = sandbox.confine([process.execPath, '-e', 'const fs=require("node:fs"); const target=process.argv[1]; try { fs.writeFileSync(target, "hi"); fs.writeSync(1, "WROTE"); process.exit(0) } catch (error) { fs.writeSync(1, String(error && error.code || "")); process.exit(1) }', target], { mode: 'read-only', workspaceRoot: workdir })
        out.enforcement = confined.enforcement
        const run = spawnSync(confined.argv[0], confined.argv.slice(1), { encoding: 'utf8', timeout: 30000 })
        out.write = {
          argv0: confined.argv[0],
          target,
          spawnError: run.error == null ? null : String(run.error.code || run.error.message),
          signal: run.signal,
          exitCode: run.status,
          stdout: run.stdout,
        }
      } else {
        try {
          sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: workdir })
          out.confineOutcome = 'wrapped'
        } catch (error) {
          out.confineOutcome = error?.code === 'SANDBOX_UNAVAILABLE' ? 'fail-closed' : String(error)
        }
      }
      await host.stop()
      console.log(JSON.stringify(out))
    `)
    const consumer = spawnSync('node', ['consumer.mjs', workDir], { cwd: consumerDir, encoding: 'utf8', timeout: 60_000 })
    expect(consumer.status, `consumer script failed:\n${consumer.stdout}\n${consumer.stderr}`).toBe(0)
    verdict = JSON.parse(consumer.stdout.trim().split('\n').pop() as string) as typeof verdict
  }, 480_000)

  afterAll(async () => {
    await Promise.all([consumerDir, workDir].filter(Boolean).map(dir => rm(dir, { recursive: true, force: true })))
  })

  it('installs this checkout\'s launcher for the host: present, executable, byte-identical, and right ELF arch', () => {
    const installed = join(consumerDir, 'node_modules', ...platformPackageName.split('/'), 'bin', 'landlock-run')
    expect(existsSync(installed), 'platform package missing from the installed tree').toBe(true)
    // A tarball or extraction step that strips the mode bit would leave the
    // probe failing exactly like a non-enforcing kernel — assert it apart.
    expect(() => { accessSync(installed, constants.X_OK) }, 'installed launcher is not executable').not.toThrow()
    expect(readFileSync(installed), 'installed launcher bytes').toEqual(readFileSync(sourceLauncher))
    expect(readFileSync(installed).readUInt16LE(18), 'ELF e_machine').toBe(E_MACHINE)
  })

  it('the installed provider resolves the launcher INSIDE the consumer node_modules platform package', () => {
    expect(verdict.launcher)
      .toBe(join(consumerDir, 'node_modules', ...platformPackageName.split('/'), 'bin', 'landlock-run'))
  })

  it('confines through the installed launcher (enforcing kernel) or fails closed (non-enforcing) — never unconfined', async () => {
    // Fail-closed is only the acceptable outcome when the installed binary
    // IS present and executable and the kernel merely does not enforce —
    // the first test pins that apart, so nothing hides behind this branch.
    expect(verdict.launcherExists, 'installed launcher missing').toBe(true)
    if (verdict.enforcing) {
      const write = verdict.write
      if (write === undefined) throw new Error('enforcing kernel produced no confined write')
      const installed = join(consumerDir, 'node_modules', ...platformPackageName.split('/'), 'bin', 'landlock-run')
      expect(write.argv0, 'the denied write must be launched by the installed launcher').toBe(installed)
      expect(write.argv0).toBe(verdict.launcher)
      expect(write.spawnError, 'a spawn error is not a kernel denial').toBeNull()
      expect(write.signal, 'a signal is not a legal non-zero exit').toBeNull()
      expect(write.exitCode, 'timeout and null status are not a denial').toBe(1)
      expect(write.stdout, 'the denial reason is the child stdout, not an stderr substring').toBe('EACCES')
      expect(write.target).toBe(join(workDir, 'denied.txt'))
      expect(existsSync(write.target)).toBe(false)
      expect(['full', 'partial']).toContain(verdict.enforcement)
    } else {
      expect(verdict.confineOutcome).toBe('fail-closed')
    }
  })
})
