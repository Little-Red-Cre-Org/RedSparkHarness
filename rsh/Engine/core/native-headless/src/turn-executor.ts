/** In-process Rust turn controller and the durable fact that selects it. */
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {} from '@redspark/rsh-session/types'
import type { SessionEvent } from '@redspark/rsh-session/native'

/** Codex rust-v0.130.0 revision whose turn decisions this controller follows. */
export const RUST_TURN_UPSTREAM = '58573da43ab697e8b79f152c53df4b42230395a8' as const

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /**
     * Names the turn controller for events this Session owns.
     * A Session that already ran a turn without this fact keeps the TypeScript loop.
     * @param executor - controller that admits each step of later turns.
     * @param generation - accepted fact generation. Generation 1 is the Rust turn controller.
     * @param upstream - Codex revision the controller decisions come from.
     */
    'native-turn/executor': {
      executor: 'rust-turn'
      generation: 1
      upstream: typeof RUST_TURN_UPSTREAM
    }
  }
}

/**
 * Reject a durable executor fact that is not generation 1 of this controller.
 * The Session type names that generation. This reads the stored fields as plain values so a forged log still fails.
 * @param data - owned `native-turn/executor` payload.
 */
function assertSupportedExecutorFact(data: { readonly executor: string; readonly generation: number; readonly upstream: string }): void {
  if (data.executor !== 'rust-turn' || data.generation !== 1 || data.upstream !== RUST_TURN_UPSTREAM) {
    throw new Error('native-headless: Session turn executor fact is not a supported generation')
  }
}

/** Which loop admits the next turn, and whether this Session already recorded that choice. */
export interface NativeTurnExecutorRecord {
  readonly executor: 'rust-turn' | 'typescript'
  readonly recorded: boolean
}

/**
 * Choose the turn controller from this Session's own events.
 * Fork-inherited events are below `inheritedEventCount` and do not count.
 * @param events - accepted Session events, including any inherited prefix.
 * @param inheritedEventCount - first sequence this Session owns.
 * @returns the controller and whether an executor fact is already in the owned log.
 * @throws when an owned fact is not generation 1 of the Rust controller.
 */
export function nativeTurnExecutorRecord(events: readonly SessionEvent[], inheritedEventCount: number): NativeTurnExecutorRecord {
  let recorded = false
  let historical = false
  for (const event of events) {
    if (event.seq < inheritedEventCount) continue
    if (event.type === 'native-turn/executor') {
      assertSupportedExecutorFact(event.data)
      recorded = true
    } else if (event.type === 'turn/start' || event.type === 'step/start' || event.type === 'assistant/message') {
      historical = true
    }
  }
  if (recorded) return { executor: 'rust-turn', recorded: true }
  if (historical) return { executor: 'typescript', recorded: false }
  return { executor: 'rust-turn', recorded: false }
}

/** One command returned by the Rust controller. JSON fields are camelCase and discriminants are kebab-case. */
export type RustTurnCommand =
  | { readonly op: 'pre-compact'; readonly reason: string }
  | { readonly op: 'mid-compact'; readonly reason: string }
  | { readonly op: 'admit'; readonly step: number }
  | { readonly op: 'accept'; readonly step: number }
  | { readonly op: 'close-step'; readonly step: number }
  | { readonly op: 'stop-hook'; readonly step: number }
  | { readonly op: 'sample'; readonly step: number; readonly attempt: number }
  | { readonly op: 'execute-tool'; readonly step: number; readonly index: number; readonly callId: string; readonly name: string; readonly parallel: boolean }
  | { readonly op: 'execute-tools'; readonly step: number; readonly calls: readonly { readonly index: number; readonly callId: string; readonly name: string }[] }
  | { readonly op: 'drain-dispatch'; readonly step: number; readonly calls: readonly { readonly index: number; readonly callId: string; readonly name: string }[] }
  | { readonly op: 'done'; readonly reason: 'completed' | 'blocked' | 'aborted' | 'max-tokens' | 'error' | 'step-limit' | 'usage-limit' | 'fatal' | 'truncated'; readonly exitCode: number; readonly captureAnswer: boolean; readonly message: string | null }

const COMMANDS = new Set(['pre-compact', 'mid-compact', 'admit', 'accept', 'sample', 'execute-tool', 'execute-tools', 'drain-dispatch', 'close-step', 'stop-hook', 'done'])

/**
 * Read one controller command from the addon JSON boundary.
 * @param json - one command object produced by the Rust controller.
 * @returns the command whose `op` selects the host step.
 * @throws when the payload is not a known command object.
 */
export function readRustTurnCommand(json: string): RustTurnCommand {
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object' || value === null || !('op' in value) || typeof value.op !== 'string' || !COMMANDS.has(value.op)) {
    throw new Error('native-headless: turn command is invalid')
  }
  return value as RustTurnCommand
}

interface RustTurnController {
  next(outcomeJson: string | null): string
}

const ADDON_FILE = 'turn-control.node'
const HEADLESS_PACKAGE = '@redspark/rsh-native-headless'
const CRATE_PACKAGE = 'name = "rsh-native-turn-control"'

function packageName(manifestPath: string): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    // A parent manifest that is not JSON belongs to another tree.
    /* v8 ignore next -- JSON.parse throws SyntaxError only */
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
  return typeof parsed === 'object' && parsed !== null && 'name' in parsed ? parsed.name : undefined
}

/**
 * Find the headless package that physically contains this module.
 * A parent `node_modules` copy or a globally resolvable install is not a substitute.
 * @param moduleUrl - URL of the executing headless module.
 * @returns the package directory, or `undefined` when no ancestor manifest names this package.
 */
function lexicalHeadlessRoot(moduleUrl: string): string | undefined {
  let directory = dirname(fileURLToPath(moduleUrl))
  for (;;) {
    const manifest = join(directory, 'package.json')
    if (existsSync(manifest) && packageName(manifest) === HEADLESS_PACKAGE) return directory
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/**
 * Resolve the headless package that contains this module.
 * @param moduleUrl - URL of the executing headless module. Installed copies resolve their own package.
 * @returns the directory that contains that package's `package.json`.
 * @throws when no ancestor manifest names this package.
 */
function headlessPackageRoot(moduleUrl: string): string {
  const lexical = lexicalHeadlessRoot(moduleUrl)
  if (lexical === undefined) throw new Error('native-headless: cannot resolve the headless package')
  return lexical
}

/**
 * Locate the host Cargo addon only when this package contains the turn-control crate.
 * @param packageRoot - resolved `@redspark/rsh-native-headless` directory.
 * @returns `target/release/turn-control.node` for this checkout, or `undefined` when the crate is absent.
 */
function vouchedSourceAddon(packageRoot: string): string | undefined {
  const crate = join(packageRoot, 'rust-turn-control')
  const manifest = join(crate, 'Cargo.toml')
  if (!existsSync(manifest)) return undefined
  if (!readFileSync(manifest, 'utf8').includes(CRATE_PACKAGE)) return undefined
  const addon = join(crate, 'target', 'release', ADDON_FILE)
  return existsSync(addon) ? addon : undefined
}

/**
 * Locate the controller for this process platform and architecture.
 * The packed `native/<platform>-<arch>/turn-control.node` beside the resolved package wins.
 * A source checkout may use this package's `rust-turn-control` host `target/release` addon when that crate manifest is present.
 * @param moduleUrl - URL of the executing headless module.
 * @returns the `.node` path, or `undefined` when this platform has no payload.
 */
export function rustTurnAddonPath(moduleUrl: string = import.meta.url): string | undefined {
  const packageRoot = headlessPackageRoot(moduleUrl)
  const packed = join(packageRoot, 'native', `${process.platform}-${process.arch}`, ADDON_FILE)
  if (existsSync(packed)) return packed
  return vouchedSourceAddon(packageRoot)
}

/** Locate the built controller for this process. */
function turnControllerAddon(): string {
  const found = rustTurnAddonPath()
  if (found === undefined) throw new Error('native-headless: Rust turn controller addon is not built')
  return found
}

function loadTurnController(addonPath: string, moduleUrl: string, configJson: string): RustTurnController {
  const loaded = createRequire(moduleUrl)(addonPath) as { TurnController: new (configJson: string) => RustTurnController }
  return new loaded.TurnController(configJson)
}

/**
 * Open one controller for a single turn.
 * @param configJson - camelCase limits. `streamMaxRetries` stays 0 because provider retries already run inside model execution.
 * @returns the addon object whose `next` yields the following command.
 */
export function openRustTurnController(configJson: string): RustTurnController {
  return loadTurnController(turnControllerAddon(), import.meta.url, configJson)
}

/**
 * Open the Rust controller when this Session selects it.
 * A missing payload throws before the caller admits input or appends `turn/start`.
 * A Session that already ran without the fact keeps the TypeScript loop.
 * @param record - controller choice from this Session's owned events.
 * @param configJson - camelCase limits passed to the addon.
 * @param moduleUrl - module URL used to resolve the headless package.
 * @returns the controller, or `undefined` when the Session keeps the TypeScript loop.
 * @throws when Rust is selected and this platform has no payload.
 */
export function openSelectedTurnController(
  record: NativeTurnExecutorRecord,
  configJson: string,
  moduleUrl: string = import.meta.url,
): RustTurnController | undefined {
  if (record.executor !== 'rust-turn') return undefined
  const addonPath = rustTurnAddonPath(moduleUrl)
  if (addonPath === undefined) throw new Error('native-headless: Rust turn controller addon is not built')
  return loadTurnController(addonPath, moduleUrl, configJson)
}
