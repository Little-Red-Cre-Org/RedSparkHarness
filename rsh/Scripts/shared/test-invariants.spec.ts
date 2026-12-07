import { expect, it } from 'vitest'
import type { NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import { packageInvariantOwners } from './package-invariants.ts'

interface InvariantCompanion {
  readonly default?: unknown
  registerInvariant(invariants: NativeInvariantRegistry): Promise<() => Promise<void>>
}

declare global {
  interface ImportMeta {
    /** Lazy module loading for this test application. */
    glob<Module>(patterns: string[]): Record<string, () => Promise<Module>>
  }
}

it('registers every published Native invariant under its owning package name', async () => {
  const modules = import.meta.glob<InvariantCompanion>([
    '../../Core/**/src/invariant.ts',
    '../../Engine/**/src/invariant.ts',
    '../../Modules/**/src/invariant.ts',
    '../../Programs/**/src/invariant.ts',
    '../../Tests/**/src/invariant.ts',
  ])
  const owners = new Map(packageInvariantOwners(process.cwd()).map(owner => [owner.sourcePath, owner.packageName]))
  const registrations = new Map<string, string>()
  for (const [relative, load] of Object.entries(modules)) {
    const path = `rsh/${relative.slice(6)}`
    const companion = await load()
    expect(companion.default, path).toBeUndefined()
    await companion.registerInvariant({
      async register(packageName, installer) {
        expect(typeof installer).toBe('function')
        registrations.set(path, packageName)
        return async () => {}
      },
    })
  }
  expect(registrations).toEqual(owners)
})
