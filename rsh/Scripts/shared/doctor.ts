/** Preflight diagnostics for the repository development toolchain. */

import { spawnSync } from 'node:child_process'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { satisfies, valid, validRange } from 'semver'

/** Status assigned to one toolchain diagnostic. */
export type DoctorCheckStatus = 'ok' | 'warning' | 'error'

/** One toolchain probe result. */
export interface DoctorCheck {
  id: string
  status: DoctorCheckStatus
  detail: string
  remedy?: string
}

/** Complete doctor result and process exit code. */
export interface DoctorReport {
  checks: DoctorCheck[]
  exitCode: 0 | 1
}

/** Result of one external command probe. */
export interface DoctorCommandResult {
  status: number | null
  stdout: string
  stderr: string
  error?: string
}

/** Process services injected into the pure doctor evaluation. */
export interface DoctorEnvironment {
  platform: NodeJS.Platform
  locate: (command: string) => string | null
  run: (command: string, args: string[]) => DoctorCommandResult
}

/** Root manifest fields that declare the required toolchain versions. */
export interface DoctorManifest {
  engines?: { node?: string }
  packageManager?: string
}

interface ToolSpec {
  readonly id: string
  readonly command: string
  readonly platforms?: readonly NodeJS.Platform[]
  readonly required: boolean
  readonly purpose: string
  readonly remedy: string
}

const REQUIRED_TOOLS: readonly ToolSpec[] = [
  {
    id: 'cargo',
    command: 'cargo',
    required: true,
    purpose: 'native builds',
    remedy: 'Install the Rust toolchain (including cargo) from https://rustup.rs and add it to PATH.',
  },
  {
    id: 'rustc',
    command: 'rustc',
    required: true,
    purpose: 'native builds',
    remedy: 'Install the Rust toolchain (including rustc) from https://rustup.rs and add it to PATH.',
  },
]

const PLATFORM_TOOLS: readonly ToolSpec[] = [
  {
    id: 'pwsh',
    command: 'pwsh',
    platforms: ['linux', 'darwin', 'win32'],
    required: false,
    purpose: 'PowerShell shell and pwsh tool tests',
    remedy: 'Install PowerShell 7 and add pwsh to PATH.',
  },
  {
    id: 'bwrap',
    command: 'bwrap',
    platforms: ['linux'],
    required: false,
    purpose: 'Linux bubblewrap sandbox backend',
    remedy: 'Install bubblewrap (bwrap) or provide the sandbox backend.',
  },
  {
    id: 'codesign',
    command: 'codesign',
    platforms: ['darwin'],
    required: false,
    purpose: 'macOS code signing during packaging',
    remedy: 'Install Xcode Command Line Tools to provide codesign.',
  },
  {
    id: 'xcrun',
    command: 'xcrun',
    platforms: ['darwin'],
    required: false,
    purpose: 'macOS notarytool and stapler workflows',
    remedy: 'Install Xcode Command Line Tools to provide xcrun.',
  },
  {
    id: 'python',
    command: 'python',
    platforms: ['win32'],
    required: true,
    purpose: 'Windows native module builds',
    remedy: 'Install Python and add it to PATH.',
  },
]

function ok(id: string, detail: string): DoctorCheck {
  return { id, status: 'ok', detail }
}

function warning(id: string, detail: string, remedy: string): DoctorCheck {
  return { id, status: 'warning', detail, remedy }
}

function error(id: string, detail: string, remedy: string): DoctorCheck {
  return { id, status: 'error', detail, remedy }
}

function firstLine(output: string): string {
  return output.split(/\r?\n/u).map(part => part.trim()).find(part => part.length > 0) ?? ''
}

function checkNodeEngine(manifest: DoctorManifest, environment: DoctorEnvironment): DoctorCheck {
  const range = manifest.engines?.node
  if (typeof range !== 'string' || range.trim() === '') {
    return error('node', 'package.json has no engines.node range', 'Declare engines.node in package.json before running doctor.')
  }
  if (validRange(range) === null) {
    return error('node', `package.json engines.node ${JSON.stringify(range)} is not a valid semver range`, 'Fix engines.node in package.json.')
  }
  const located = environment.locate('node')
  if (located === null) return error('node', 'node was not found on PATH', 'Install Node.js and add its bin directory to PATH.')
  const result = environment.run(located, ['--version'])
  if (result.error !== undefined || result.status !== 0) {
    return error('node', `node --version failed: ${result.error ?? firstLine(result.stderr)}`, 'Repair the Node.js installation selected by PATH.')
  }
  const actual = firstLine(result.stdout).replace(/^v/u, '')
  if (!satisfies(actual, range)) {
    return error('node', `Node.js ${actual} at ${located} does not satisfy engines.node ${range}`, `Install a Node.js release satisfying ${range} and put it first on PATH.`)
  }
  return ok('node', `Node.js ${actual} at ${located} satisfies engines.node ${range}`)
}

function checkPnpmVersion(manifest: DoctorManifest, environment: DoctorEnvironment): DoctorCheck {
  const packageManager = manifest.packageManager
  if (typeof packageManager !== 'string' || packageManager.trim() === '') {
    return error('pnpm', 'package.json has no packageManager field', 'Declare packageManager as pnpm@<version> in package.json.')
  }
  const match = /^(?<name>pnpm)@(?<version>[^+]+)(?:\+.+)?$/u.exec(packageManager.trim())
  const expected = match?.groups?.version
  if (match === null || expected === undefined || valid(expected) === null) {
    return error('pnpm', `packageManager ${JSON.stringify(packageManager)} does not name a valid pnpm version`, 'Set packageManager to pnpm@<version>.')
  }
  const located = environment.locate('pnpm')
  if (located === null) return error('pnpm', 'pnpm was not found on PATH', `Install pnpm@${expected} and put it on PATH.`)
  const result = environment.run(located, ['--version'])
  if (result.error !== undefined || result.status !== 0) {
    return error('pnpm', `pnpm --version failed: ${result.error ?? firstLine(result.stderr)}`, `Install pnpm@${expected} and put it on PATH.`)
  }
  const actual = firstLine(result.stdout)
  if (actual !== expected) {
    return error('pnpm', `pnpm ${actual === '' ? '<unknown>' : actual} does not match packageManager pnpm@${expected}`, `Install pnpm@${expected} or enable Corepack for the repository.`)
  }
  return ok('pnpm', `pnpm ${actual} at ${located} matches packageManager pnpm@${expected}`)
}

function checkTool(tool: ToolSpec, environment: DoctorEnvironment): DoctorCheck {
  const located = environment.locate(tool.command)
  if (located === null) {
    const detail = `${tool.command} was not found on PATH (needed for ${tool.purpose})`
    return tool.required ? error(tool.id, detail, tool.remedy) : warning(tool.id, detail, tool.remedy)
  }
  const result = environment.run(located, ['--version'])
  if (result.error !== undefined || result.status !== 0) {
    const detail = `${tool.command} --version failed: ${result.error ?? firstLine(result.stderr)}`
    return tool.required ? error(tool.id, detail, tool.remedy) : warning(tool.id, detail, tool.remedy)
  }
  const version = firstLine(result.stdout)
  return ok(tool.id, version === '' ? `${tool.command} found at ${located}` : `${tool.command} ${version} at ${located}`)
}

/**
 * Evaluate every toolchain check against the supplied manifest and environment.
 * @param manifest - Root package.json toolchain declarations.
 * @param environment - Platform, Node version, PATH lookup, and command runner.
 * @returns Check results with an exit code that is 1 when any check is an error.
 */
export function evaluateDoctor(manifest: DoctorManifest, environment: DoctorEnvironment): DoctorReport {
  const checks = [
    checkNodeEngine(manifest, environment),
    checkPnpmVersion(manifest, environment),
    ...REQUIRED_TOOLS.map(tool => checkTool(tool, environment)),
    ...PLATFORM_TOOLS.filter(tool => tool.platforms?.includes(environment.platform) === true)
      .map(tool => checkTool(tool, environment)),
  ]
  return { checks, exitCode: checks.some(check => check.status === 'error') ? 1 : 0 }
}

/**
 * Render a doctor report as human-readable terminal text.
 * @param report - Result of evaluateDoctor.
 * @returns Text ending with one trailing newline.
 */
export function renderDoctorReport(report: DoctorReport): string {
  const lines = ['doctor: toolchain preflight', '']
  for (const check of report.checks) {
    lines.push(`[${check.status}] ${check.id}: ${check.detail}`)
    if (check.remedy !== undefined) lines.push(`  remedy: ${check.remedy}`)
  }
  const count = (status: DoctorCheckStatus): number => report.checks.filter(check => check.status === status).length
  lines.push('', `doctor: ${count('ok')} ok, ${count('warning')} warning, ${count('error')} error`)
  return `${lines.join('\n')}\n`
}

/**
 * Locate an executable file on PATH without invoking a shell.
 * @param command - Command name without a Windows extension.
 * @param pathValue - PATH value to inspect.
 * @param platform - Platform whose PATH rules apply.
 * @param pathExt - Windows PATHEXT value; ignored on other platforms.
 * @returns The first matching executable path, or null.
 */
export function locateOnPath(
  command: string,
  pathValue = process.env.PATH ?? '',
  platform: NodeJS.Platform = process.platform,
  pathExt = process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM',
): string | null {
  const extensions = platform === 'win32' ? pathExt.split(';').filter(Boolean) : ['']
  const separator = platform === 'win32' ? ';' : ':'
  for (const rawDirectory of pathValue.split(separator)) {
    const directory = platform === 'win32' && rawDirectory.startsWith('"') && rawDirectory.endsWith('"')
      ? rawDirectory.slice(1, -1)
      : rawDirectory
    if (directory === '') continue
    for (const extension of extensions) {
      const candidate = join(directory, `${command}${extension}`)
      try {
        if (!statSync(candidate).isFile()) continue
        accessSync(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK)
        return candidate
      } catch {
        // Candidate is absent or not executable; continue searching PATH.
      }
    }
  }
  return null
}

/** Build the command string consumed by cmd.exe for Windows shim files. */
export function windowsShimCommand(command: string, args: readonly string[]): string {
  return `""${command}" ${args.map(arg => `"${arg}"`).join(' ')}"`
}

function runLocatedCommand(command: string, args: string[]): DoctorCommandResult {
  const windowsShim = process.platform === 'win32' && /\.(?:cmd|bat)$/iu.test(command)
  const result = windowsShim
    ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', windowsShimCommand(command, args)], { encoding: 'utf8' })
    : spawnSync(command, args, { encoding: 'utf8' })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error === undefined ? {} : { error: result.error.message }),
  }
}

function createProcessEnvironment(): DoctorEnvironment {
  return {
    platform: process.platform,
    locate: command => locateOnPath(command),
    run: runLocatedCommand,
  }
}

/**
 * Validate the root manifest fields consumed by doctor.
 * @param value - Parsed package.json value.
 * @returns A manifest with only the fields doctor reads.
 */
export function parseDoctorManifest(value: unknown): DoctorManifest {
  if (typeof value !== 'object' || value === null) throw new Error('package.json must contain an object')
  const record = value as Record<string, unknown>
  const engines = record.engines
  if (engines !== undefined && (typeof engines !== 'object' || engines === null)) {
    throw new Error('package.json engines must be an object')
  }
  const node = (engines as Record<string, unknown> | undefined)?.node
  if (node !== undefined && typeof node !== 'string') throw new Error('package.json engines.node must be a string')
  if (record.packageManager !== undefined && typeof record.packageManager !== 'string') {
    throw new Error('package.json packageManager must be a string')
  }
  return {
    ...(engines === undefined ? {} : { engines: { ...(node === undefined ? {} : { node }) } }),
    ...(record.packageManager === undefined ? {} : { packageManager: record.packageManager }),
  }
}

const entryPath = process.argv[1]
if (entryPath !== undefined && resolve(entryPath) === fileURLToPath(import.meta.url)) {
  try {
    const manifestPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../package.json')
    const manifest = parseDoctorManifest(JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown)
    const report = evaluateDoctor(manifest, createProcessEnvironment())
    process.stdout.write(renderDoctorReport(report))
    if (report.exitCode !== 0) process.exitCode = report.exitCode
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`doctor: ${message}\n`)
    process.exitCode = 1
  }
}
