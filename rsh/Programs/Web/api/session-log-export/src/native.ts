/** Native Host provider for the shared session-log archive stream. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution/active-session-protocol'
import { SessionId } from '@redspark/rsh-session/native'
import { brandString } from '@redspark/rsh-brand'
import type { CommandDefinitionId } from '@redspark/rsh-commands/native-types'
import type {} from '@redspark/rsh-client-connection/native-host'
import {
  DEFAULT_SESSION_LOG_COMPRESSION_LEVEL,
  readSessionLogAfterFlush,
  streamSessionLogZipManaged,
} from './archive.ts'
import type { ManagedSessionLogZip, SessionLogArchivePorts, SessionLogCompressionLevel } from './archive.ts'
import { sessionLogZipFilename } from './archive.ts'

/** One prepared Native Host export; the caller owns the returned stream. */
export interface NativeSessionLogArchive {
  readonly filename: string
  readonly stream: ReadableStream<Uint8Array>
}

/** Options for one canonical Session archive. */
export interface NativeSessionLogArchiveOptions {
  readonly includeDescendants: boolean
  readonly signal?: AbortSignal
}

/** Public Host capability used by transport adapters to stream Session archives. */
export interface NativeSessionLogExportOperations {
  /**
   * Flush the exact live Session owner, then read its canonical stored log and prepare the ZIP stream.
   * @param sessionId - target Session id.
   * @param options - descendant inclusion and optional cancellation.
   * @returns archive metadata and stream, or `undefined` when the root log does not exist.
   * @throws when a persistence, lineage, or attachment operation fails, or a live owner changes during its read.
   */
  createArchive(
    sessionId: SessionId,
    options: NativeSessionLogArchiveOptions,
  ): Promise<NativeSessionLogArchive | undefined>
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { sessionLogExport: NativeSessionLogExportOperations }
}

/** Native Session archive service with admission and stream-producer drain on disposal. */
class NativeSessionLogExportService implements NativeSessionLogExportOperations {
  private readonly abort = new AbortController()
  private readonly operations = new Set<Promise<unknown>>()
  private readonly producers = new Set<ManagedSessionLogZip>()
  private closing = false
  private closePromise: Promise<void> | undefined

  /** @param ports - selected Native Session, persistence, and attachment operations. */
  constructor(
    private readonly ports: SessionLogArchivePorts,
    private readonly compressionLevel: SessionLogCompressionLevel,
    private readonly hostSignal: AbortSignal,
  ) {}

  createArchive(
    sessionId: SessionId,
    options: NativeSessionLogArchiveOptions,
  ): Promise<NativeSessionLogArchive | undefined> {
    return this.readRoot(sessionId, options.signal, (rootContent, signal) => {
      const producer = streamSessionLogZipManaged(
        this.ports, rootContent, sessionId, options.includeDescendants, this.compressionLevel, signal,
      )
      this.producers.add(producer)
      void producer.done.then(() => this.producers.delete(producer))
      return { filename: sessionLogZipFilename(sessionId), stream: producer.stream }
    })
  }

  /** Validate the root read and return its archive filename without starting a producer. */
  prepareArchive(sessionId: SessionId, signal: AbortSignal): Promise<string | undefined> {
    return this.readRoot(sessionId, signal, () => sessionLogZipFilename(sessionId))
  }

  private readRoot<T>(
    sessionId: SessionId,
    callerSignal: AbortSignal | undefined,
    consume: (content: string, signal: AbortSignal) => T,
  ): Promise<T | undefined> {
    if (this.closing || this.hostSignal.aborted) {
      return Promise.reject(new Error('session-log-export: provider is closing'))
    }
    const signal = AbortSignal.any([this.abort.signal, this.hostSignal, ...callerSignal === undefined ? [] : [callerSignal]])
    const operation = Promise.resolve().then(async () => {
      signal.throwIfAborted()
      const rootContent = await readSessionLogAfterFlush(this.ports, sessionId, signal)
      signal.throwIfAborted()
      return rootContent === undefined ? undefined : consume(rootContent, signal)
    })
    this.operations.add(operation)
    const release = (): void => { this.operations.delete(operation) }
    void operation.then(release, release)
    return operation
  }

  /** Stop admission, cancel streams, and await every accepted read and ZIP producer.
   * @returns completion after all accepted work has drained.
   */
  close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise
    this.closing = true
    const reason = new Error('session-log-export: provider is closing')
    this.abort.abort(reason)
    const producers = [...this.producers]
    for (const producer of producers) producer.cancel(reason)
    const operations = [...this.operations]
    this.closePromise = Promise.allSettled([
      ...operations,
      ...producers.map(producer => producer.done),
    ]).then(() => {})
    return this.closePromise
  }
}

function resolveCompressionLevel(input: unknown): SessionLogCompressionLevel {
  if (input === undefined) return DEFAULT_SESSION_LOG_COMPRESSION_LEVEL
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('session-log-export: configuration must be an object')
  }
  const config = input as Record<string, unknown>
  if (Object.keys(config).some(key => key !== 'compressionLevel')) {
    throw new Error('session-log-export: unknown configuration field')
  }
  const value = config['compressionLevel']
  if (value === undefined) return DEFAULT_SESSION_LOG_COMPRESSION_LEVEL
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9) {
    throw new Error('session-log-export: compressionLevel must be an integer from 0 through 9')
  }
  return value as SessionLogCompressionLevel
}

function createFlushPort(active: NativeActiveSessionOperations): SessionLogArchivePorts['flushLiveSession'] {
  return async (id, signal) => {
    signal?.throwIfAborted()
    const matches = active.owners().filter(owner => owner.session.id === id)
    if (matches.length > 1) throw new Error(`session-log-export: multiple active owners for ${id}`)
    const owner = matches[0]
    if (owner === undefined) {
      return () => {
        if (active.owners().some(current => current.session.id === id)) {
          throw new Error(`session-log-export: active owner changed while reading ${id}`)
        }
      }
    }
    await owner.flush()
    signal?.throwIfAborted()
    if (!owner.writerAvailable || active.owner(owner.agent, owner.session) !== owner) {
      throw new Error(`session-log-export: active owner changed while flushing ${id}`)
    }
    return () => {
      if (!owner.writerAvailable || active.owner(owner.agent, owner.session) !== owner) {
        throw new Error(`session-log-export: active owner changed while reading ${id}`)
      }
    }
  }
}

const SESSION_LOG_EXPORT_PATH = '/api/session.export'

async function archiveResponse(request: Request, service: NativeSessionLogExportService): Promise<Response> {
  const query = new URL(request.url).searchParams
  const id = query.get('sessionId')
  const includeDescendants = query.get('includeDescendants')
  const head = request.method === 'HEAD'
  const failure = (message: string, status: number): Response => new Response(head ? null : message, { status })
  if (id === null || id.length === 0 || (includeDescendants !== null && includeDescendants !== 'true' && includeDescendants !== 'false')) {
    return failure('missing or invalid sessionId query parameter', 400)
  }
  const sessionId = SessionId(id)
  try {
    const archive = head ? undefined : await service.createArchive(sessionId, {
      includeDescendants: includeDescendants === 'true', signal: request.signal,
    })
    const filename = head ? await service.prepareArchive(sessionId, request.signal) : archive?.filename
    if (filename === undefined) return failure('session not found', 404)
    return new Response(archive?.stream ?? null, { headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${filename}"`,
    } })
  } catch {
    request.signal.throwIfAborted()
    // Storage errors may include host paths. The response exposes only the failure category.
    return failure('session log export failed to read the stored log', 500)
  }
}

/** Native Provider selected by a Host composition with the canonical query and storage providers. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-session-log-export',
  targets: ['host'],
  requires: ['sessionQuery', 'sessionPersistence', 'attachments', 'activeSessions'],
  optional: ['hostConnection', 'commands'],
  provides: ['sessionLogExport'],
  resolve(input) {
    const compressionLevel = resolveCompressionLevel(input)
    return (context) => {
      const active = context.require('activeSessions')
      const ports: SessionLogArchivePorts = {
        sessionQuery: context.require('sessionQuery'),
        sessionPersistence: context.require('sessionPersistence'),
        attachments: context.require('attachments'),
        flushLiveSession: createFlushPort(active),
      }
      const service = new NativeSessionLogExportService(ports, compressionLevel, context.signal)
      context.own(() => service.close())
      context.provide('sessionLogExport', service)
      const connection = context.optional('hostConnection')
      if (connection === undefined) return
      context.effect(connection.fetch.register({
        path: SESSION_LOG_EXPORT_PATH,
        methods: ['GET', 'HEAD'],
        requestBody: 'buffered',
        fetch: request => archiveResponse(request, service),
      }))
      const commands = context.optional('commands')
      if (commands !== undefined) context.effect(commands.register({
        definitionId: brandString<CommandDefinitionId>('@redspark/rsh-session-log-export'),
        name: 'export',
        description: 'Download this Session log as a ZIP archive',
        handler: invocation => Promise.resolve(invocation.rawInput.trim().length === 0
          ? { kind: 'success', text: 'Session log download requested.' }
          : { kind: 'error', text: 'The Web /export command does not accept a path.' }),
      }))
    }
  },
}
