import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyNativePreset, deleteNativePreset, NATIVE_COMPOSITION_FILE, scanNativePresetFolders } from '../src/native-storage.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

describe('native preset discovery', () => {
  it('scans ready, legacy-only and invalid native preset folders synchronously', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-native-presets-'))
    roots.push(root)
    for (const id of ['ready', 'legacy-only', 'bad-json']) await mkdir(join(root, id))
    await writeFile(join(root, 'ready', 'preset.yml'), 'name: Ready preset\norder: 1\n')
    await writeFile(join(root, 'ready', NATIVE_COMPOSITION_FILE), JSON.stringify({
      formatVersion: 1,
      installations: [{ id: 'tools', plugin: '@redspark/rsh-native-tools', config: {} }],
    }))
    await writeFile(join(root, 'legacy-only', 'agent.cordis.yml'), '[]\n')
    await writeFile(join(root, 'bad-json', NATIVE_COMPOSITION_FILE), '{bad json with private content')

    const found = scanNativePresetFolders([{ path: root, trust: 'user' }])

    expect(found.map(folder => folder.id)).toEqual(['ready', 'bad-json', 'legacy-only'])
    expect(found[0]).toMatchObject({ id: 'ready', name: 'Ready preset', trust: 'user', status: 'ready',
      installations: [{ id: 'tools', plugin: '@redspark/rsh-native-tools', config: {} }] })
    expect(found.find(folder => folder.id === 'legacy-only')?.status).toBe('needs-migration')
    expect(found.find(folder => folder.id === 'bad-json')).toMatchObject({ status: 'invalid',
      problem: 'agent.native.json is not valid JSON' })
    expect(JSON.stringify(found)).not.toContain('private content')
  })
})

it('keeps the selected system preset ahead of duplicate user folders and owns native user copies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsh-native-preset-copy-'))
  roots.push(root)
  const system = join(root, 'system')
  const user = join(root, 'user')
  const rootsToScan = [{ path: system, trust: 'system' }, { path: user, trust: 'user' }] as const
  const config = JSON.stringify({ formatVersion: 1, installations: [{ id: 'one', plugin: '@redspark/rsh-native-tools' }] })
  await mkdir(join(system, 'standard'), { recursive: true })
  await mkdir(join(user, 'standard'), { recursive: true })
  await writeFile(join(system, 'standard', NATIVE_COMPOSITION_FILE), config)
  await writeFile(join(user, 'standard', NATIVE_COMPOSITION_FILE), 'invalid alternate copy')
  expect(scanNativePresetFolders(rootsToScan)).toMatchObject([{ id: 'standard', trust: 'system', status: 'ready' }])
  await expect(deleteNativePreset(rootsToScan, 'standard')).rejects.toMatchObject({ code: 'agent-preset/read-only' })
  await expect(copyNativePreset(rootsToScan, 'standard', '../escape')).rejects.toMatchObject({ code: 'agent-preset/invalid' })
  await copyNativePreset(rootsToScan, 'standard', 'experiment', 'Personal preset')
  expect(await readFile(join(user, 'experiment', NATIVE_COMPOSITION_FILE), 'utf8')).toBe(config)
  expect(scanNativePresetFolders(rootsToScan)).toContainEqual(expect.objectContaining({
    id: 'experiment', name: 'Personal preset', trust: 'user', status: 'ready',
  }))
  await expect(copyNativePreset(rootsToScan, 'standard', 'experiment')).rejects.toThrow(/already exists/)
  await deleteNativePreset(rootsToScan, 'experiment')
  expect(scanNativePresetFolders(rootsToScan).map(row => row.id)).toEqual(['standard'])
})
