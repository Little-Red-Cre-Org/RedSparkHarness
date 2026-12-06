/** Own-segment events choose the Rust turn controller or the historical TypeScript loop. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { parseSessionEvent } from '@redspark/rsh-session/event-validation'
import { KNOWN_SESSION_EVENT_TYPES, SessionSeq, type SessionEvent } from '@redspark/rsh-session/native'
import { RUST_TURN_UPSTREAM, nativeTurnExecutorRecord, openRustTurnController, openSelectedTurnController, readRustTurnCommand, rustTurnAddonPath } from '../src/turn-executor.ts'

function event(type: SessionEvent['type'], seq: number): SessionEvent {
  const data = type === 'native-turn/executor'
    ? { executor: 'rust-turn' as const, generation: 1 as const, upstream: RUST_TURN_UPSTREAM }
    : type === 'turn/start' ? { turn: 1 } : { turn: 1, step: 1 }
  return { type, seq: SessionSeq(seq), time: 1, data } as SessionEvent
}

it('uses Rust for a Session that has not started a turn', () => {
  expect(nativeTurnExecutorRecord([], 0)).toEqual({ executor: 'rust-turn', recorded: false })
})

it('keeps a started Session on the TypeScript loop when it has no executor fact', () => {
  expect(nativeTurnExecutorRecord([event('turn/start', 0)], 0)).toEqual({ executor: 'typescript', recorded: false })
  expect(nativeTurnExecutorRecord([event('step/start', 1)], 0)).toEqual({ executor: 'typescript', recorded: false })
  expect(nativeTurnExecutorRecord([event('assistant/message', 2)], 0)).toEqual({ executor: 'typescript', recorded: false })
})

it('ignores fork-inherited turn events and records a new Rust fact once', () => {
  expect(nativeTurnExecutorRecord([event('turn/start', 0), event('assistant/message', 1)], 2)).toEqual({
    executor: 'rust-turn', recorded: false,
  })
  expect(nativeTurnExecutorRecord([
    event('turn/start', 0), event('native-turn/executor', 2), event('turn/start', 3),
  ], 2)).toEqual({ executor: 'rust-turn', recorded: true })
})

it('rejects an unsupported executor fact', () => {
  const bad = { ...event('native-turn/executor', 0), data: { executor: 'rust-turn', generation: 2, upstream: RUST_TURN_UPSTREAM } } as unknown as SessionEvent
  expect(() => nativeTurnExecutorRecord([bad], 0)).toThrow(/not a supported generation/)
})

it('cold-restores the executor fact as a known v3 event and selects Rust', () => {
  expect(KNOWN_SESSION_EVENT_TYPES.has('native-turn/executor')).toBe(true)
  const wire = {
    type: 'native-turn/executor', seq: 0, time: 1,
    data: { executor: 'rust-turn', generation: 1, upstream: RUST_TURN_UPSTREAM },
  }
  const restored = parseSessionEvent(wire, 0)
  expect(restored).not.toHaveProperty('ignorable')
  expect(nativeTurnExecutorRecord([restored], 0)).toEqual({ executor: 'rust-turn', recorded: true })
})

it('still selects Rust when a stored executor fact carries ignorable', () => {
  const wire = {
    type: 'native-turn/executor', seq: 0, time: 1, ignorable: true,
    data: { executor: 'rust-turn', generation: 1, upstream: RUST_TURN_UPSTREAM },
  }
  const restored = parseSessionEvent(wire, 0)
  expect(nativeTurnExecutorRecord([restored], 0)).toEqual({ executor: 'rust-turn', recorded: true })
})

it('resolves the packaged addon for this platform without a parent or other-arch payload', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-addon-'))
  const platform = `${process.platform}-${process.arch}`
  const other = process.arch === 'arm64' ? 'x64' : 'arm64'
  const packageRoot = join(root, 'node_modules', '@redspark', 'rsh-native-headless')
  const packed = join(packageRoot, 'native', platform, 'turn-control.node')
  mkdirSync(join(packed, '..'), { recursive: true })
  writeFileSync(packed, 'packed')
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({
    name: '@redspark/rsh-native-headless',
    exports: { './package.json': './package.json' },
  }))
  const decoys = [
    join(root, 'native', platform, 'turn-control.node'),
    join(root, 'node_modules', '@redspark', 'native-turn-control', 'target', 'release', 'turn-control.node'),
    join(packageRoot, 'native', `${process.platform}-${other}`, 'turn-control.node'),
  ]
  for (const decoy of decoys) {
    mkdirSync(join(decoy, '..'), { recursive: true })
    writeFileSync(decoy, 'decoy')
  }
  mkdirSync(join(packageRoot, 'rust-turn-control', 'target', 'release'), { recursive: true })
  writeFileSync(join(packageRoot, 'rust-turn-control', 'Cargo.toml'), 'name = "rsh-native-turn-control"\n')
  writeFileSync(join(packageRoot, 'rust-turn-control', 'target', 'release', 'turn-control.node'), 'crate')
  const moduleUrl = pathToFileURL(join(packageRoot, 'lib', 'turn-executor.js')).href
  expect(rustTurnAddonPath(moduleUrl)).toBe(packed)
})

it('uses only the in-package host addon when the package checkout has no packed payload', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-source-'))
  const packageRoot = join(root, 'native-headless')
  const crate = join(packageRoot, 'rust-turn-control')
  const host = join(crate, 'target', 'release', 'turn-control.node')
  const other = join(crate, 'target', 'aarch64-unknown-linux-gnu', 'release', 'turn-control.node')
  mkdirSync(join(packageRoot, 'src'), { recursive: true })
  mkdirSync(join(host, '..'), { recursive: true })
  mkdirSync(join(other, '..'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: '@redspark/rsh-native-headless' }))
  writeFileSync(join(crate, 'Cargo.toml'), '[package]\nname = "rsh-native-turn-control"\n')
  writeFileSync(host, 'host')
  writeFileSync(other, 'other-arch')
  writeFileSync(join(root, 'turn-control.node'), 'parent')
  const moduleUrl = pathToFileURL(join(packageRoot, 'src', 'turn-executor.ts')).href
  expect(rustTurnAddonPath(moduleUrl)).toBe(host)
})

it('binds the Rust controller to the exact dispatch, drain, and camelCase command', () => {
  const controller = openRustTurnController(JSON.stringify({
    maxSteps: 4, streamMaxRetries: 0, autoCompactTokens: null, usageTokens: 0,
    contextWindow: null, previousContextWindow: null, modelDownshift: false, compactGeneration: 0,
  }))
  expect(readRustTurnCommand(controller.next(null)).op).toBe('admit')
  controller.next(JSON.stringify({ kind: 'admitted' }))
  controller.next(JSON.stringify({ kind: 'accepted' }))
  const dispatched = readRustTurnCommand(controller.next(JSON.stringify({
    kind: 'sampled', finish: 'tool-calls', usageTokens: 1,
    toolCalls: [
      { callId: 'a', name: 'read_file', parallel: false },
      { callId: 'b', name: 'read_file', parallel: true },
    ],
  })))
  expect(dispatched).toMatchObject({ op: 'execute-tool', callId: 'a', parallel: false })
  expect(JSON.parse(controller.next(JSON.stringify({ kind: 'cancelled' })))).toMatchObject({
    op: 'drain-dispatch', calls: [{ callId: 'a' }],
  })
  expect(readRustTurnCommand(controller.next(JSON.stringify({
    kind: 'tool-settled', callId: 'a', isError: true, concludesTurn: false,
  })))).toMatchObject({ op: 'done', reason: 'aborted', exitCode: 1, captureAnswer: false })
})

it('refuses a fresh or recorded Rust Session when this platform has no addon', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-missing-'))
  const packageRoot = join(root, 'native-headless')
  mkdirSync(join(packageRoot, 'src'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: '@redspark/rsh-native-headless' }))
  const moduleUrl = pathToFileURL(join(packageRoot, 'src', 'turn-executor.ts')).href
  const config = JSON.stringify({ maxSteps: 1, streamMaxRetries: 0, autoCompactTokens: null, usageTokens: 0,
    contextWindow: null, previousContextWindow: null, modelDownshift: false, compactGeneration: 0 })
  expect(() => openSelectedTurnController({ executor: 'rust-turn', recorded: false }, config, moduleUrl)).toThrow(/addon is not built/u)
  expect(() => openSelectedTurnController({ executor: 'rust-turn', recorded: true }, config, moduleUrl)).toThrow(/addon is not built/u)
  expect(openSelectedTurnController({ executor: 'typescript', recorded: false }, config, moduleUrl)).toBeUndefined()
})

it('opens the Rust controller for a fresh Session when the host addon is present', () => {
  const config = JSON.stringify({ maxSteps: 1, streamMaxRetries: 0, autoCompactTokens: null, usageTokens: 0,
    contextWindow: null, previousContextWindow: null, modelDownshift: false, compactGeneration: 0 })
  const controller = openSelectedTurnController({ executor: 'rust-turn', recorded: false }, config)
  if (controller === undefined) throw new Error('fresh Session selected the TypeScript loop')
  expect(readRustTurnCommand(controller.next(null)).op).toBe('admit')
})

it('prefers the manifest that contains the module over a parent install', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-lexical-'))
  const platform = `${process.platform}-${process.arch}`
  const real = join(root, 'packages', 'headless')
  const decoy = join(root, 'node_modules', '@redspark', 'rsh-native-headless')
  const packed = join(real, 'native', platform, 'turn-control.node')
  const moduleDir = join(real, 'nested', 'null-manifest', 'empty-manifest', 'other-manifest', 'bad-manifest', 'lib')
  mkdirSync(join(packed, '..'), { recursive: true })
  mkdirSync(join(decoy, 'native', platform), { recursive: true })
  mkdirSync(moduleDir, { recursive: true })
  writeFileSync(packed, 'lexical')
  writeFileSync(join(decoy, 'native', platform, 'turn-control.node'), 'decoy')
  writeFileSync(join(real, 'package.json'), JSON.stringify({ name: '@redspark/rsh-native-headless' }))
  writeFileSync(join(decoy, 'package.json'), JSON.stringify({
    name: '@redspark/rsh-native-headless',
    exports: { './package.json': './package.json' },
  }))
  writeFileSync(join(real, 'nested', 'package.json'), '{')
  writeFileSync(join(real, 'nested', 'null-manifest', 'package.json'), 'null')
  writeFileSync(join(real, 'nested', 'null-manifest', 'empty-manifest', 'package.json'), '{}')
  writeFileSync(join(real, 'nested', 'null-manifest', 'empty-manifest', 'other-manifest', 'package.json'), JSON.stringify({ name: 'other' }))
  writeFileSync(join(real, 'nested', 'null-manifest', 'empty-manifest', 'other-manifest', 'bad-manifest', 'package.json'), 'not-json')
  const moduleUrl = pathToFileURL(join(moduleDir, 'turn-executor.js')).href
  expect(rustTurnAddonPath(moduleUrl)).toBe(packed)
})

it('refuses a nearby install when no ancestor manifest owns the headless package', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-nearby-'))
  const platform = `${process.platform}-${process.arch}`
  const app = join(root, 'app')
  const packed = join(app, 'node_modules', '@redspark', 'rsh-native-headless', 'native', platform, 'turn-control.node')
  mkdirSync(join(app, 'src'), { recursive: true })
  mkdirSync(join(packed, '..'), { recursive: true })
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'scenario' }))
  writeFileSync(join(packed, '..', '..', 'package.json'), JSON.stringify({
    name: '@redspark/rsh-native-headless',
    exports: { './package.json': './package.json' },
  }))
  writeFileSync(packed, 'nearby')
  const moduleUrl = pathToFileURL(join(app, 'src', 'turn-executor.js')).href
  expect(() => rustTurnAddonPath(moduleUrl)).toThrow(/cannot resolve the headless package/u)
})

it('refuses a parent install that Node could resolve for a module outside the package', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-global-'))
  const platform = `${process.platform}-${process.arch}`
  const packed = join(root, 'node_modules', '@redspark', 'rsh-native-headless', 'native', platform, 'turn-control.node')
  const app = join(root, 'nested', 'app')
  mkdirSync(join(app, 'src'), { recursive: true })
  mkdirSync(join(packed, '..'), { recursive: true })
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'scenario' }))
  writeFileSync(join(packed, '..', '..', 'package.json'), JSON.stringify({
    name: '@redspark/rsh-native-headless',
    exports: { './package.json': './package.json' },
  }))
  writeFileSync(packed, 'global')
  const moduleUrl = pathToFileURL(join(app, 'src', 'turn-executor.js')).href
  expect(() => rustTurnAddonPath(moduleUrl)).toThrow(/cannot resolve the headless package/u)
})
