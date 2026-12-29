import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateDoctor, locateOnPath, parseDoctorManifest, renderDoctorReport, windowsShimCommand, type DoctorEnvironment } from './doctor.ts'

const manifest = parseDoctorManifest(JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as unknown)
const packageManager = manifest.packageManager
if (packageManager === undefined) throw new Error('root package.json must declare packageManager')
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function environment(overrides: Partial<DoctorEnvironment> = {}): DoctorEnvironment {
  return {
    platform: 'linux',
    locate: command => `/tools/${command}`,
    run: command => ({ status: 0, stdout: command.endsWith('pnpm') ? '11.28.5\n' : command.endsWith('node') ? 'v24.22.3\n' : '1.101.0\n', stderr: '' }),
    ...overrides,
  }
}

function temporaryDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-doctor-'))
  roots.push(root)
  return root
}

describe('toolchain doctor', () => {
  it('accepts the pinned Node and pnpm toolchain', () => {
    const report = evaluateDoctor(manifest, environment())
    expect(report.exitCode).toBe(0)
    expect(report.checks.filter(check => check.status === 'error')).toEqual([])
  })

  it.each(['22.18.0', '23.9.0'])('rejects unsupported Node %s', (nodeVersion) => {
    const report = evaluateDoctor(manifest, environment({ run: command => command.endsWith('node') ? { status: 0, stdout: `v${nodeVersion}\n`, stderr: '' } : { status: 0, stdout: '11.28.5\n', stderr: '' } }))
    expect(report.exitCode).toBe(1)
  })

  it('checks the Node executable selected by PATH rather than the host version', () => {
    const report = evaluateDoctor(manifest, environment({ run: command => command.endsWith('node') ? { status: 0, stdout: 'v22.18.0\n', stderr: '' } : { status: 0, stdout: '11.28.5\n', stderr: '' } }))
    expect(report.exitCode).toBe(1)
    expect(report.checks.find(check => check.id === 'node')?.detail).toContain('does not satisfy')
  })

  it('accepts the minimum supported Node boundary', () => {
    expect(evaluateDoctor(manifest, environment({ run: command => command.endsWith('node') ? { status: 0, stdout: 'v22.19.0\n', stderr: '' } : { status: 0, stdout: '11.28.5\n', stderr: '' } })).exitCode).toBe(0)
    expect(evaluateDoctor(manifest, environment({ run: command => command.endsWith('node') ? { status: 0, stdout: 'v24.0.0\n', stderr: '' } : { status: 0, stdout: '11.28.5\n', stderr: '' } })).exitCode).toBe(0)
  })

  it('rejects a pnpm version that differs from packageManager', () => {
    const report = evaluateDoctor(manifest, environment({ run: command => command.endsWith('pnpm') ? { status: 0, stdout: '0.0.0\n', stderr: '' } : { status: 0, stdout: 'v24.22.3\n', stderr: '' } }))
    expect(report.exitCode).toBe(1)
    expect(report.checks.find(check => check.id === 'pnpm')?.detail).toContain('does not match')
  })

  it('accepts packageManager integrity suffixes', () => {
    const report = evaluateDoctor({ ...manifest, packageManager: `${manifest.packageManager}+sha512.test` }, environment())
    expect(report.exitCode).toBe(0)
  })

  it('rejects missing required commands', () => {
    const report = evaluateDoctor(manifest, environment({ locate: command => command === 'cargo' ? null : `/tools/${command}` }))
    expect(report.exitCode).toBe(1)
    expect(report.checks.find(check => check.id === 'cargo')?.status).toBe('error')
  })

  it('reports pnpm spawn errors and empty version output', () => {
    const failed = evaluateDoctor(manifest, environment({ run: command => command.endsWith('pnpm') ? { status: null, stdout: '', stderr: '', error: 'spawn failed' } : { status: 0, stdout: 'v24.22.3\n', stderr: '' } }))
    expect(failed.exitCode).toBe(1)
    expect(failed.checks.find(check => check.id === 'pnpm')?.detail).toContain('spawn failed')
    const empty = evaluateDoctor(manifest, environment({ run: command => command.endsWith('pnpm') ? { status: 0, stdout: '', stderr: '' } : { status: 0, stdout: 'v24.22.3\n', stderr: '' } }))
    expect(empty.checks.find(check => check.id === 'pnpm')?.detail).toContain('<unknown>')
  })

  it('warns for missing optional platform tools without failing the doctor', () => {
    const report = evaluateDoctor(manifest, environment({ locate: command => command === 'bwrap' ? null : `/tools/${command}` }))
    expect(report.exitCode).toBe(0)
    expect(report.checks.find(check => check.id === 'bwrap')?.status).toBe('warning')
  })

  it('checks xcrun and codesign for macOS without requiring standalone notarytool', () => {
    const report = evaluateDoctor(manifest, environment({ platform: 'darwin' }))
    expect(report.checks.some(check => check.id === 'xcrun' && check.status === 'ok')).toBe(true)
    expect(report.checks.some(check => check.id === 'codesign' && check.status === 'ok')).toBe(true)
    expect(report.checks.some(check => check.id === 'notarytool')).toBe(false)
  })

  it('checks pwsh and required Python on Windows', () => {
    const report = evaluateDoctor(manifest, environment({ platform: 'win32' }))
    expect(report.checks.some(check => check.id === 'pwsh' && check.status === 'ok')).toBe(true)
    expect(report.checks.some(check => check.id === 'python' && check.status === 'ok')).toBe(true)
    expect(report.checks.some(check => check.id === 'bwrap')).toBe(false)
    expect(evaluateDoctor(manifest, environment({ platform: 'win32', locate: command => command === 'python' ? null : `/tools/${command}` })).exitCode).toBe(1)
  })

  it('rejects invalid or missing Node engine ranges', () => {
    expect(evaluateDoctor({ packageManager }, environment()).exitCode).toBe(1)
    expect(evaluateDoctor({ engines: { node: 'not-a-range' }, packageManager }, environment()).exitCode).toBe(1)
  })

  it('reports failed required tool probes as errors', () => {
    const report = evaluateDoctor(manifest, environment({ run: command => command.endsWith('cargo') ? { status: 1, stdout: '', stderr: 'broken' } : { status: 0, stdout: command.endsWith('pnpm') ? '11.28.5\n' : 'v24.22.3\n', stderr: '' } }))
    expect(report.exitCode).toBe(1)
    expect(report.checks.find(check => check.id === 'cargo')?.detail).toContain('cargo --version failed')
  })

  it('renders statuses, remedies, counts, and one trailing newline', () => {
    const report = evaluateDoctor(manifest, environment({ locate: command => command === 'bwrap' ? null : `/tools/${command}` }))
    const rendered = renderDoctorReport(report)
    expect(rendered).toContain('[ok] node:')
    expect(rendered).toContain('[warning] bwrap:')
    expect(rendered).toContain('remedy:')
    expect(rendered).toContain(`doctor: ${report.checks.filter(check => check.status === 'ok').length} ok, ${report.checks.filter(check => check.status === 'warning').length} warning, 0 error\n`)
  })
})

describe('doctor PATH lookup', () => {
  it('finds executable files and ignores directories', () => {
    const root = temporaryDirectory()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const node = join(bin, 'node')
    writeFileSync(node, '#!/bin/sh\n')
    chmodSync(node, 0o755)
    expect(locateOnPath('node', bin, 'linux')).toBe(node)
    rmSync(node)
    mkdirSync(node)
    expect(locateOnPath('node', bin, 'linux')).toBeNull()
  })

  it('handles quoted Windows PATH entries and PATHEXT', () => {
    const root = temporaryDirectory()
    const command = join(root, 'pnpm.CMD')
    writeFileSync(command, '@echo off\n')
    expect(locateOnPath('pnpm', `"${root}";C:\\Windows\\System32`, 'win32', '.EXE;.CMD')).toBe(command)
  })

  it('quotes Windows shim paths and arguments for cmd.exe', () => {
    expect(windowsShimCommand('C:\\Users\\First Last\\pnpm.CMD', ['--version']))
      .toBe('""C:\\Users\\First Last\\pnpm.CMD" "--version""')
  })
})

describe('doctor manifest parsing', () => {
  it('rejects non-string engine and packageManager fields', () => {
    expect(() => parseDoctorManifest({ engines: { node: 24 } })).toThrow('engines.node must be a string')
    expect(() => parseDoctorManifest({ packageManager: 1 })).toThrow('packageManager must be a string')
  })
})
