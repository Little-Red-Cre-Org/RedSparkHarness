/** Cargo's reported cdylib is the turn-controller payload, never a side-car `.node`. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { assertTurnControlPayload, stageTurnControl, turnControlBinaryPlatform, turnControlBlockedRename, turnControlCargoArguments, turnControlCdylib, turnControlPlatformId } from '../build.ts'

function artifact(filenames: readonly string[]): string {
  return JSON.stringify({
    reason: 'compiler-artifact',
    target: { name: 'rsh_native_turn_control', kind: ['cdylib', 'rlib'] },
    filenames,
  })
}

it('copies the cdylib Cargo listed and ignores a sibling .node or rlib', () => {
  const stdout = [
    artifact([
      '/work/target/release/turn-control.node',
      '/work/target/release/librsh_native_turn_control.rlib',
      '/work/target/release/librsh_native_turn_control.so',
    ]),
    artifact(['/work/target/release/librsh_native_turn_control.dylib']),
  ].join('\n')
  expect(turnControlCdylib(stdout)).toBe('/work/target/release/librsh_native_turn_control.dylib')
})

it('rejects Cargo output that never named the controller cdylib', () => {
  const stdout = artifact(['/work/target/release/turn-control.node', '/work/target/release/librsh_native_turn_control.rlib'])
  expect(() => turnControlCdylib(stdout)).toThrow(/cdylib was not produced/)
})

it('passes Cargo --target for every explicit Desktop pair, including this Node process', () => {
  expect(turnControlPlatformId('darwin', 'x64')).toBe('darwin-x64')
  expect(turnControlCargoArguments('/crate/Cargo.toml', 'darwin-x64', true)).toEqual([
    'build', '--locked', '--release', '--message-format=json', '--manifest-path', '/crate/Cargo.toml',
    '--target', 'x86_64-apple-darwin',
  ])
  expect(turnControlCargoArguments('/crate/Cargo.toml', 'linux-x64', true)).toEqual([
    'build', '--locked', '--release', '--message-format=json', '--manifest-path', '/crate/Cargo.toml',
    '--target', 'x86_64-unknown-linux-gnu',
  ])
  expect(turnControlCargoArguments('/crate/Cargo.toml', 'linux-x64', false)).toEqual([
    'build', '--locked', '--release', '--message-format=json', '--manifest-path', '/crate/Cargo.toml',
  ])
  expect(() => turnControlPlatformId('darwin', 'ppc64')).toThrow(/no payload/u)
})

it('keeps a verified host payload when replacement is optional and reports a locked release file', () => {
  expect(turnControlBlockedRename('EPERM', true, true, 'optional')).toBe('accept-existing')
  expect(turnControlBlockedRename('EEXIST', true, true, 'optional')).toBe('accept-existing')
  expect(turnControlBlockedRename('EBUSY', true, true, 'required')).toBe('locked')
  expect(turnControlBlockedRename('EACCES', true, false, 'optional')).toBe('locked')
  expect(turnControlBlockedRename('EPERM', false, true, 'optional')).toBe('unrelated')
  expect(turnControlBlockedRename('EXDEV', true, true, 'required')).toBe('unrelated')
  expect(turnControlBlockedRename(undefined, true, true, 'optional')).toBe('unrelated')
})

it('reads the staged host addon as this platform', () => {
  const hostAddon = join(import.meta.dirname, '../../Engine/core/native-headless/native', `${process.platform}-${process.arch}`, 'turn-control.node')
  expect(turnControlBinaryPlatform(readFileSync(hostAddon))).toBe(`${process.platform}-${process.arch}`)
})

it('publishes a matching override and refuses a different architecture before replacing the destination', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-stage-'))
  const crate = join(root, 'rsh/Engine/core/native-headless/rust-turn-control')
  mkdirSync(crate, { recursive: true })
  writeFileSync(join(crate, 'LICENSE'), 'Apache-2.0')
  writeFileSync(join(crate, 'NOTICE'), 'OpenAI')
  const hostAddon = join(import.meta.dirname, '../../Engine/core/native-headless/native', `${process.platform}-${process.arch}`, 'turn-control.node')
  stageTurnControl(root, { RSH_TURN_CONTROL_NODE: hostAddon })
  const destination = join(root, 'rsh/Engine/core/native-headless/native', `${process.platform}-${process.arch}`, 'turn-control.node')
  expect(turnControlBinaryPlatform(readFileSync(destination))).toBe(`${process.platform}-${process.arch}`)
  expect(readFileSync(join(root, 'rsh/Engine/core/native-headless/native/LICENSE'), 'utf8')).toBe('Apache-2.0')
  expect(readdirSync(join(destination, '..')).filter(name => name.includes('.tmp'))).toEqual([])
  const macho = Buffer.alloc(16)
  macho.writeUInt32LE(0xfeedfacf, 0)
  macho.writeUInt32LE(0x0100000c, 4)
  const override = join(root, 'wrong.node')
  writeFileSync(override, macho)
  const before = readFileSync(destination)
  expect(() => {
    stageTurnControl(root, {
      RSH_TURN_CONTROL_NODE: override,
      RSH_TURN_CONTROL_PLATFORM: 'linux',
      RSH_TURN_CONTROL_ARCH: 'x64',
    })
  }).toThrow(/darwin-arm64, expected linux-x64/u)
  expect(readFileSync(destination)).toEqual(before)
  expect(existsSync(join(root, 'rsh/Engine/core/native-headless/native/linux-x64/turn-control.node'))).toBe(process.platform === 'linux' && process.arch === 'x64')
})

it('identifies a single-architecture payload and rejects a fat or mismatched file', () => {
  const elf = Buffer.alloc(64)
  elf.writeUInt32LE(0x464c457f, 0)
  elf[4] = 2
  elf[5] = 1
  elf.writeUInt16LE(62, 18)
  expect(turnControlBinaryPlatform(elf)).toBe('linux-x64')
  elf.writeUInt16LE(183, 18)
  expect(turnControlBinaryPlatform(elf)).toBe('linux-arm64')
  const macho = Buffer.alloc(16)
  macho.writeUInt32LE(0xfeedfacf, 0)
  macho.writeUInt32LE(0x01000007, 4)
  expect(turnControlBinaryPlatform(macho)).toBe('darwin-x64')
  macho.writeUInt32LE(0x0100000c, 4)
  expect(turnControlBinaryPlatform(macho)).toBe('darwin-arm64')
  const pe = Buffer.alloc(0x90)
  pe[0] = 0x4d
  pe[1] = 0x5a
  pe.writeUInt32LE(0x80, 0x3c)
  pe.write('PE\0\0', 0x80)
  pe.writeUInt16LE(0x8664, 0x84)
  expect(turnControlBinaryPlatform(pe)).toBe('win32-x64')
  const fat = Buffer.alloc(8)
  fat.writeUInt32BE(0xcafebabe, 0)
  expect(() => turnControlBinaryPlatform(fat)).toThrow(/one architecture/u)
  expect(() => turnControlBinaryPlatform(Buffer.from('nope'))).toThrow(/unrecognized/u)
  const root = mkdtempSync(join(tmpdir(), 'rsh-turn-payload-'))
  const file = join(root, 'turn-control.node')
  writeFileSync(file, macho)
  expect(() => { assertTurnControlPayload(file, 'darwin-arm64') }).not.toThrow()
  expect(() => { assertTurnControlPayload(file, 'darwin-x64') }).toThrow(/darwin-arm64, expected darwin-x64/u)
  expect(() => { assertTurnControlPayload(join(root, 'missing.node'), 'linux-x64') }).toThrow(/linux-x64 is missing/u)
})
