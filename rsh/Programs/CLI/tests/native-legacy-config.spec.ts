import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { createLaunchEnvironmentSnapshot } from '@redspark/rsh-launch-environment/native'
import { shippedNativeProfileClientComposition, shippedNativeProfileComposition } from '../src/native-profile-template.ts'
import { migrateNativeLegacyConfig } from '../src/native-legacy-config.ts'
import type { NativeProfileConfig, NativeProfileInstallation } from '../src/native-profile-config.ts'

async function nativeWebProfile() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-native-legacy-config-'))
  const directory = join(home, 'profiles', 'native-web')
  await mkdir(directory, { recursive: true })
  const presetDirectory = join(home, '.agent-presets', 'compact')
  await mkdir(presetDirectory, { recursive: true })
  await writeFile(join(presetDirectory, 'agent.native.json'), '{"formatVersion":1,"installations":[]}\n')
  const profile = shippedNativeProfileComposition(home, 'native-web')
  const client = shippedNativeProfileClientComposition('native-web').map(({ plugin }) => ({
    id: plugin.split('/').at(-1) ?? plugin,
    plugin,
  }))
  await writeFile(join(directory, 'rsh.profile.json'), `${JSON.stringify(profile, null, 2)}\n`)
  await writeFile(join(directory, 'rsh.client.json'), `${JSON.stringify({ formatVersion: 1, installations: client }, null, 2)}\n`)
  return { home, directory, profile }
}

const emptyEnvironment = createLaunchEnvironmentSnapshot([{ source: 'process', values: {} }])
const installAnchor = fileURLToPath(import.meta.url)

it('migrates recognized settings into native profile and Client installations without editing settings.yaml', async () => {
  const { home, directory, profile } = await nativeWebProfile()
  const settingsPath = join(home, 'settings.yaml')
  const settingsText = 'agent-presets:\n  default: compact\npermission:\n  defaultPreset: read-only\nlocale:\n  preference: zh\nui-theme:\n  preference: dark\n'
  await writeFile(settingsPath, settingsText)
  const profilePath = join(directory, 'rsh.profile.json')
  const presetRow = profile.installations.find(row => row.id === 'agent-presets')!
  const storedProfile = {
    ...profile,
    installations: profile.installations.map((row) => {
      const key = row.id === presetRow.id ? 'default'
        : row.plugin === '@redspark/rsh-native-sandbox-policy' ? 'mode' : undefined
      if (key === undefined) return row
      const config = Object.fromEntries(Object.entries(row.config as Record<string, unknown>).filter(([name]) => name !== key))
      return { ...row, ...(row.id === presetRow.id ? { disabled: true } : {}), config }
    })
      .concat({ ...presetRow, id: 'agent-presets-secondary', config: { default: 'operator' } }),
  }
  const effectiveProfile = {
    ...storedProfile,
    installations: storedProfile.installations.map(row => row.id === presetRow.id
      ? { ...row, disabled: false } : row.id === 'agent-presets-secondary' ? { ...row, disabled: true } : row),
  }
  await writeFile(profilePath, `${JSON.stringify(storedProfile, null, 2)}\n`)
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    await migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: effectiveProfile, patchFiles: [], environment: emptyEnvironment })
    const migrated = JSON.parse(await readFile(profilePath, 'utf8')) as typeof profile
    const clientPath = join(directory, 'rsh.client.json')
    const client = JSON.parse(await readFile(clientPath, 'utf8')) as {
      installations: { id: string; plugin: string; config?: Record<string, unknown> }[]
    }
    expect(migrated.installations.find(row => row.id === 'agent-presets')?.config)
      .toMatchObject({ default: 'compact' })
    expect(migrated.installations.find(row => row.id === 'agent-presets-secondary')?.config)
      .toMatchObject({ default: 'operator' })
    expect(migrated.installations.find(row => row.plugin === '@redspark/rsh-native-sandbox-policy')?.config)
      .toMatchObject({ mode: 'read-only' })
    expect(migrated.installations.find(row => row.plugin === '@redspark/rsh-native-approval')?.config)
      .toMatchObject({ policy: 'ask' })
    expect(client.installations.find(row => row.plugin === '@redspark/rsh-client-locale')?.config)
      .toMatchObject({ locale: 'zh' })
    expect(client.installations.find(row => row.plugin === '@redspark/rsh-client-ui-theme')?.config)
      .toMatchObject({ preference: 'dark' })
    expect(await readFile(settingsPath, 'utf8')).toBe(settingsText)
    const report = stderr.mock.calls.flat().join('')
    expect(report).toContain('permission.defaultPreset="read-only" to ')
    expect(report).toContain('installations[approval].config.policy="ask"')
    expect(report).toContain('rsh/Docs/native-config-migration.md')

    const withoutPresetDefault = {
      ...migrated,
      installations: migrated.installations.map((row) => {
        if (row.id !== 'agent-presets') return row
        const config = { ...(row.config as Record<string, unknown>) }
        delete config.default
        return { ...row, config }
      }),
    }
    const effectiveWithoutDefault = {
      ...withoutPresetDefault,
      installations: withoutPresetDefault.installations.map(row => row.id === 'agent-presets'
        ? { ...row, disabled: false } : row.id === 'agent-presets-secondary' ? { ...row, disabled: true } : row),
    }
    await writeFile(profilePath, `${JSON.stringify(withoutPresetDefault, null, 2)}\n`)
    const clientWithoutLocale = {
      ...client,
      installations: client.installations.map(row => row.plugin === '@redspark/rsh-client-locale'
        ? { id: row.id, plugin: row.plugin } : row),
    }
    await writeFile(clientPath, `${JSON.stringify(clientWithoutLocale, null, 2)}\n`)
    await writeFile(settingsPath, 'agent-presets:\n  default: standard\nlocale:\n  preference: system\n')
    await migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home,
      profile: effectiveWithoutDefault, patchFiles: [], environment: emptyEnvironment })
    const standingPresetFile = await readFile(profilePath, 'utf8')
    const standingProfile = JSON.parse(standingPresetFile) as typeof profile
    expect(standingProfile.installations.find(row => row.id === 'agent-presets')?.config)
      .toMatchObject({ default: 'standard' })
    const effectiveStandingProfile = {
      ...standingProfile,
      installations: standingProfile.installations.map(row => row.id === 'agent-presets'
        ? { ...row, disabled: false } : row.id === 'agent-presets-secondary' ? { ...row, disabled: true } : row),
    }
    await migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home,
      profile: effectiveStandingProfile, patchFiles: [], environment: emptyEnvironment })
    expect(await readFile(profilePath, 'utf8')).toBe(standingPresetFile)
    expect(JSON.parse(await readFile(clientPath, 'utf8'))).toEqual(clientWithoutLocale)
  } finally {
    stderr.mockRestore()
    await rm(home, { recursive: true, force: true })
  }
})

it('rejects persisted migration conflicts, including shipped defaults and system locale', async () => {
  const { home, directory, profile } = await nativeWebProfile()
  const settingsPath = join(home, 'settings.yaml')
  const settingsText = 'agent-presets:\n  default: compact\n'
  await writeFile(settingsPath, settingsText)
  const profilePath = join(directory, 'rsh.profile.json')
  const conflicting = {
    ...profile,
    installations: profile.installations.map(row => row.plugin === '@redspark/rsh-agent-presets'
      ? { ...row, config: { default: 'operator' } } : row),
  }
  await writeFile(profilePath, `${JSON.stringify(conflicting, null, 2)}\n`)
  try {
    await expect(migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: conflicting,
      patchFiles: [], environment: emptyEnvironment }))
      .rejects.toThrow(`${settingsPath} agent-presets.default="compact" conflicts with ${profilePath} installations[agent-presets].config.default="operator"`)
    const patchedToLegacy = {
      ...conflicting,
      installations: conflicting.installations.map(row => row.plugin === '@redspark/rsh-agent-presets'
        ? { ...row, config: { default: 'compact' } } : row),
    }
    await expect(migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: patchedToLegacy,
      patchFiles: [], environment: emptyEnvironment }))
      .rejects.toThrow('migration conflict:')
    expect(JSON.parse(await readFile(profilePath, 'utf8'))).toEqual(conflicting)
    expect(await readFile(settingsPath, 'utf8')).toBe(settingsText)

    const shippedDefault = profile.installations.find(row => row.id === 'agent-presets')!.config as { default: string }
    const templateValue = {
      ...profile,
      installations: profile.installations.map(row => row.id === 'agent-presets'
        ? { ...row, config: { default: shippedDefault.default } } : row),
    }
    await writeFile(profilePath, `${JSON.stringify(templateValue, null, 2)}\n`)
    await expect(migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: templateValue,
      patchFiles: [], environment: emptyEnvironment }))
      .rejects.toThrow(`${settingsPath} agent-presets.default="compact" conflicts with ${profilePath} installations[agent-presets].config.default="standard"`)

    const clientPath = join(directory, 'rsh.client.json')
    const client = JSON.parse(await readFile(clientPath, 'utf8')) as {
      installations: { id: string; plugin: string; config?: Record<string, unknown> }[]
    }
    const clientWithLocale = {
      ...client,
      installations: client.installations.map(row => row.plugin === '@redspark/rsh-client-locale'
        ? { ...row, config: { locale: 'zh' } } : row),
    }
    await writeFile(clientPath, `${JSON.stringify(clientWithLocale, null, 2)}\n`)
    const localeSettings = 'locale:\n  preference: system\n'
    await writeFile(settingsPath, localeSettings)
    await expect(migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile,
      patchFiles: [], environment: emptyEnvironment }))
      .rejects.toThrow(`${settingsPath} locale.preference="system" conflicts with ${clientPath} installations[rsh-client-locale].config.locale="zh"`)
    expect(JSON.parse(await readFile(clientPath, 'utf8'))).toEqual(clientWithLocale)
    expect(await readFile(settingsPath, 'utf8')).toBe(localeSettings)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('rejects a legacy process environment variable only when its native surface is installed', async () => {
  const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { RSH_PERMISSION_MODE: 'danger-full-access' } }])
  await expect(migrateNativeLegacyConfig({
    profileName: 'native-headless', installAnchor, home: tmpdir(),
    profile: { formatVersion: 1, scopes: [{ id: 'root' }], installations: [
      { id: 'policy', plugin: '@redspark/rsh-native-sandbox-policy', scope: 'root' },
    ] },
    patchFiles: [],
    environment,
  })).rejects.toThrow('RSH_PERMISSION_MODE is not supported')

  const { home, profile } = await nativeWebProfile()
  try {
    const presetPath = join(home, '.agent-presets', 'compact', 'agent.native.json')
    await writeFile(presetPath, JSON.stringify({ formatVersion: 1, installations: [
      { id: 'model', plugin: '@redspark/rsh-llm-pi-ai' },
    ] }))
    const contextEnvironment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { RSH_CONTEXT_WINDOW: '32000' } }])
    await expect(migrateNativeLegacyConfig({
      profileName: 'native-web', installAnchor, home, profile, patchFiles: [], environment: contextEnvironment,
    })).rejects.toThrow('RSH_CONTEXT_WINDOW is not supported')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps a synthesized headless preset default with the settings provider', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-virtual-presets-'))
  const directory = join(home, 'profiles', 'headless')
  await mkdir(directory, { recursive: true })
  const settingsPath = join(home, 'settings.yaml')
  const profile = {
    formatVersion: 1 as const,
    scopes: [{ id: 'root' }],
    installations: [
      { id: 'app', plugin: '@redspark/rsh-native-headless', scope: 'root' },
      { id: 'agents', plugin: '@redspark/rsh-native-agent', scope: 'root' },
      { id: 'tools', plugin: '@redspark/rsh-native-tools', scope: 'root' },
      { id: 'prompt', plugin: '@redspark/rsh-native-prompt', scope: 'root' },
      { id: 'skills', plugin: '@redspark/rsh-skill', scope: 'root' },
      { id: 'fs', plugin: '@redspark/rsh-fs-sandbox', scope: 'root' },
      { id: 'subprocess', plugin: '@redspark/rsh-subprocess-local', scope: 'root' },
      { id: 'sandbox-policy', plugin: '@redspark/rsh-native-sandbox-policy', scope: 'root' },
      { id: 'code-runtime', plugin: '@redspark/rsh-code-runtime-process-sandbox', scope: 'root' },
      { id: 'settings', plugin: '@redspark/rsh-settings-file', scope: 'root', config: { path: settingsPath } },
    ],
  }
  const profilePath = join(directory, 'rsh.profile.json')
  const original = `${JSON.stringify(profile, null, 2)}\n`
  await writeFile(profilePath, original)
  try {
    for (const preset of ['minimal', 'standard']) {
      const settingsText = `agent-presets:\n  default: ${preset}\n`
      await writeFile(settingsPath, settingsText)
      await migrateNativeLegacyConfig({ profileName: 'headless', installAnchor, home, profile, patchFiles: [], environment: emptyEnvironment })
      expect(await readFile(profilePath, 'utf8')).toBe(original)
      expect(await readFile(settingsPath, 'utf8')).toBe(settingsText)
    }
    const missing = 'agent-presets:\n  default: missing-custom\n'
    await writeFile(settingsPath, missing)
    await expect(migrateNativeLegacyConfig({ profileName: 'headless', installAnchor, home, profile, patchFiles: [], environment: emptyEnvironment }))
      .rejects.toThrow('missing-custom')
    expect(await readFile(profilePath, 'utf8')).toBe(original)
    expect(await readFile(settingsPath, 'utf8')).toBe(missing)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('treats a retired patch default as standard and keeps a custom override in conflict', async () => {
  const { home, directory, profile } = await nativeWebProfile()
  const profilePath = join(directory, 'rsh.profile.json')
  const settingsPath = join(home, 'settings.yaml')
  const stored = `${JSON.stringify(profile, null, 2)}\n`
  await writeFile(profilePath, stored)
  const withDefault = (value: string) => ({
    ...profile,
    installations: profile.installations.map(row => row.id === 'agent-presets'
      ? { ...row, config: { ...(row.config as Record<string, unknown>), default: value } } : row),
  })
  try {
    const retiredPatch = join(home, 'retired.patch.json')
    await writeFile(retiredPatch, `${JSON.stringify({ formatVersion: 1, installations: [{ id: 'agent-presets', config: { default: 'ptc' } }] }, null, 2)}\n`)
    await migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: withDefault('ptc'),
      patchFiles: [retiredPatch], environment: emptyEnvironment })
    expect(await readFile(profilePath, 'utf8')).toBe(stored)

    const customPatch = join(home, 'custom.patch.json')
    await writeFile(customPatch, `${JSON.stringify({ formatVersion: 1, installations: [{ id: 'agent-presets', config: { default: 'operator' } }] }, null, 2)}\n`)
    await migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: withDefault('operator'),
      patchFiles: [customPatch], environment: emptyEnvironment })
    expect(await readFile(profilePath, 'utf8')).toBe(stored)

    await writeFile(settingsPath, 'agent-presets:\n  default: compact\n')
    await expect(migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: withDefault('operator'),
      patchFiles: [customPatch], environment: emptyEnvironment }))
      .rejects.toThrow('migration conflict:')
    expect(await readFile(profilePath, 'utf8')).toBe(stored)

    const retiredFile = withDefault('minimal')
    const retiredText = `${JSON.stringify(retiredFile, null, 2)}\n`
    await writeFile(profilePath, retiredText)
    await writeFile(settingsPath, '{}\n')
    await migrateNativeLegacyConfig({ profileName: 'native-web', installAnchor, home, profile: retiredFile,
      patchFiles: [], environment: emptyEnvironment })
    const migrated = JSON.parse(await readFile(profilePath, 'utf8')) as typeof profile
    expect(migrated.installations.find(row => row.id === 'agent-presets')?.config).toMatchObject({ default: 'standard' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('does not write a patch-inserted preset row and keeps a custom overlay over a stored retired default', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-overlay-presets-'))
  const directory = join(home, 'profiles', 'headless')
  await mkdir(directory, { recursive: true })
  const settingsPath = join(home, 'settings.yaml')
  const profilePath = join(directory, 'rsh.profile.json')
  const baseInstallations: NativeProfileInstallation[] = [
    { id: 'app', plugin: '@redspark/rsh-native-headless', scope: 'root' },
    { id: 'agents', plugin: '@redspark/rsh-native-agent', scope: 'root' },
    { id: 'tools', plugin: '@redspark/rsh-native-tools', scope: 'root' },
    { id: 'prompt', plugin: '@redspark/rsh-native-prompt', scope: 'root' },
    { id: 'skills', plugin: '@redspark/rsh-skill', scope: 'root' },
    { id: 'fs', plugin: '@redspark/rsh-fs-sandbox', scope: 'root' },
    { id: 'subprocess', plugin: '@redspark/rsh-subprocess-local', scope: 'root' },
    { id: 'sandbox-policy', plugin: '@redspark/rsh-native-sandbox-policy', scope: 'root' },
    { id: 'code-runtime', plugin: '@redspark/rsh-code-runtime-process-sandbox', scope: 'root' },
    { id: 'settings', plugin: '@redspark/rsh-settings-file', scope: 'root', config: { path: settingsPath } },
  ]
  const registry = (defaultId: string): NativeProfileInstallation => ({
    id: 'agent-presets', plugin: '@redspark/rsh-agent-presets', scope: 'root', config: { default: defaultId },
  })
  const document = (installations: readonly NativeProfileInstallation[]): NativeProfileConfig => ({
    formatVersion: 1, scopes: [{ id: 'root' }], installations,
  })
  try {
    const stored = document(baseInstallations)
    const storedText = `${JSON.stringify(stored, null, 2)}\n`
    const retiredPatch = join(home, 'retired.patch.json')
    await writeFile(retiredPatch, `${JSON.stringify({ formatVersion: 1, installations: [registry('ptc')] }, null, 2)}\n`)
    await writeFile(profilePath, storedText)
    await writeFile(settingsPath, '{}\n')
    await migrateNativeLegacyConfig({
      profileName: 'headless', installAnchor, home, profile: document([...baseInstallations, registry('ptc')]),
      patchFiles: [retiredPatch], environment: emptyEnvironment,
    })
    expect(await readFile(profilePath, 'utf8')).toBe(storedText)

    const standardPatch = join(home, 'standard.patch.json')
    await writeFile(standardPatch, `${JSON.stringify({ formatVersion: 1, installations: [registry('standard')] }, null, 2)}\n`)
    await writeFile(settingsPath, 'agent-presets:\n  default: standard\n')
    await migrateNativeLegacyConfig({
      profileName: 'headless', installAnchor, home, profile: document([...baseInstallations, registry('standard')]),
      patchFiles: [standardPatch], environment: emptyEnvironment,
    })
    expect(await readFile(profilePath, 'utf8')).toBe(storedText)
    expect(await readFile(settingsPath, 'utf8')).toBe('agent-presets:\n  default: standard\n')

    const saved = document([...baseInstallations, registry('ptc')])
    const savedText = `${JSON.stringify(saved, null, 2)}\n`
    const customPatch = join(home, 'custom.patch.json')
    await writeFile(customPatch, `${JSON.stringify({ formatVersion: 1, installations: [{ id: 'agent-presets', config: { default: 'audit-custom' } }] }, null, 2)}\n`)
    await writeFile(profilePath, savedText)
    await writeFile(settingsPath, '{}\n')
    await migrateNativeLegacyConfig({
      profileName: 'headless', installAnchor, home, profile: document([...baseInstallations, registry('audit-custom')]),
      patchFiles: [customPatch], environment: emptyEnvironment,
    })
    expect(await readFile(profilePath, 'utf8')).toBe(savedText)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
