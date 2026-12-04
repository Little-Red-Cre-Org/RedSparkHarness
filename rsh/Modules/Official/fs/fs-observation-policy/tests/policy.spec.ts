/** Event-level policy tests; no filesystem provider is needed because the plugin performs no I/O. */

import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { FsTargetKey, FsVersion, type FsObservation, type FsTarget, type FsWriteIntent } from '@redspark/rsh-fs/types'
import type { FsObservationActor } from '../src/types.ts'
import { plugin } from '../src/native.ts'

function target(path: string): FsTarget {
  return { targetKey: FsTargetKey(path), displayPath: path }
}
const ownerExec = (session: object): FsObservationActor => ({ agent: { session } })
const present = (version: string): FsObservation => ({ kind: 'present', version: FsVersion(version) })
const absent: FsObservation = { kind: 'absent' }

const hosts: NativeHost[] = []
afterEach(async () => { for (const host of hosts.splice(0).reverse()) await host.stop() })

async function setup(afterPolicy?: NativePlugin) {
  const scope = new NativeScope()
  const request = { plugin, scope, config: undefined }
  const host = new NativeHost(resolveInstallation([
    request, ...afterPolicy === undefined ? [] : [{ plugin: afterPolicy, scope, config: undefined }],
  ], 'host'))
  hosts.push(host)
  await host.start()
  return {
    close: () => host.remove(request),
    observe: (target: FsTarget, observation: FsObservation, actor: object | undefined): void =>{
      host.events.emit(scope, 'fs/observed', target, observation, actor) },
    writeIntent: (target: FsTarget, actor: object | undefined, fallback: () => FsWriteIntent | undefined = () => undefined) =>
      host.events.waterfall(scope, 'fs/write-intent', fallback, target, actor),
    editIntent: (target: FsTarget, actor: object | undefined) =>
      host.events.waterfall(scope, 'fs/edit-intent', () => undefined, target, actor),
  }
}

describe('write-intent decision', () => {
  it('an unobserved target decides createIfAbsent', async () => {
    const ctx = await setup()
    expect(await ctx.writeIntent(target('a.txt'), ownerExec({}))).toEqual({ kind: 'createIfAbsent' })
  })

  it('a no-owner actor decides createIfAbsent', async () => {
    const ctx = await setup()
    expect(await ctx.writeIntent(target('a.txt'), undefined)).toEqual({ kind: 'createIfAbsent' })
    expect(await ctx.writeIntent(target('a.txt'), {})).toEqual({ kind: 'createIfAbsent' })
  })

  it('an actor with an agent but no session has no owner (createIfAbsent)', async () => {
    // The middle optional-chain rung: agent present, session undefined ⇒ owner
    // undefined ⇒ unobservable, so a write can only be a blind create.
    const ctx = await setup()
    expect(await ctx.writeIntent(target('a.txt'), { agent: {} })).toEqual({ kind: 'createIfAbsent' })
  })

  it('an observed target decides replaceIfVersion at the observed version', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    ctx.observe(target('a.txt'), present('v7'), exec)
    expect(await ctx.writeIntent(target('a.txt'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v7' })
  })

  it('a target observed absent decides createIfAbsent', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    ctx.observe(target('a.txt'), absent, exec)
    expect(await ctx.writeIntent(target('a.txt'), exec)).toEqual({ kind: 'createIfAbsent' })
  })
})

describe('edit-intent decision', () => {
  it('rejects an unread edit with FS_NOT_OBSERVED', async () => {
    const ctx = await setup()
    await expect(ctx.editIntent(target('a.txt'), ownerExec({}))).rejects.toMatchObject({
      code: 'FS_NOT_OBSERVED',
      message: 'edit requires reading "a.txt" first',
    })
  })

  it('rejects an edit with no owner (cannot prove prior observation)', async () => {
    const ctx = await setup()
    await expect(ctx.editIntent(target('a.txt'), undefined)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('rejects an edit whose actor has an agent but no session (no owner)', async () => {
    const ctx = await setup()
    await expect(ctx.editIntent(target('a.txt'), { agent: {} })).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('returns the observed version as the CAS basis after an observation', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    ctx.observe(target('a.txt'), present('v3'), exec)
    expect(await ctx.editIntent(target('a.txt'), exec)).toEqual({ version: 'v3' })
  })

  it('rejects editing a target observed absent with FS_NOT_FOUND', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    ctx.observe(target('a.txt'), absent, exec)
    await expect(ctx.editIntent(target('a.txt'), exec)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })
})

describe('observed-state is the prior-observation record', () => {
  it('a read observation authorizes an in-place write at that version', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    ctx.observe(target('a.txt'), present('v0'), exec) // a read
    expect(await ctx.writeIntent(target('a.txt'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v0' })
  })

  it('a write/edit observation refreshes the basis, so the next edit needs no re-read', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    // A create records v1; the follow-up edit guards against v1 with no read.
    ctx.observe(target('a.txt'), present('v1'), exec)
    expect(await ctx.editIntent(target('a.txt'), exec)).toEqual({ version: 'v1' })
    // The edit records v2; a second edit guards against v2.
    ctx.observe(target('a.txt'), present('v2'), exec)
    expect(await ctx.editIntent(target('a.txt'), exec)).toEqual({ version: 'v2' })
  })

  it('a no-owner observation records nothing', async () => {
    const ctx = await setup()
    ctx.observe(target('a.txt'), present('v0'), undefined)
    // Still unobserved for any owner.
    await expect(ctx.editIntent(target('a.txt'), ownerExec({}))).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('supports present → absent → present transitions for one owner', async () => {
    const ctx = await setup()
    const exec = ownerExec({})
    const a = target('a.txt')
    ctx.observe(a, present('v1'), exec)
    expect(await ctx.writeIntent(a, exec)).toEqual({ kind: 'replaceIfVersion', version: 'v1' })

    ctx.observe(a, absent, exec)
    expect(await ctx.writeIntent(a, exec)).toEqual({ kind: 'createIfAbsent' })
    await expect(ctx.editIntent(a, exec)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })

    ctx.observe(a, present('v2'), exec)
    expect(await ctx.editIntent(a, exec)).toEqual({ version: 'v2' })
  })
})

describe('multi-owner isolation', () => {
  it('owner A observing does not grant owner B edit authority', async () => {
    const ctx = await setup()
    const a = ownerExec({})
    const b = ownerExec({})
    ctx.observe(target('a.txt'), present('v0'), a)
    await expect(ctx.editIntent(target('a.txt'), b)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
    expect(await ctx.editIntent(target('a.txt'), a)).toEqual({ version: 'v0' })
  })

  it('each owner records its own observed version independently', async () => {
    const ctx = await setup()
    const a = ownerExec({})
    const b = ownerExec({})
    ctx.observe(target('a.txt'), present('v0'), a) // A observed v0
    // B never observed → createIfAbsent; A still holds v0 → replaceIfVersion.
    expect(await ctx.writeIntent(target('a.txt'), b)).toEqual({ kind: 'createIfAbsent' })
    expect(await ctx.writeIntent(target('a.txt'), a)).toEqual({ kind: 'replaceIfVersion', version: 'v0' })
  })
})

describe('policy ownership', () => {
  it('decides both intent slots before the fallback or a later listener', async () => {
    let called = 0
    const later: NativePlugin = {
      apiVersion: 1, name: 'later-intent-decider', targets: ['host'], requires: ['fsObservationPolicy'], provides: [],
      resolve: () => (context) => {
        context.on('fs/write-intent', () => { called++; return undefined })
        context.on('fs/edit-intent', () => { called++; return undefined })
      },
    }
    const ctx = await setup(later)
    const owner = ownerExec({})
    const file = target('a.txt')
    expect(await ctx.writeIntent(file, owner, () => { called++; return undefined })).toEqual({ kind: 'createIfAbsent' })
    ctx.observe(file, present('v0'), owner)
    expect(await ctx.editIntent(file, owner)).toEqual({ version: 'v0' })
    expect(called).toBe(0)
  })

  it('releases observations and stops deciding intents when uninstalled', async () => {
    const owner = ownerExec({})
    const file = target('a.txt')
    const initial = await setup()
    initial.observe(file, present('v0'), owner)
    expect(await initial.editIntent(file, owner)).toEqual({ version: 'v0' })
    await initial.close()
    expect(await initial.writeIntent(file, owner)).toBeUndefined()
    const fresh = await setup()
    await expect(fresh.editIntent(file, owner)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })
})
