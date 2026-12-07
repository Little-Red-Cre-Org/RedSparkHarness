/**
 * Decide when a source-mode Vitest run must stage the host turn controller.
 * Built mode already has the addon from `pnpm run build`. A file or test-name
 * filter that excludes every listed turn leaves the run unchanged.
 */

/** Global setup that builds the host addon only when this checkout has not staged it. */
export const HOST_TURN_SETUP_FILE = './rsh/Scripts/shared/ensure-host-turn-control.ts'

/** One source `dsh` launch that loads the turn controller. */
export interface SourceTurnLaunch {
  /** Repository-relative test file. */
  readonly file: string
  /** Exact `it` title that starts the launch. */
  readonly name: string
}

/** The recorded schedule replay is the source-mode snapshot that starts `src/bin.ts`. */
export const SOURCE_SNAPSHOT_TURNS: readonly SourceTurnLaunch[] = [{
  file: 'snapshots/native-headless/schedule.snapshot.ts',
  name: 'replays reminder creation and cold list/delete through the public native CLI',
}]

/** Source-mode e2e files that launch `src/bin.ts` and therefore load the addon. */
export const SOURCE_E2E_TURNS: readonly SourceTurnLaunch[] = [
  {
    file: 'rsh/Programs/CLI/tests/profiles/native-sdk/native-sdk.e2e.ts',
    name: 'serves native SDK prompts with persisted events, status and shutdown',
  },
  {
    file: 'rsh/Programs/CLI/tests/profiles/native-sdk/native-sdk-dsh-child.e2e.ts',
    name: 'runs the selected Native SDK child and enforces the negotiated one-step ceiling',
  },
]

/** Vitest options whose following argument is not a test-file filter. */
const VALUE_OPTIONS = new Set([
  '--config', '-c', '-t', '--testNamePattern', '--dir', '--root', '--reporter', '--reporters',
  '--maxWorkers', '--minWorkers', '--maxConcurrency', '--testTimeout', '--hookTimeout',
  '--fileParallelism', '--pool', '--outputFile', '--project', '--shard', '--exclude',
])

/**
 * Vitest `globalSetup` for a source run that will execute one listed turn.
 * @param request - mode, process argv, and the turns this config can launch.
 * @returns the setup entry, or an empty object when this run will not launch one.
 */
export function sourceTurnGlobalSetup(request: {
  readonly exampleMode: string | undefined
  readonly argv: readonly string[]
  readonly turns: readonly SourceTurnLaunch[]
}): { readonly globalSetup?: readonly string[] } {
  if (request.exampleMode === 'lib' || !selectedSourceTurn(request.argv, request.turns)) return {}
  return { globalSetup: [HOST_TURN_SETUP_FILE] }
}

function selectedSourceTurn(argv: readonly string[], turns: readonly SourceTurnLaunch[]): boolean {
  const filters = vitestFilters(argv)
  return turns.some(turn => fileSelected(filters.files, turn.file) && nameSelected(filters.name, turn.name))
}

function vitestFilters(argv: readonly string[]): { readonly files: readonly string[]; readonly name: string | undefined } {
  const command = argv.findIndex(arg => arg === 'run' || arg === 'watch' || arg === 'dev')
  const args = command >= 0 ? argv.slice(command + 1) : argv.slice(2)
  const files: string[] = []
  let name: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '--') {
      files.push(...args.slice(index + 1))
      break
    }
    if (arg.startsWith('--testNamePattern=')) {
      name = arg.slice('--testNamePattern='.length)
      continue
    }
    if (arg.startsWith('-t=')) {
      name = arg.slice(3)
      continue
    }
    if (arg.startsWith('-') && arg.includes('=')) continue
    if (arg.startsWith('-')) {
      if (VALUE_OPTIONS.has(arg)) {
        const value = args[index + 1]
        if (arg === '-t' || arg === '--testNamePattern') name = value
        if (value !== undefined) index += 1
      }
      continue
    }
    files.push(arg)
  }
  return { files, name }
}

function fileSelected(filters: readonly string[], file: string): boolean {
  const positive = filters.filter(filter => !filter.startsWith('!'))
  const negative = filters.filter(filter => filter.startsWith('!')).map(filter => filter.slice(1))
  const included = positive.length === 0 || positive.some(filter => patternMatches(filter, file))
  return included && !negative.some(filter => patternMatches(filter, file))
}

function nameSelected(pattern: string | undefined, testName: string): boolean {
  if (pattern === undefined) return true
  return patternMatches(pattern, testName)
}

function patternMatches(pattern: string, value: string): boolean {
  if (pattern === '') return false
  try {
    if (new RegExp(pattern).test(value)) return true
  } catch {
    return false
  }
  return pattern.replaceAll('\\', '/').includes(value)
}
