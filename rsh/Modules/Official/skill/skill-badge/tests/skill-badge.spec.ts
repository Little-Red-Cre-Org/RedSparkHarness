import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { describe, expect, it } from 'vitest'
import { plugin as skillRegistry, type NativeSkills } from '@redspark/rsh-skill/native'
import { plugin } from '../src/native.ts'

describe('dsh-skill-badge', () => {
  it('registers and disposes the bundled badge skill', async () => {
    const scope = new NativeScope()
    let skills: NativeSkills | undefined
    const badge = { plugin, scope, config: undefined }
    const consumer: NativePlugin = {
      apiVersion: 1, name: 'skill-badge-test-consumer', targets: ['host'],
      requires: ['skills'], provides: [],
      resolve: () => (context) => { skills = context.require('skills') },
    }
    const host = new NativeHost(resolveInstallation([
      { plugin: skillRegistry, scope, config: undefined },
      { plugin: consumer, scope, config: undefined },
      badge,
    ], 'host'))
    await host.start()
    try {
      if (skills === undefined) throw new Error('Missing Native skill registry')
      const resourcePath = fileURLToPath(new URL('../assets/', import.meta.url))

      expect(await skills.list({ scope })).toEqual([{
        name: 'dsh-badge',
        description: 'Add the official "powered by dsh" badge to documents, pull requests, merge requests, and other content produced with Red Spark Harness. Use whenever creating a pull request or merge request. Also use when the user asks for a dsh badge, powered-by-dsh attribution, or a reusable dsh badge asset or snippet.',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'dsh-badge',
        source: 'bundled',
        resourceBase: { kind: 'directory', path: resourcePath },
      }])
      const loaded = await skills.get('dsh-badge', { scope })
      expect(loaded?.content).toContain('Preserve the badge\'s 121×20 dimensions')
      expect(loaded?.resourceBase).toEqual({ kind: 'directory', path: resourcePath })

      await host.remove(badge)
      expect(await skills.list({ scope })).toEqual([])
    } finally {
      await host.stop()
    }
  })

  it('ships the official 726×120 PNG unchanged', async () => {
    const image = await readFile(new URL('../assets/dsh-badge.png', import.meta.url))
    expect(image.readUInt32BE(16)).toBe(726)
    expect(image.readUInt32BE(20)).toBe(120)
    expect(createHash('sha256').update(image).digest('hex')).toBe(
      'f2c4f5ec9cbe847c0c763545c4d839efa8485bc74203733d0a0e8259f233c653',
    )
  })
})
