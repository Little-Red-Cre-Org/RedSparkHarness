/** In-memory filesystem fixtures use the actual Native operations interface. */
import { isAbsolute, relative, resolve } from 'node:path'
import {
  FileSystemOperations, FsTargetKey, FsVersion, type FsDirEntry, type FsEditOutcome, type FsEditRequest,
  type FsInfo, type FsPathInfo, type FsTarget, type FsWriteIntent, type FsWriteOutcome,
} from '@redspark/rsh-fs/native'

/** Deterministic execution filesystem for source limits, freshness, and failed probes. */
export class RecordingFileSystem extends FileSystemOperations {
  entries = new Map<string, { type: FsInfo['type']; content?: string; version?: FsVersion }>()
  missingOnResolve = new Set<string>()
  throwOnStat = new Set<string>()
  throwOnRead = new Set<string>()
  omitSizes = new Set<string>()
  readTargets: string[] = []
  readTextTargets: string[] = []
  signals: AbortSignal[] = []

  override async resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
    if (opts?.signal !== undefined) this.signals.push(opts.signal)
    opts?.signal?.throwIfAborted()
    // resolve(), not join(): entries are seeded with host join() keys, and on
    // Windows a joined '/'-rooted prefix would not match a resolved drive path.
    const absolute = resolve(opts?.cwd ?? '/', path)
    if (this.missingOnResolve.has(absolute)) {
      throw Object.assign(new Error(`not found: ${absolute}`), { code: 'FS_NOT_FOUND' })
    }
    return { targetKey: FsTargetKey(absolute), displayPath: absolute }
  }

  override processPath(target: FsTarget): string { return String(target.targetKey) }

  override fileUrl(target: FsTarget): string { return `file://${target.targetKey}` }

  override contains(parent: FsTarget, child: FsTarget): boolean {
    const descendant = relative(String(parent.targetKey), String(child.targetKey))
    return descendant === '' || (!descendant.startsWith('..') && !isAbsolute(descendant))
  }

  override async stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    if (signal !== undefined) this.signals.push(signal)
    signal?.throwIfAborted()
    if (this.throwOnStat.has(target.targetKey)) throw new Error(`stat failed: ${target.displayPath}`)
    const entry = this.entries.get(target.targetKey)
    if (entry === undefined) return undefined
    const info: FsInfo = {
      version: entry.version ?? FsVersion(`v:${target.targetKey}:${entry.type}:${entry.content ?? ''}`),
      type: entry.type,
    }
    if (entry.content !== undefined && !this.omitSizes.has(target.targetKey)) info.size = Buffer.byteLength(entry.content, 'utf8')
    return info
  }

  override async lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    if (signal !== undefined) this.signals.push(signal)
    signal?.throwIfAborted()
    const target = await this.resolve(path, { ...opts, ...signal === undefined ? {} : { signal } })
    const info = await this.stat(target, signal)
    if (info === undefined) return undefined
    return {
      version: info.version,
      type: info.type,
      ...(info.size !== undefined ? { size: info.size } : {}),
    }
  }

  override async readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    if (signal !== undefined) this.signals.push(signal)
    signal?.throwIfAborted()
    this.readTextTargets.push(target.targetKey)
    return this.entries.get(target.targetKey)?.content ?? ''
  }

  override async readBytes(_target: FsTarget, _signal: AbortSignal | undefined, _maxBytes: number): Promise<Uint8Array> {
    throw new Error('not needed in agent-instructions tests')
  }

  override async readByteRange(_target: FsTarget, _range: { offset: number; length: number }, _signal?: AbortSignal): Promise<Uint8Array> {
    throw new Error('not needed in agent-instructions tests')
  }

  override async streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    if (signal !== undefined) this.signals.push(signal)
    signal?.throwIfAborted()
    this.readTargets.push(target.targetKey)
    if (this.throwOnRead.has(target.targetKey)) throw new Error(`read failed: ${target.displayPath}`)
    const content = this.entries.get(target.targetKey)?.content ?? ''
    return (async function* () {
      const midpoint = Math.ceil(content.length / 2)
      yield content.slice(0, midpoint)
      signal?.throwIfAborted()
      yield content.slice(midpoint)
    })()
  }

  override async listDir(_target: FsTarget): Promise<FsDirEntry[]> {
    return []
  }

  override async writeText(_target: FsTarget, _content: string, _expected?: FsWriteIntent): Promise<FsWriteOutcome> {
    return { operation: 'update', version: FsVersion('unused'), before: '', after: _content }
  }

  override async editText(_target: FsTarget, _edit: FsEditRequest): Promise<FsEditOutcome> {
    return { version: FsVersion('unused'), before: '', after: '' }
  }
}
