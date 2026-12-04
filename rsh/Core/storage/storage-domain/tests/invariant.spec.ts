import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { InvariantError } from '@redspark/rsh-invariants'
import { defineDomain, domainTable, type DomainChanged } from '../src/native.ts'
import { startMemoryDomain } from './helpers/native-domain.ts'

const itemSchema = z.object({ n: z.number() })
type Item = z.infer<typeof itemSchema>

const spec = defineDomain({
  name: 'inv',
  version: 1,
  global: { schema: itemSchema, initial: { n: 0 } },
  tables: { rows: domainTable<string, Item>(itemSchema) },
})

const disposers: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(disposers.splice(0).map(dispose => dispose())) })

async function setup() {
  const state = await startMemoryDomain()
  disposers.push(() => state.host.stop())
  return state
}

const invariantViolation: unknown = expect.objectContaining<Partial<InvariantError>>({
  code: 'INVARIANT',
  packageName: '@redspark/rsh-storage-domain',
})

describe('domain change-event invariants', () => {
  it('accepts every write shape emitted by the real write paths', async () => {
    const { facility } = await setup()
    const domain = await facility.open(spec)
    const rows = domain.table('rows')
    await rows.put('a', { n: 1 })
    await rows.update('a', current => ({ n: current.n + 1 }))
    await expect(rows.delete('a')).resolves.toBe(true)
    await domain.global.set({ n: 5 })
  })

  it('rejects an event for a domain that is not open', async () => {
    const { host, scope } = await setup()
    expect(() => { host.events.emit(scope, 'domain/changed', {
      domain: 'ghost', table: 'rows', key: 'a', operation: 'put', value: { n: 1 },
    }) }).toThrow(invariantViolation)
  })

  it('rejects a put event whose value is not the in-memory record', async () => {
    const { host, scope, facility } = await setup()
    const domain = await facility.open(spec)
    await domain.table('rows').put('a', { n: 1 })
    expect(() => { host.events.emit(scope, 'domain/changed', {
      domain: 'inv', table: 'rows', key: 'a', operation: 'put', value: { n: 999 },
    }) }).toThrow(invariantViolation)
  })

  it('rejects a deletion event while the record is still in memory', async () => {
    const { host, scope, facility } = await setup()
    const domain = await facility.open(spec)
    await domain.table('rows').put('a', { n: 1 })
    expect(() => { host.events.emit(scope, 'domain/changed', {
      domain: 'inv', table: 'rows', key: 'a', operation: 'deleted',
    }) }).toThrow(invariantViolation)
  })

  it('rejects a global event whose value is not the in-memory global', async () => {
    const { host, scope, facility } = await setup()
    await facility.open(spec)
    expect(() => { host.events.emit(scope, 'domain/changed', {
      domain: 'inv', table: '', key: '', operation: 'put', value: { n: 42 },
    }) }).toThrow(invariantViolation)
  })

  it('tolerates operations outside the closed union without failing falsely', async () => {
    const { host, scope, facility } = await setup()
    const domain = await facility.open(spec)
    await domain.table('rows').put('a', { n: 1 })
    // Merge-hostile input: the closed union's satisfies-never default arm is
    // unreachable in typed code; an untyped emit must not crash the check.
    expect(() => { host.events.emit(scope, 'domain/changed', {
      domain: 'inv', table: 'rows', key: 'a', operation: 'exotic',
    } as unknown as DomainChanged) }).not.toThrow()
  })
})
