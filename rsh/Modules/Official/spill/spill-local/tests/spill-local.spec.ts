/** Private spill writes and retention across owned and discovered roots. */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import {
  DEFAULT_ROOT_PREFIX,
  discoverDefaultRoots,
  encodeSegment,
  isErrno,
  privateRoot,
  saveTextFile,
  sessionDir,
  sweepSpillRoots,
} from '@redspark/rsh-spill-local'
import type { SweepRoot } from '@redspark/rsh-spill-local'
import { gatherSweepRoots } from '../src/cleanup.ts'

const DAY_MS = 24 * 60 * 60 * 1000

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-spill-test-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Write a file with an mtime `ageDays` in the past (fractional allowed). */
function writeAged(path: string, content: string, ageDays: number): void {
  writeFileSync(path, content)
  const when = (Date.now() - ageDays * DAY_MS) / 1000
  utimesSync(path, when, when)
}

describe('encodeSegment', () => {
  it('keeps the safe set literal', () => {
    expect(encodeSegment('web_fetch.txt')).toBe('web_fetch.txt')
    expect(encodeSegment('a-B_9.z')).toBe('a-B_9.z')
  })

  it('escapes separators and tilde (dots are literal except as whole-segment tokens)', () => {
    // `.` is in the safe set, so `..` inside a longer string stays literal; the
    // traversal defense is that separators escape, keeping the result ONE segment.
    expect(encodeSegment('../etc/passwd')).toBe('..~002Fetc~002Fpasswd')
    expect(encodeSegment('a/b')).toBe('a~002Fb')
    expect(encodeSegment('~')).toBe('~007E')
  })

  it('escapes the whole-segment dot tokens', () => {
    expect(encodeSegment('.')).toBe('~002E')
    expect(encodeSegment('..')).toBe('~002E~002E')
  })

  it('encodes the empty string to a non-empty segment', () => {
    expect(encodeSegment('')).toBe('~')
  })
})

describe('sessionDir', () => {
  it('is a stable per-session hash under the root', () => {
    const dir = sessionDir('/spill', 'sess-1')
    expect(dir).toBe(sessionDir('/spill', 'sess-1'))
    expect(dirname(dir)).toBe(normalize('/spill'))
    expect(basename(dir)).toMatch(/^session-[0-9a-f]{12}$/)
    expect(sessionDir('/spill', 'sess-2')).not.toBe(dir)
  })
})

describe('saveTextFile', () => {
  it('writes the content under the session dir and reports bytes', async () => {
    const saved = await saveTextFile({ root, sessionId: 'sess-1', suggestedName: 'r.txt', content: 'héllo' })
    expect(readFileSync(saved.path, 'utf8')).toBe('héllo')
    expect(saved.bytes).toBe(Buffer.byteLength('héllo', 'utf8'))
    expect(dirname(saved.path)).toBe(sessionDir(root, 'sess-1'))
    expect(basename(saved.path)).toMatch(/^[0-9a-f]{12}-r\.txt$/)
  })

  it('sanitizes a traversal-shaped suggested name into one segment', async () => {
    const saved = await saveTextFile({ root, sessionId: 'sess-1', suggestedName: '../../evil', content: 'x' })
    // The separators escaped, so the whole name is one leaf under the session dir.
    expect(dirname(saved.path)).toBe(sessionDir(root, 'sess-1'))
    expect(saved.path.includes('/..')).toBe(false)
  })

  it('creates the session directory and file with owner-only POSIX permissions', async () => {
    const saved = await saveTextFile({ root, sessionId: 'sess-1', suggestedName: 'r.txt', content: 'x' })
    const directory = statSync(dirname(saved.path))
    const file = statSync(saved.path)
    expect(directory.isDirectory()).toBe(true)
    expect(file.isFile()).toBe(true)
    if (process.platform !== 'win32') {
      expect(directory.mode & 0o777).toBe(0o700)
      expect(file.mode & 0o777).toBe(0o600)
    }
  })

  it('gives distinct paths to two saves of the same name', async () => {
    const a = await saveTextFile({ root, sessionId: 'sess-1', suggestedName: 'r.txt', content: 'a' })
    const b = await saveTextFile({ root, sessionId: 'sess-1', suggestedName: 'r.txt', content: 'b' })
    expect(a.path).not.toBe(b.path)
  })
})

describe('privateRoot', () => {
  it('is a stable absolute directory under the temp dir', () => {
    const first = privateRoot()
    expect(isAbsolute(first)).toBe(true)
    expect(privateRoot()).toBe(first)
  })
})

async function runSweep(roots: SweepRoot[]): Promise<void> {
  await sweepSpillRoots({ roots, cutoffMs: Date.now() - 30 * DAY_MS, warn: () => {} })
}

/** The active configured root as a non-pruned sweep target (the common single-root case). */
function active(path: string): SweepRoot {
  return { path, pruneWhenEmpty: false }
}

describe('startup cleanup sweep', () => {
  it('deletes files older than the cutoff and keeps fresh ones', async () => {
    const dir = sessionDir(root, 'sess-1')
    mkdirSync(dir, { recursive: true })
    const old = join(dir, 'old.txt'); writeAged(old, 'x', 40)
    const fresh = join(dir, 'fresh.txt'); writeAged(fresh, 'y', 1)
    await runSweep([active(root)])
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
  })

  it('keeps a file exactly at the boundary (only strictly-older expires)', async () => {
    const dir = sessionDir(root, 'sess-1')
    mkdirSync(dir, { recursive: true })
    const requestedMs = Date.now() - 30 * DAY_MS
    const boundary = join(dir, 'boundary.txt')
    writeFileSync(boundary, 'x')
    utimesSync(boundary, requestedMs / 1000, requestedMs / 1000)
    // Filesystems can round timestamps written through utimes.
    const cutoffMs = statSync(boundary).mtimeMs
    await sweepSpillRoots({ roots: [active(root)], cutoffMs, warn: () => {} })
    expect(existsSync(boundary)).toBe(true)
  })

  it('prunes empty active session directories after deleting expired files', async () => {
    const emptied = sessionDir(root, 'emptied')
    const kept = sessionDir(root, 'kept')
    mkdirSync(emptied, { recursive: true })
    mkdirSync(kept, { recursive: true })
    writeAged(join(emptied, 'a.txt'), 'x', 40)
    writeAged(join(kept, 'fresh.txt'), 'y', 1)
    await runSweep([active(root)])
    expect(existsSync(emptied)).toBe(false)
    expect(existsSync(kept)).toBe(true)
  })

  it('skips a symlink INSIDE a session dir and non-session siblings', async () => {
    const dir = sessionDir(root, 'sess-1')
    mkdirSync(dir, { recursive: true })
    // A symlink pointing at an old target must NOT be followed or deleted.
    const target = join(root, 'target.txt'); writeAged(target, 'keep', 40)
    const link = join(dir, 'link.txt'); symlinkSync(target, link)
    // A non-session sibling directory under a shared root is untouched.
    const unrelated = join(root, 'not-a-session'); mkdirSync(unrelated)
    const unrelatedOld = join(unrelated, 'old.txt'); writeAged(unrelatedOld, 'x', 40)
    await runSweep([active(root)])
    // The symlink itself survives (lstat sees a link, not a file), so its dir is
    // not empty and is not pruned; the link target survives too.
    expect(existsSync(link)).toBe(true)
    expect(existsSync(target)).toBe(true)
    expect(existsSync(unrelatedOld)).toBe(true)
  })

  it('does NOT follow a symlinked session directory (no deletion in the target)', async () => {
    // A `session-<12hex>`-NAMED symlink pointing at a directory of old files must
    // never be descended: lstat on the entry sees a link, so the target's files
    // are left intact and the link itself is not removed.
    const victimDir = join(root, 'victim'); mkdirSync(victimDir, { recursive: true })
    const victimOld = join(victimDir, 'old.txt'); writeAged(victimOld, 'x', 40)
    const linkName = `session-${'a'.repeat(12)}`
    const link = join(root, linkName); symlinkSync(victimDir, link)
    await runSweep([active(root)])
    expect(existsSync(victimOld)).toBe(true)
    expect(existsSync(link)).toBe(true)
  })

  it('skips a POSIX session directory writable by another local user', async () => {
    if (process.platform === 'win32') return
    const dir = sessionDir(root, 'sess-1')
    mkdirSync(dir, { recursive: true })
    const old = join(dir, 'old.txt'); writeAged(old, 'x', 40)
    chmodSync(dir, 0o777)
    const warn = vi.fn()
    await sweepSpillRoots({ roots: [active(root)], cutoffMs: Date.now(), warn })
    expect(existsSync(old)).toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped unsafe session directory'))
  })

  it('sweeps only exact session-<12hex> names, not lookalikes', async () => {
    // `session-backup` and `session-<11hex>` match the old startsWith check but
    // are NOT backend-generated names; their old files must survive.
    const backup = join(root, 'session-backup'); mkdirSync(backup, { recursive: true })
    const backupOld = join(backup, 'old.txt'); writeAged(backupOld, 'x', 40)
    const shortHex = join(root, `session-${'a'.repeat(11)}`); mkdirSync(shortHex, { recursive: true })
    const shortOld = join(shortHex, 'old.txt'); writeAged(shortOld, 'x', 40)
    // A real session dir alongside them IS swept, proving the sweep still runs.
    const real = sessionDir(root, 'sess-1'); mkdirSync(real, { recursive: true })
    const realOld = join(real, 'old.txt'); writeAged(realOld, 'x', 40)
    await runSweep([active(root)])
    expect(existsSync(backupOld)).toBe(true)
    expect(existsSync(shortOld)).toBe(true)
    expect(existsSync(realOld)).toBe(false)
  })

  it('prunes an emptied DISCOVERED default root but never the active root', async () => {
    // A discovered prior-default root (pruneWhenEmpty) whose only session dir is
    // emptied should have its outer directory removed too; the active root, even
    // when fully emptied, must survive (the live process still writes into it).
    const prior = mkdtempSync(join(tmpdir(), 'dsh-spill-'))
    const priorDir = sessionDir(prior, 'old-sess'); mkdirSync(priorDir, { recursive: true })
    writeAged(join(priorDir, 'old.txt'), 'x', 40)
    const activeDir = sessionDir(root, 'sess-1'); mkdirSync(activeDir, { recursive: true })
    writeAged(join(activeDir, 'old.txt'), 'x', 40)
    try {
      await runSweep([{ path: prior, pruneWhenEmpty: true }, active(root)])
      expect(existsSync(prior)).toBe(false)   // discovered root pruned
      expect(existsSync(root)).toBe(true)     // active root kept
      expect(existsSync(activeDir)).toBe(false) // empty active session dirs are pruned
    } finally {
      rmSync(prior, { recursive: true, force: true })
    }
  })

  it('de-duplicates repeated roots and lets non-prunable status win', async () => {
    const dir = sessionDir(root, 'sess-1')
    mkdirSync(dir, { recursive: true })
    writeAged(join(dir, 'old.txt'), 'x', 40)
    await sweepSpillRoots({
      roots: [
        { path: root, pruneWhenEmpty: true },
        { path: root, pruneWhenEmpty: false },
        { path: root, pruneWhenEmpty: true },
      ],
      cutoffMs: Date.now() - 30 * DAY_MS,
      warn: () => {},
    })
    expect(existsSync(dir)).toBe(false)
    expect(existsSync(root)).toBe(true)
  })

  it('does NOT prune a discovered root that still holds a fresh file', async () => {
    const prior = mkdtempSync(join(tmpdir(), 'dsh-spill-'))
    const priorDir = sessionDir(prior, 'sess'); mkdirSync(priorDir, { recursive: true })
    writeAged(join(priorDir, 'fresh.txt'), 'y', 1)
    try {
      await runSweep([{ path: prior, pruneWhenEmpty: true }])
      expect(existsSync(prior)).toBe(true)
      expect(existsSync(priorDir)).toBe(true)
    } finally {
      rmSync(prior, { recursive: true, force: true })
    }
  })

  it('covers the configured root AND discovered default roots (real gatherRoots)', async () => {
    // A prior default root under an isolated fake tmpdir + the configured root.
    // This test drives the REAL gatherRoots/discoverDefaultRoots path by seaming
    // only the tmpdir scan base, not gatherRoots itself.
    const fakeTmp = mkdtempSync(join(tmpdir(), 'dsh-faketmp-'))
    const priorDefault = mkdtempSync(join(fakeTmp, DEFAULT_ROOT_PREFIX))
    const priorDir = sessionDir(priorDefault, 'old-sess')
    mkdirSync(priorDir, { recursive: true })
    const priorOld = join(priorDir, 'old.txt'); writeAged(priorOld, 'x', 40)
    const cfgDir = sessionDir(root, 'sess-1')
    mkdirSync(cfgDir, { recursive: true })
    const cfgOld = join(cfgDir, 'old.txt'); writeAged(cfgOld, 'x', 40)
    try {
      await runSweep(await gatherSweepRoots(root, () => {}, fakeTmp))
      expect(existsSync(priorOld)).toBe(false)
      expect(existsSync(cfgOld)).toBe(false)
      // The discovered prior-default root is pruned; the configured root is kept.
      expect(existsSync(priorDefault)).toBe(false)
      expect(existsSync(root)).toBe(true)
    } finally {
      rmSync(fakeTmp, { recursive: true, force: true })
    }
  })

  it('de-dups when the active root is itself a discovered default (real gatherRoots)', async () => {
    // The configured root lives directly under the seamed base and matches the
    // default shape, so discovery finds it AND it is the active root — the sweep
    // must run once, not choke on the duplicate, and must NOT prune the active
    // root even though discovery would otherwise mark a default root prunable.
    const fakeTmp = mkdtempSync(join(tmpdir(), 'dsh-faketmp-'))
    const activeDefault = mkdtempSync(join(fakeTmp, DEFAULT_ROOT_PREFIX))
    const dir = sessionDir(activeDefault, 'sess-1')
    mkdirSync(dir, { recursive: true })
    const old = join(dir, 'old.txt'); writeAged(old, 'x', 40)
    try {
      await runSweep(await gatherSweepRoots(activeDefault, () => {}, fakeTmp))
      expect(existsSync(old)).toBe(false)
      // Active root survives even though its name matches the discovered shape.
      expect(existsSync(activeDefault)).toBe(true)
    } finally {
      rmSync(fakeTmp, { recursive: true, force: true })
    }
  })

  it('de-dups a configured symlink alias by filesystem identity and keeps its target writable', async () => {
    const fakeTmp = mkdtempSync(join(tmpdir(), 'dsh-faketmp-'))
    const activeDefault = mkdtempSync(join(fakeTmp, DEFAULT_ROOT_PREFIX))
    const alias = join(root, 'configured-root')
    symlinkSync(activeDefault, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const dir = sessionDir(activeDefault, 'sess-1')
    mkdirSync(dir, { recursive: true })
    const old = join(dir, 'old.txt'); writeAged(old, 'x', 40)
    try {
      const roots = await gatherSweepRoots(alias, () => {}, fakeTmp)
      expect(roots).toEqual([{ path: await realpath(activeDefault), pruneWhenEmpty: false }])
      await sweepSpillRoots({ roots, cutoffMs: Date.now() - 30 * DAY_MS, warn: () => {} })
      expect(existsSync(old)).toBe(false)
      expect(existsSync(activeDefault)).toBe(true)
      const saved = await saveTextFile({ root: alias, sessionId: 'next', suggestedName: 'ok.txt', content: 'ok' })
      expect(readFileSync(saved.path, 'utf8')).toBe('ok')
    } finally {
      rmSync(fakeTmp, { recursive: true, force: true })
    }
  })

  it('omits a missing active root', async () => {
    expect(await gatherSweepRoots(join(root, 'missing'), () => {}, root)).toEqual([])
  })

  it('skips a root that another POSIX user could replace', async () => {
    if (process.platform === 'win32') return
    const unsafeParent = join(root, 'unsafe-parent')
    const unsafeRoot = join(unsafeParent, 'configured')
    mkdirSync(unsafeRoot, { recursive: true, mode: 0o700 })
    const dir = sessionDir(unsafeRoot, 'sess-1')
    mkdirSync(dir, { recursive: true })
    const old = join(dir, 'old.txt'); writeAged(old, 'x', 40)
    chmodSync(unsafeParent, 0o777)
    const warn = vi.fn()
    const roots = await gatherSweepRoots(unsafeRoot, warn, join(root, 'missing-discovery-base'))
    expect(roots).toEqual([])
    expect(existsSync(old)).toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped unsafe root'))
  })

  it('an unsafe root is contained (logged, never thrown)', async () => {
    const warn = vi.fn()
    // A path that is a FILE, not a directory, is not a valid cleanup root. The
    // sweep must log and return, never reject.
    const filePath = join(root, 'not-a-dir'); writeFileSync(filePath, 'x')
    await expect(sweepSpillRoots({ roots: [active(filePath)], cutoffMs: Date.now(), warn })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped unsafe root'))
  })

  it('contains an exception from the warning sink', async () => {
    const filePath = join(root, 'not-a-dir'); writeFileSync(filePath, 'x')
    const warn = vi.fn(() => { throw new Error('logger failed') })
    await expect(sweepSpillRoots({ roots: [active(filePath)], cutoffMs: Date.now(), warn })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('a nonexistent root is silent (the common no-spill-yet case)', async () => {
    const warn = vi.fn()
    await sweepSpillRoots({ roots: [active(join(root, 'never-created'))], cutoffMs: Date.now(), warn })
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('discoverDefaultRoots', () => {
  it('returns only real dsh-spill-* directories, excluding symlinks and non-matches', async () => {
    const base = mkdtempSync(join(tmpdir(), 'dsh-disc-'))
    try {
      // A real backend-shaped root (dsh-spill-<6>) via mkdtemp — the only match.
      const realRoot = mkdtempSync(join(base, DEFAULT_ROOT_PREFIX))
      mkdirSync(join(base, 'unrelated-dir'))
      // Names of the EXACT default shape that must still be excluded because they
      // are not real directories the backend could have created.
      writeFileSync(join(base, `${DEFAULT_ROOT_PREFIX}file01`), 'x') // matches shape but is a file
      symlinkSync(realRoot, join(base, `${DEFAULT_ROOT_PREFIX}link01`)) // matches shape but is a symlink
      const found = await discoverDefaultRoots(() => {}, base)
      expect(found).toEqual([await realpath(realRoot)])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('returns [] and warns when the base is unreadable', async () => {
    const warn = vi.fn()
    const missing = join(root, 'no-such-base')
    expect(await discoverDefaultRoots(warn, missing)).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed to scan'))
  })
})

describe('isErrno', () => {
  it('matches a Node system error by code and rejects non-matches', () => {
    const err = Object.assign(new Error('boom'), { code: 'ENOENT' })
    expect(isErrno(err, 'ENOENT')).toBe(true)
    expect(isErrno(err, 'EPERM')).toBe(false)
    expect(isErrno('not an error', 'ENOENT')).toBe(false)
    expect(isErrno(new Error('no code'), 'ENOENT')).toBe(false)
  })
})
