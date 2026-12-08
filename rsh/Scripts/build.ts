/** Run the complete repository build and bind its client artifacts to their public environment. */

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  CLIENT_BUILD_RECORD_PATH,
  CLIENT_BUILD_PROFILE_SELECTOR,
  clientBuildProcessEnvironment,
  repositoryClientBuildEnvironment,
  resolveClientBuildEnvironment,
  writeClientBuildRecord,
} from './build/client-build-environment.ts'
import { pnpmInvocation } from './shared/pnpm-invocation.ts'

const TURN_TARGET_TRIPLE = {
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
} as const
const TURN_CONTROL_TARGET = 'rsh_native_turn_control'
const TURN_CDYLIB_SUFFIXES = ['.so', '.dylib', '.dll']

/** One packed turn-controller filename. */
export type TurnControlPlatformId = keyof typeof TURN_TARGET_TRIPLE

/**
 * Name the packed payload for a Node platform and architecture.
 * @param platform - Node platform, such as `darwin`.
 * @param arch - Node architecture, such as `x64`.
 * @returns the `native/<platform>-<arch>` directory name.
 * @throws when that pair has no published payload.
 */
export function turnControlPlatformId(platform: string, arch: string): TurnControlPlatformId {
  const id = `${platform}-${arch}`
  if (!Object.hasOwn(TURN_TARGET_TRIPLE, id)) throw new Error(`build: turn controller has no payload for ${id}`)
  return id as TurnControlPlatformId
}

/**
 * Build the Cargo command for one payload.
 * An ordinary host build omits `--target` and uses Cargo's configured host.
 * An explicit Desktop target always passes its triple, even when that pair matches this Node process.
 * A Rosetta x64 Node can otherwise select an arm64 Cargo host.
 * @param manifest - path to the turn-control `Cargo.toml`.
 * @param targetId - payload being staged.
 * @param explicitTarget - whether `RSH_TURN_CONTROL_PLATFORM` or `RSH_TURN_CONTROL_ARCH` selected the payload.
 * @returns arguments for `cargo`, without the `cargo` executable.
 */
export function turnControlCargoArguments(manifest: string, targetId: TurnControlPlatformId, explicitTarget: boolean): readonly string[] {
  return ['build', '--locked', '--release', '--message-format=json', '--manifest-path', manifest,
    ...explicitTarget ? ['--target', TURN_TARGET_TRIPLE[targetId]] : []]
}

/**
 * Read the platform of a turn-controller image.
 * @param bytes - image prefix or the complete file.
 * @returns the packed platform id.
 * @throws when the image is fat, truncated, or not one supported architecture.
 */
export function turnControlBinaryPlatform(bytes: Buffer): TurnControlPlatformId {
  if (bytes.length >= 20 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46 && bytes[5] === 1) {
    const machine = bytes.readUInt16LE(18)
    if (machine === 62) return 'linux-x64'
    if (machine === 183) return 'linux-arm64'
  }
  if (bytes.length >= 8) {
    const little = bytes.readUInt32LE(0)
    const big = bytes.readUInt32BE(0)
    if (big === 0xcafebabe || big === 0xcafebabf || little === 0xcafebabe || little === 0xcafebabf) {
      throw new Error('build: turn controller payload must be one architecture')
    }
    if (little === 0xfeedfacf) {
      const cpu = bytes.readUInt32LE(4)
      if (cpu === 0x01000007) return 'darwin-x64'
      if (cpu === 0x0100000c) return 'darwin-arm64'
    }
  }
  if (bytes.length >= 0x40 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
    const pe = bytes.readUInt32LE(0x3c)
    if (pe >= 0 && pe + 6 <= bytes.length && bytes.toString('latin1', pe, pe + 4) === 'PE\0\0') {
      const machine = bytes.readUInt16LE(pe + 4)
      if (machine === 0x8664) return 'win32-x64'
    }
  }
  throw new Error('build: turn controller payload architecture is unrecognized')
}

/**
 * Require one payload file to exist and match its packed platform.
 * @param path - addon path to read.
 * @param expected - platform directory that will load this file.
 * @throws when the file is missing or is another architecture.
 */
export function assertTurnControlPayload(path: string, expected: TurnControlPlatformId): void {
  if (!existsSync(path)) throw new Error(`build: turn controller payload for ${expected} is missing`)
  const actual = turnControlBinaryPlatform(readFileSync(path))
  if (actual !== expected) throw new Error(`build: turn controller payload is ${actual}, expected ${expected}`)
}

interface CargoArtifactMessage {
  reason?: string
  target?: { name?: string; kind?: readonly string[] }
  filenames?: readonly string[]
  message?: { rendered?: string }
}

/**
 * Select the cdylib this Cargo invocation reported for the turn controller.
 * A pre-existing `turn-control.node` is not a Cargo output and is ignored.
 * @param cargoJson - stdout from `cargo build --message-format=json`.
 * @returns the platform library path Cargo listed for `rsh_native_turn_control`.
 * @throws when that cdylib is absent.
 */
export function turnControlCdylib(cargoJson: string): string {
  let selected: string | undefined
  for (const line of cargoJson.split('\n')) {
    if (!line.startsWith('{')) continue
    let message: CargoArtifactMessage
    try {
      message = JSON.parse(line) as CargoArtifactMessage
    } catch (error) {
      if (error instanceof SyntaxError) continue
      throw error
    }
    if (message.reason !== 'compiler-artifact' || message.target?.name !== TURN_CONTROL_TARGET) continue
    if (!message.target.kind?.includes('cdylib')) continue
    const filename = message.filenames?.find(file => TURN_CDYLIB_SUFFIXES.some(suffix => file.endsWith(suffix)))
    if (filename !== undefined) selected = filename
  }
  if (selected === undefined) throw new Error('build: turn controller cdylib was not produced')
  return selected
}

function cargoRenderedErrors(cargoJson: string): string {
  const rendered: string[] = []
  for (const line of cargoJson.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const message = JSON.parse(line) as CargoArtifactMessage
      if (message.reason === 'compiler-message' && message.message?.rendered !== undefined) rendered.push(message.message.rendered)
    } catch (error) {
      if (error instanceof SyntaxError) continue
      throw error
    }
  }
  return rendered.join('')
}

/** Whether an existing addon must be replaced. */
export type TurnControlReplacement = 'required' | 'optional'

const TURN_RENAME_BLOCKED = new Set(['EEXIST', 'EPERM', 'EBUSY', 'EACCES'])

/**
 * Classify a rename that did not replace the destination.
 * An optional host install keeps a verified match. A required release install reports the lock.
 * @param code - filesystem error code from `rename`.
 * @param destinationExists - whether the destination path is already present.
 * @param destinationMatches - whether that file is already the requested architecture.
 * @param replacement - `optional` for a host test install, `required` for a release build.
 * @returns `accept-existing` when the host install can keep the verified file,
 * `locked` when replacement cannot proceed, or `unrelated` for every other failure.
 */
export function turnControlBlockedRename(
  code: unknown,
  destinationExists: boolean,
  destinationMatches: boolean,
  replacement: TurnControlReplacement,
): 'accept-existing' | 'locked' | 'unrelated' {
  if (typeof code !== 'string' || !TURN_RENAME_BLOCKED.has(code) || !destinationExists) return 'unrelated'
  if (replacement === 'optional' && destinationMatches) return 'accept-existing'
  return 'locked'
}

/**
 * Build or copy one turn controller into the headless package.
 * `RSH_TURN_CONTROL_PLATFORM` and `RSH_TURN_CONTROL_ARCH` select the payload and always pass Cargo `--target`.
 * They default to this process. An ordinary host build omits `--target`.
 * `RSH_TURN_CONTROL_NODE` copies an existing addon after its architecture matches, so a portable Linux payload is not rebuilt.
 * @param root - repository root.
 * @param environment - build environment, including an optional addon override and target.
 * @param replacement - `required` replaces the payload. `optional` keeps a verified file when a host install cannot replace it.
 */
export function stageTurnControl(
  root: string,
  environment: NodeJS.ProcessEnv,
  replacement: TurnControlReplacement = 'required',
): void {
  const requestedPlatform = environment.RSH_TURN_CONTROL_PLATFORM
  const requestedArch = environment.RSH_TURN_CONTROL_ARCH
  const explicitTarget = requestedPlatform !== undefined || requestedArch !== undefined
  const targetId = turnControlPlatformId(requestedPlatform ?? process.platform, requestedArch ?? process.arch)
  const crate = resolve(root, 'rsh/Engine/core/native-headless/rust-turn-control')
  const nativeRoot = resolve(root, 'rsh/Engine/core/native-headless/native')
  const destination = join(nativeRoot, targetId, 'turn-control.node')
  mkdirSync(join(nativeRoot, targetId), { recursive: true })
  const override = environment.RSH_TURN_CONTROL_NODE
  if (override !== undefined && override.length > 0) {
    if (!existsSync(destination) || realpathSync(override) !== realpathSync(destination)) {
      publishTurnControlPayload(override, destination, targetId, replacement)
    }
  } else {
    const result = spawnSync('cargo', [...turnControlCargoArguments(join(crate, 'Cargo.toml'), targetId, explicitTarget)], {
      cwd: root, env: environment, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['inherit', 'pipe', 'inherit'],
    })
    if (result.error !== undefined) throw result.error
    const cargoJson = result.stdout
    if (result.status !== 0) {
      const rendered = cargoRenderedErrors(cargoJson)
      throw new Error(`build: cargo exited with ${String(result.status ?? result.signal)}${rendered === '' ? '' : `\n${rendered}`}`)
    }
    const built = turnControlCdylib(cargoJson)
    publishTurnControlPayload(built, destination, targetId, replacement)
    console.log(`build: staged turn controller from ${built}`)
  }
  assertTurnControlPayload(destination, targetId)
  copyFileSync(join(crate, 'LICENSE'), join(nativeRoot, 'LICENSE'))
  copyFileSync(join(crate, 'NOTICE'), join(nativeRoot, 'NOTICE'))
}

/**
 * Publish a complete addon under its final name.
 * The temporary file stays beside the destination, and `rename` makes the payload visible only after the copy finishes.
 * POSIX `rename` replaces an existing file. A blocked rename removes only the temporary file.
 * An optional host install then keeps a verified destination. A required release
 * install reports the lock and leaves the previous file in place.
 * Cargo serializes its own build, so this does not keep a lock after a killed worker.
 * @param source - built or overridden addon.
 * @param destination - `native/<platform>-<arch>/turn-control.node`.
 * @param expected - architecture that must be in the image.
 * @param replacement - whether an existing file must be replaced.
 */
function publishTurnControlPayload(
  source: string,
  destination: string,
  expected: TurnControlPlatformId,
  replacement: TurnControlReplacement,
): void {
  assertTurnControlPayload(source, expected)
  const temporary = join(dirname(destination), `.${basename(destination)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  copyFileSync(source, temporary)
  try {
    renameSync(temporary, destination)
  } catch (error) {
    rmSync(temporary, { force: true })
    const destinationExists = existsSync(destination)
    const destinationMatches = destinationExists && replacement === 'optional' && turnControlPayloadMatches(destination, expected)
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    const decision = turnControlBlockedRename(code, destinationExists, destinationMatches, replacement)
    if (decision === 'accept-existing') return
    if (decision === 'locked' && replacement === 'optional') {
      assertTurnControlPayload(destination, expected)
      return
    }
    if (decision === 'locked') {
      throw new Error(`build: cannot replace locked turn controller at ${destination}; the previous file was kept`, { cause: error })
    }
    throw error
  }
}

/**
 * Read whether an existing addon is already the requested architecture.
 * Payload mismatches return false. Any other read failure is rethrown.
 * @param path - existing addon path.
 * @param expected - architecture requested by this publish.
 * @returns true when the file is the requested architecture.
 */
function turnControlPayloadMatches(path: string, expected: TurnControlPlatformId): boolean {
  try {
    assertTurnControlPayload(path, expected)
    return true
  } catch (error) {
    if (error instanceof Error && error.message.includes('turn controller payload')) return false
    throw error
  }
}

/**
 * Stage the host payload when a clean tree has not built it yet.
 * An existing host file is left in place. Desktop target variables are ignored so unit tests do not cross-compile.
 * Parallel callers rely on Cargo's own build lock. A rename that cannot replace a verified file keeps that file.
 * @param root - repository root.
 * @param environment - process environment. A host `RSH_TURN_CONTROL_NODE` may still supply the file.
 */
export function ensureHostTurnControl(root: string, environment: NodeJS.ProcessEnv): void {
  const id = turnControlPlatformId(process.platform, process.arch)
  const destination = join(root, 'rsh/Engine/core/native-headless/native', id, 'turn-control.node')
  if (existsSync(destination)) return
  const hostEnvironment = { ...environment }
  delete hostEnvironment.RSH_TURN_CONTROL_PLATFORM
  delete hostEnvironment.RSH_TURN_CONTROL_ARCH
  stageTurnControl(root, hostEnvironment, 'optional')
}

/** Run one package script through the package manager that invoked this build. */
function runScript(script: string, environment: NodeJS.ProcessEnv): void {
  const invocation = pnpmInvocation(['run', script], environment)
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: resolve(import.meta.dirname, '..', '..'),
    env: environment,
    stdio: 'inherit',
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`build: ${script} exited with ${String(result.status ?? result.signal)}`)
  }
}

/** Run the full build selected by `--profile` or `RSH_BUILD_CLIENT_PROFILE`. */
function main(): void {
  const { values } = parseArgs({
    options: { profile: { type: 'string' } },
    allowPositionals: false,
  })
  const root = resolve(import.meta.dirname, '..', '..')
  const repositoryEnvironment = repositoryClientBuildEnvironment(root, process.env)
  const profile = values.profile ?? process.env[CLIENT_BUILD_PROFILE_SELECTOR]
  const clientEnvironment = resolveClientBuildEnvironment(repositoryEnvironment, profile)
  const buildEnvironment = clientBuildProcessEnvironment(process.env, clientEnvironment)

  rmSync(resolve(root, CLIENT_BUILD_RECORD_PATH), { force: true })
  stageTurnControl(root, buildEnvironment)
  if (process.platform === 'linux') {
    const result = spawnSync('sh', [resolve(root, 'rsh/Scripts/build/build-linux-computer-use.sh')], {
      cwd: root, env: buildEnvironment, stdio: 'inherit',
    })
    if (result.error !== undefined) throw result.error
    if (result.status !== 0) {
      throw new Error(`build: Linux Computer Use driver exited with ${String(result.status ?? result.signal)}`)
    }
  }
  runScript('build:native-system', buildEnvironment)
  runScript('build:lib', buildEnvironment)
  runScript('build:web', buildEnvironment)
  const record = writeClientBuildRecord(root, clientEnvironment)
  console.log(
    `build: recorded ${String(record.artifacts.fileCount)} client artifact(s) with ${String(Object.keys(record.environment).length)} public value(s)`,
  )
}

if (import.meta.main) main()
