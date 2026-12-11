/** Run one explicitly native profile through the public dsh launcher. */
import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NativeApplication, NativeCliExit, NativeCliRun, NativePlugin } from '@redspark/rsh-native-runtime'
import { installProxyFromEnvironment } from '@redspark/rsh-http-proxy'
import { loadLayeredEnv } from '@redspark/rsh-launch-environment/layers'
import { resolveRshHome } from '@redspark/rsh-home-paths'
import { loadNativeProfile, readNativeProfile, refuseLegacyPatch, replaceNativeProfile, type NativeProfileAuxiliaryProvider } from './native-profile-loader.ts'
import { nativeProfileReloadMode, type NativeProfileConfig } from './native-profile-config.ts'
import { migrateNativeLegacyConfig } from './native-legacy-config.ts'
import { createProcessShutdown } from './process-shutdown.ts'
import { FORCED_FLUSH_MS, writeTerminalStderr } from './terminal-stderr.ts'

const SDK_CHILD_APPROVAL_RELAY_ENV = 'RSH_NATIVE_SDK_CHILD_APPROVAL_RELAY'

function watchProfileFiles(files: readonly string[], changed: () => void, failed: (error: Error) => void): () => void {
  const directories = new Map<string, Set<string>>()
  for (const file of files) {
    const path = resolve(file)
    const directory = dirname(path)
    const names = directories.get(directory) ?? new Set<string>()
    names.add(basename(path))
    directories.set(directory, names)
  }
  const watchers: FSWatcher[] = []
  try {
    for (const [directory, names] of directories) {
      const watcher = watch(directory, (_event, filename) => {
        if (filename === null || names.has(filename)) changed()
      })
      watcher.on('error', failed)
      watchers.push(watcher)
    }
  } catch (error) {
    for (const watcher of watchers) watcher.close()
    throw error
  }
  return () => { for (const watcher of watchers) watcher.close() }
}

// NativeHost has no typed admission result: these are its current pre-callback interruption forms.
function isNativeRunAdmissionInterruption(error: unknown): boolean {
  return error instanceof Error && (
    error.name === 'AbortError' || error.message === 'native-runtime: host is changing installations'
  )
}

/** The process proxy installation shared by overlapping native launches; the last owner releases it. */
let sharedProxy: { owners: number; installed: Promise<() => Promise<void>> } | undefined

async function acquireProxy(environment: Parameters<typeof installProxyFromEnvironment>[0]): Promise<() => Promise<void>> {
  const shared = sharedProxy ??= { owners: 0, installed: installProxyFromEnvironment(environment,
    (message) => { process.stderr.write(`dsh: ${message}\n`) }) }
  shared.owners++
  let dispose: () => Promise<void>
  try {
    dispose = await shared.installed
  } catch (error) {
    if (sharedProxy === shared) sharedProxy = undefined
    throw error
  }
  return async () => {
    if (--shared.owners > 0) return
    if (sharedProxy === shared) sharedProxy = undefined
    await dispose()
  }
}

/** Check legacy launch configuration, migrate supported settings, then launch a native application.
 * Overlapping launches share the process proxy installation until the last Host has stopped.
 * @param options - selected profile, ordered JSON patches, app arguments, and optional Harness home.
 * @returns completion after application exit and complete Host teardown.
 * @throws when legacy configuration is unsupported or native profile startup fails.
 */
export async function runNativeProfile(options: {
  profile: string
  patchFiles: readonly string[]
  args: readonly string[]
  home?: string
}): Promise<void> {
  const startedAt = performance.now()
  const home = options.home ?? resolveRshHome()
  const environment = loadLayeredEnv('dsh')
  const profileDirectory = join(home, 'profiles', options.profile)
  refuseLegacyPatch(join(profileDirectory, 'cordis.yml'))
  const profile = readNativeProfile({ profile: options.profile, patchFiles: options.patchFiles, home })
  await migrateNativeLegacyConfig({ profileName: options.profile,
    installAnchor: fileURLToPath(import.meta.url), home, profile, patchFiles: options.patchFiles, environment })
  const live = nativeProfileReloadMode(options.profile, home) === 'live'
  let application: NativeApplication | undefined
  const onApplication = (selected: NativeApplication): void => { application = selected }
  let carrier: { readonly plugin: NativePlugin; readonly scope: string } | undefined
  if (options.profile === 'native-sdk' && process.env[SDK_CHILD_APPROVAL_RELAY_ENV] === '1') {
    const { plugin } = await import('@redspark/rsh-native-approval/native')
    carrier = { plugin, scope: 'root' }
  }
  const localTerminal = process.stdin.isTTY && process.stdout.isTTY
    && !process.env.SSH_CONNECTION && !process.env.SSH_CLIENT && !process.env.SSH_TTY
    && (process.platform !== 'linux' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
  const builtins = async (effective: NativeProfileConfig): Promise<readonly NativeProfileAuxiliaryProvider[]> => {
    if (!localTerminal || (options.profile !== 'rsh' && options.profile !== 'native-tui')) return []
    const app = effective.installations.find(row => row.id === 'app' && row.disabled !== true
      && row.plugin === '@redspark/rsh-native-tui')
    if (app === undefined) return []
    const { plugin } = await import('@redspark/rsh-computer-use')
    return [{ key: plugin.name, plugin, scope: app.scope }]
  }
  const disposeProxy = await acquireProxy(environment)
  let proxyDisposal: Promise<void> | undefined
  const releaseProxy = (): Promise<void> => proxyDisposal ??= disposeProxy()
  let loaded = await loadNativeProfile({
    profile: options.profile,
    patchFiles: options.patchFiles,
    target: 'host',
    installAnchor: fileURLToPath(import.meta.url),
    onApplication,
    home,
    environment,
    ...(carrier === undefined ? {} : { carrier }),
    builtins,
  }).catch(async (error: unknown) => {
    await releaseProxy()
    throw error
  })
  const { host } = loaded
  let stopping = false
  let reloadPending = false
  let reloadBusy = false
  let reloadWork = Promise.resolve()
  let fatalReload: unknown
  let closeWatchers = (): void => {}
  const isStopping = (): boolean => stopping
  const hostIsAborted = (): boolean => host.signal.aborted
  const reloadIsPending = (): boolean => reloadPending || reloadBusy
  const terminalExitCode = (): number => fatalReload === undefined ? 0 : 1
  let activeRun: { readonly application: NativeApplication; readonly cliRun?: NativeCliRun } | undefined
  const requiresQuiescentShutdown = (): boolean => (activeRun?.application ?? application)?.requiresQuiescentShutdown === true
  let cleanup: NativeCliExit['cleanup'] = 'unconfirmed'
  let interruptedBy: NativeCliExit['signal']
  let exception = false
  let shutdownStartedAt: number | undefined
  let terminalWrite: Promise<void> | undefined
  let naturalExitCode: number | undefined
  let terminalDeadline: ReturnType<typeof setTimeout> | undefined
  const boundPendingNaturalWrite = (): void => {
    const code = naturalExitCode
    if (code !== undefined && terminalDeadline === undefined) {
      terminalDeadline = setTimeout(() => { process.exit(code) }, FORCED_FLUSH_MS)
    }
  }
  const reportExit = async (cliRun: NativeCliRun, exitCode: number, forced: boolean): Promise<void> => {
    const now = performance.now()
    try {
      const line = cliRun.reportExit({
        exitCode, cleanup, elapsedMs: Math.round(now - startedAt),
        ...shutdownStartedAt === undefined ? {} : { shutdownMs: Math.round(now - shutdownStartedAt) },
        ...interruptedBy === undefined ? {} : { signal: interruptedBy },
        ...exception ? { exception: true } : {},
      })
      await writeTerminalStderr(process.stderr, line, forced)
    } catch (_unavailableExitReport) {
      // Reporting must not replace the selected exit status when stderr or the reporter fails.
    }
  }
  const shutdown = createProcessShutdown(async () => {
    shutdownStartedAt = performance.now()
    stopping = true
    try {
      closeWatchers()
      const stopped = host.stop()
      await reloadWork
      await stopped
      await releaseProxy()
      cleanup = 'completed'
    } catch (error: unknown) {
      cleanup = 'failed'
      throw error
    }
  }, (code) => {
    if (terminalWrite !== undefined) return
    const exitCode = code === 0 && requiresQuiescentShutdown() ? 1 : code
    const cliRun = activeRun?.cliRun
    if (cliRun === undefined) process.exit(exitCode)
    terminalWrite = reportExit(cliRun, exitCode, true).then(() => { process.exit(exitCode) })
  }, (code) => {
    process.exitCode = code
    if (activeRun?.cliRun !== undefined && terminalWrite === undefined) {
      naturalExitCode = code
      terminalWrite = reportExit(activeRun.cliRun, code, false).finally(() => {
        naturalExitCode = undefined
        if (terminalDeadline !== undefined) clearTimeout(terminalDeadline)
      })
    }
  })
  const rejectCandidate = (error: unknown): void => {
    process.stderr.write(`dsh: native profile reload rejected: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  const reload = async (): Promise<void> => {
    if (isStopping() || hostIsAborted()) return
    let candidate
    try {
      candidate = await loadNativeProfile({
        profile: options.profile, patchFiles: options.patchFiles, target: 'host',
        installAnchor: fileURLToPath(import.meta.url), home, previous: loaded, onApplication,
        environment, builtins,
        ...(carrier === undefined ? {} : { carrier }),
      })
    } catch (error) {
      if (!isStopping()) rejectCandidate(error)
      return
    }
    if (isStopping() || hostIsAborted()) return
    try {
      loaded = await replaceNativeProfile(host, candidate)
    } catch (error) {
      fatalReload = error
      process.stderr.write(`dsh: native profile reload stopped the Host: ${error instanceof Error ? error.message : String(error)}\n`)
      void shutdown.shutdown(1)
    }
  }
  const scheduleReload = (): void => {
    if (stopping || reloadPending) return
    reloadPending = true
    reloadWork = reloadWork.then(async () => {
      await Promise.resolve()
      reloadPending = false
      reloadBusy = true
      try { await reload() } finally { reloadBusy = false }
    })
  }
  const watcherFailed = (error: Error): void => {
    if (stopping) return
    fatalReload = error
    process.stderr.write(`dsh: native profile configuration watch failed: ${error.message}\n`)
    void shutdown.shutdown(1)
  }
  const onTerm = (): void => {
    if (terminalWrite !== undefined) { boundPendingNaturalWrite(); return }
    if (activeRun?.cliRun === undefined) process.removeListener('SIGTERM', onTerm)
    interruptedBy = 'SIGTERM'
    shutdown.interrupt(requiresQuiescentShutdown() ? 143 : 0)
  }
  const onInterrupt = (): void => {
    if (terminalWrite !== undefined) { boundPendingNaturalWrite(); return }
    if (activeRun?.cliRun === undefined) process.removeListener('SIGINT', onInterrupt)
    interruptedBy = 'SIGINT'
    shutdown.interrupt(130)
  }
  process.on('SIGTERM', onTerm)
  process.on('SIGINT', onInterrupt)
  try {
    await host.start()
    if (application === undefined) throw new Error('native application was not published')
    if (live) {
      const profileDir = join(home, 'profiles', options.profile)
      closeWatchers = watchProfileFiles([
        join(profileDir, 'rsh.profile.json'), ...options.patchFiles.map(file => resolve(file)),
      ], scheduleReload, watcherFailed)
      scheduleReload()
      await reloadWork
    }
    while (!hostIsAborted()) {
      const selected = [...loaded.requests.values()].find(request => request.plugin.provides.includes('application'))
      if (selected === undefined) throw new Error('native profile lost its application')
      const selectedApplication = application
      let result: { kind: 'exit'; code: number } | { kind: 'replaced' }
      const runState = { started: false }
      try {
        result = await host.run(selected.scope, { kind: 'dsh-cli' }, async (invocation) => {
          runState.started = true
          const cliRun = selectedApplication.createCliRun?.()
          activeRun = { application: selectedApplication, ...cliRun === undefined ? {} : { cliRun } }
          try {
            const code = await (cliRun ?? selectedApplication).run(options.args, invocation.signal)
            return invocation.signal.aborted ? { kind: 'replaced' as const } : { kind: 'exit' as const, code }
          } catch (error) {
            if (invocation.signal.aborted && error === invocation.signal.reason) return { kind: 'replaced' as const }
            throw error
          }
        })
      } catch (error) {
        if (!runState.started && !hostIsAborted() && reloadIsPending() && isNativeRunAdmissionInterruption(error)) {
          await reloadWork
          continue
        }
        throw error
      }
      if (result.kind === 'exit') {
        await shutdown.shutdown(result.code)
        break
      }
      if (hostIsAborted()) {
        await shutdown.shutdown(terminalExitCode())
        break
      }
      activeRun = undefined
      await reloadWork
    }
  } catch (error: unknown) {
    if (activeRun?.cliRun !== undefined) {
      exception = true
      await shutdown.shutdown(1)
    }
    throw error
  } finally {
    if (activeRun?.cliRun === undefined) {
      process.removeListener('SIGTERM', onTerm)
      process.removeListener('SIGINT', onInterrupt)
    }
    stopping = true
    closeWatchers()
    try {
      await reloadWork
      await host.stop()
    } finally {
      try {
        await releaseProxy()
        if (terminalWrite !== undefined) await terminalWrite
      } finally {
        process.removeListener('SIGTERM', onTerm)
        process.removeListener('SIGINT', onInterrupt)
      }
    }
  }
}
