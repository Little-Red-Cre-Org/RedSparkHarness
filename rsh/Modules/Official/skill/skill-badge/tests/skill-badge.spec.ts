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
        description: 'Add the official "powered by RSH" badge to documents, pull requests, merge requests, and other content produced with RedSpark Harness. Use whenever creating a pull request or merge request. Also use when the user asks for an RSH badge, powered-by-RSH attribution, or a reusable RSH badge asset or snippet.',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'dsh-badge',
        source: 'bundled',
        resourceBase: { kind: 'directory', path: resourcePath },
      }])
      const loaded = await skills.get('dsh-badge', { scope })
      expect(loaded?.content).toContain('Preserve the badge\'s 121×20 dimensions')
      expect(loaded?.content).toContain('[![powered by RSH](https://img.shields.io/badge/powered_by-RSH-CE2441?style=flat-square)](https://github.com/Little-Red-Cre-Org/RedSparkHarness)')
      expect(loaded?.resourceBase).toEqual({ kind: 'directory', path: resourcePath })

      await host.remove(badge)
      expect(await skills.list({ scope })).toEqual([])
    } finally {
      await host.stop()
    }
  })

  it('ships the official 726×120 RSH badge PNG', async () => {
    const image = await readFile(new URL('../assets/dsh-badge.png', import.meta.url))
    expect(image.readUInt32BE(16)).toBe(726)
    expect(image.readUInt32BE(20)).toBe(120)
    expect(createHash('sha256').update(image).digest('hex')).toBe(
      'e57421b24529c4a8e99076c3954f78703f99a0e6391c61fab0d99938fa729252',
    )
  })
})
