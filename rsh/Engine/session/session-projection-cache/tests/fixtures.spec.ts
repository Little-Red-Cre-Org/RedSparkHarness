/**
 * Cross-version recovery over archived on-disk artifacts. `fixtures/` holds
 * real `session_projcache` media, each produced by driving the named release
 * through its own web app (session created over RPC, real model turns, a
 * rename): the v3 whole-unit file (published 0.1.1-rc.2), a v4 per-record
 * document (published 0.1.2-alpha.3), a published v5 document, and the
 * v5-stamped lineage-less document reproducing byte-for-byte what the
 * formerly unguarded legacy bootstrap wrote over v3 records. Each must open
 * through the real storage stack without becoming a fold shortcut for the
 * current Session format, then accept a current checkpoint rewrite. A record
 * that fails schema validation is backed up and skipped instead of failing the
 * boot.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, type SessionHeader } from '@redspark/rsh-session/native'
import { NativeSessionProjectionRegistry, type ProjectionDefinition } from '@redspark/rsh-session-projection/native'
import { plugin as storage } from '@redspark/rsh-storage/native'
import { plugin as json } from '@redspark/rsh-storage-json/native'
import { plugin as domains } from '@redspark/rsh-storage-domain/native'
import { plugin as cachePlugin } from '../src/native.ts'
import { projectionCacheDomainSpec } from '../src/spec.ts'

// Declarations must match the shipped title unit's exactly (the repo-wide
// compile face sees both).
declare module '@redspark/rsh-session-projection/types' {
  interface SessionProjectionStateMap {
    title: string | null
  }
  interface SessionProjectionMap {
    title: string | null
  }
}

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    'fixtures-test/set-title': { title: string }
  }

  interface OutOfBandSessionEventMap {
    'fixtures-test/set-title': true
  }
}

// Mirrors the shipped title unit's storage face: stateVersion 1, bare-string
// state (the fixture rows carry exactly this shape in every archived
// version), folding a test event so the rewrite path has fresh data.
const titleUnit = {
  key: 'title',
  stateSchema: z.string().nullable(),
  init: () => null,
  apply: (state, event) => (event.type === 'fixtures-test/set-title' ? event.data.title : state),
  wire: { viewSchema: z.string().nullable(), view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'title', string | null>

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url))

/** One archived per-record document (`{version, record}`). */
interface FixtureDoc {
  version: number
  record: {
    identity: { createdAt: number; cwd?: string }
    rows: Record<string, { ver: number; seq: number; val: unknown }>
  }
}

async function fixtureJson<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(join(FIXTURES, name), 'utf8')) as T
}

/** Header for the session a fixture record is bound to (identity witness). */
function headerFor(id: SessionId, identity: FixtureDoc['record']['identity']): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: identity.createdAt,
    isSeeded: false,
    ...identity.cwd === undefined ? {} : { cwd: identity.cwd },
  }
}

const hosts: NativeHost[] = []
const roots: string[] = []

async function harness(root: string, session?: Session) {
  if (!roots.includes(root)) roots.push(root)
  const scope = new NativeScope()
  const projections = new NativeSessionProjectionRegistry()
  projections.register(titleUnit)
  const owner = session === undefined ? undefined : {
    session,
    flush: async () => {},
    onEvent: () => () => {},
  }
  const active = {
    owners: () => owner === undefined ? [] : [owner],
    onAttached: () => async () => {},
    onDetached: () => async () => {},
  } as unknown as NativeServices['activeSessions']
  const sources: NativePlugin = {
    apiVersion: 1, name: 'cache-archive-test-source', targets: ['host'],
    requires: [], provides: ['activeSessions', 'sessionProjections'],
    resolve: () => (context) => {
      context.provide('activeSessions', active)
      context.provide('sessionProjections', projections)
    },
  }
  let cache: NativeServices['sessionProjectionCache'] | undefined
  const consumer: NativePlugin = {
    apiVersion: 1, name: 'cache-archive-test-consumer', targets: ['host'],
    requires: ['sessionProjectionCache'], provides: [],
    resolve: () => (context) => { cache = context.require('sessionProjectionCache') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: consumer, scope, config: undefined },
    { plugin: cachePlugin, scope, config: { writeEveryEvents: 100, writeIntervalMs: 60_000 } },
    { plugin: sources, scope, config: undefined },
    { plugin: domains, scope, config: { backend: 'json' } },
    { plugin: json, scope, config: { root } },
    { plugin: storage, scope, config: undefined },
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (cache === undefined) throw new Error('Missing Native checkpoint cache')
  return { host, cache }
}

/** Lay one per-record fixture document into a fresh backend root. */
async function placeDoc(root: string, id: string, name: string): Promise<FixtureDoc> {
  const path = join(root, projectionCacheDomainSpec.name, 'sessions', `${id}.json`)
  await mkdir(dirname(path), { recursive: true })
  await cp(join(FIXTURES, name), path)
  return fixtureJson<FixtureDoc>(name)
}

/**
 * Drive a live write over a recovered session id and assert the archived
 * document is replaced by a current-version one: current domain and Session
 * format stamps, lineage, and the freshly folded title.
 */
async function assertRewrite(host: NativeHost, root: string, id: SessionId, identity: FixtureDoc['record']['identity']): Promise<void> {
  await host.stop()
  const session = Session.create(id, [], headerFor(id, identity))
  const title = session.append('fixtures-test/set-title', { title: '重写标题' })
  const { cache } = await harness(root, session)
  const path = join(root, projectionCacheDomainSpec.name, 'sessions', `${id}.json`)
  const doc = JSON.parse(await readFile(path, 'utf8')) as FixtureDoc
  expect(doc.version).toBe(projectionCacheDomainSpec.version)
  expect(doc.record.identity).toMatchObject({
    formatVersion: SESSION_FORMAT_VERSION,
    isSeeded: false,
    inheritedEventCount: 0,
  })
  expect(cache.cachedCheckpoint(session.header, SessionLogOffset(0))?.title).toEqual({ ver: 1, seq: title.seq, val: '重写标题' })
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
})

describe('archived version recovery', () => {
  it('recovers the v3 whole-unit archive through the Native storage Provider', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-fx-'))
    await cp(join(FIXTURES, 'v3-single-unit.json'), join(root, `${projectionCacheDomainSpec.name}.json`))
    type SingleUnit = {
      unit: { version: number }
      tables: { sessions: Record<string, FixtureDoc['record']> }
    }
    const archive = await fixtureJson<SingleUnit>('v3-single-unit.json')
    expect(archive.unit.version).toBe(3) // the fixture IS the old format
    const [sid, record] = Object.entries(archive.tables.sessions)[0]!

    const { host, cache } = await harness(root)
    expect(cache.cachedCheckpoint(
      headerFor(SessionId(sid), record.identity),
      SessionLogOffset(0),
    )).toBeUndefined()

    // The one-time bootstrap materialized a current-version document.
    const migrated = JSON.parse(
      await readFile(join(root, projectionCacheDomainSpec.name, 'sessions', `${sid}.json`), 'utf8'),
    ) as { version: number }
    expect(migrated.version).toBe(projectionCacheDomainSpec.version)

    await assertRewrite(host, root, SessionId(sid), record.identity)
    expect(await readFile(join(root, `${projectionCacheDomainSpec.name}.json`))).toEqual(await readFile(join(FIXTURES, 'v3-single-unit.json')))
  })

  for (const [fixture, storedVersion] of [
    ['v4-session-doc.json', 4],
    ['v5-session-doc.json', 5],
    ['v5-lineageless-doc.json', 5],
  ] as const) {
    it(`opens ${fixture} without serving its unbound fold, then rewrites it current`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-fx-'))
      const id = SessionId('fixture-session')
      const doc = await placeDoc(root, id, fixture)
      expect(doc.version).toBe(storedVersion)

      const { host, cache } = await harness(root)
      expect(cache.cachedCheckpoint(
        headerFor(id, doc.record.identity),
        SessionLogOffset(0),
      )).toBeUndefined()

      await assertRewrite(host, root, id, doc.record.identity)
    })
  }

  it('serves checkpoints only for the exact Session writer format', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-fx-'))
    const sessionsDir = join(root, projectionCacheDomainSpec.name, 'sessions')
    await mkdir(sessionsDir, { recursive: true })
    const write = async (id: string, formatVersion: number): Promise<void> => {
      await writeFile(join(sessionsDir, `${id}.json`), JSON.stringify({
        version: projectionCacheDomainSpec.version,
        record: {
          identity: {
            formatVersion,
            createdAt: 10,
            cwd: '/work',
            isSeeded: false,
            inheritedEventCount: 0,
          },
          rows: { title: { ver: 1, seq: 2, val: `${id} title` } },
        },
      }))
    }
    await write('older', SESSION_FORMAT_VERSION - 1)
    await write('current', SESSION_FORMAT_VERSION)
    await write('newer', SESSION_FORMAT_VERSION + 1)

    const { cache } = await harness(root)
    const listed = (id: string): SessionHeader => ({
      version: SESSION_FORMAT_VERSION,
      id: SessionId(id),
      createdAt: 10,
      cwd: '/work',
      isSeeded: false,
    })
    expect(cache.cachedCheckpoint(listed('older'), SessionLogOffset(0))).toBeUndefined()
    expect(cache.cachedCheckpoint(listed('current'), SessionLogOffset(0))?.title).toEqual({ ver: 1, seq: 2, val: 'current title' })
    expect(cache.cachedCheckpoint(listed('newer'), SessionLogOffset(0))).toBeUndefined()
    expect(cache.cachedCheckpoint(listed('missing'), SessionLogOffset(0))).toBeUndefined()
  })

  it('refuses a lineage-less archive for a seeded caller (identity mismatch, cold rebuild)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-fx-'))
    const id = SessionId('fixture-seeded')
    const doc = await placeDoc(root, id, 'v5-lineageless-doc.json')

    const { cache } = await harness(root)
    const seeded = { ...headerFor(id, doc.record.identity), isSeeded: true }
    expect(cache.cachedCheckpoint(seeded, SessionLogOffset(2))).toBeUndefined()
  })

  it('backs up and skips a record that fails schema validation instead of failing the boot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-fx-'))
    roots.push(root)
    const sessionsDir = join(root, projectionCacheDomainSpec.name, 'sessions')
    await mkdir(sessionsDir, { recursive: true })
    // Current-version stamp, hopeless record content: no compat rung can save it.
    await writeFile(join(sessionsDir, 'broken.json'), JSON.stringify({
      version: projectionCacheDomainSpec.version,
      record: { identity: { createdAt: 'not-a-number' }, rows: 'not-an-object' },
    }))
    const good = await placeDoc(root, SessionId('survivor'), 'v5-session-doc.json')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let state: Awaited<ReturnType<typeof harness>>
    try {
      state = await harness(root)
      expect(error).toHaveBeenCalledWith(expect.stringContaining("record 'broken'"))
      expect(error).toHaveBeenCalledWith(expect.stringContaining('.json.bak.'))
    } finally {
      error.mockRestore()
    }
    const { host, cache } = state

    // The document was moved aside as <key>.json.bak.<YYYYMMDDHHmm>, bytes intact.
    const entries = await readdir(sessionsDir)
    expect(entries).not.toContain('broken.json')
    const backup = entries.find(name => /^broken\.json\.bak\.\d{12}$/.test(name))
    expect(backup).toBeDefined()
    expect(JSON.parse(await readFile(join(sessionsDir, backup!), 'utf8')))
      .toMatchObject({ record: { rows: 'not-an-object' } })

    // The broken record reads as absent; its predecessor-stamped neighbor
    // remains available for a safe current rewrite.
    expect(cache.cachedCheckpoint(headerFor(SessionId('broken'), { createdAt: 0 }), SessionLogOffset(0)))
      .toBeUndefined()
    expect(cache.cachedCheckpoint(
      headerFor(SessionId('survivor'), good.record.identity),
      SessionLogOffset(0),
    )).toBeUndefined()
    await assertRewrite(host, root, SessionId('survivor'), good.record.identity)
  })
})
