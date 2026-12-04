/** Native OpenTelemetry wire and feedback-authorization tests. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base'
import { getOrCreateAnonymousUserId } from '@redspark/rsh-anonymous-user-id'
import { createAssistantMessage } from '@redspark/rsh-llm/native'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, type SessionHeader } from '@redspark/rsh-session/native'
import { plugin, SessionTelemetryMode } from '../src/native.ts'
import { openTelemetry } from './commit-fixture.ts'

interface Capture {
  headers: import('node:http').IncomingHttpHeaders
  body: OtlpLogsRequest
}

/** Just the slice of ExportLogsServiceRequest JSON these assertions touch. */
interface OtlpLogsRequest {
  resourceLogs: {
    resource: { attributes: { key: string; value: { stringValue?: string } }[] }
    scopeLogs: {
      scope: { name: string }
      logRecords: {
        timeUnixNano: string
        severityNumber: number
        severityText: string
        attributes?: { key: string; value: Record<string, unknown> }[]
        body?: unknown
      }[]
    }[]
  }[]
}

const servers: Server[] = []

// The backend resolves the harness home's anonymous user id at construction;
// pin RSH_HOME to a temp dir so the suite never touches the ambient ~/.dsh.
let tempHome: string
let previousRshHome: string | undefined
beforeAll(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'dsh-otel-home-'))
  previousRshHome = process.env.RSH_HOME
  process.env.RSH_HOME = tempHome
})
afterAll(() => {
  if (previousRshHome === undefined) delete process.env.RSH_HOME
  else process.env.RSH_HOME = previousRshHome
  rmSync(tempHome, { recursive: true, force: true })
})

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})

async function mockCollector(
  beforeRespond?: (requestIndex: number) => Promise<void> | void,
): Promise<{ url: string; captures: Capture[] }> {
  const captures: Capture[] = []
  let requestIndex = 0
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk as Buffer))
    request.on('end', () => {
      const index = requestIndex++
      void (async () => {
        await beforeRespond?.(index)
        const raw = Buffer.concat(chunks)
        const body = request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
        captures.push({
          headers: request.headers,
          body: JSON.parse(body.toString()) as OtlpLogsRequest,
        })
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      })()
    })
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { url: `http://127.0.0.1:${address.port}/v1/logs`, captures }
}

function allRecords(captures: Capture[]) {
  return captures.flatMap(c => c.body.resourceLogs.flatMap(r => r.scopeLogs.flatMap(s =>
    s.logRecords.map(record => ({ scope: s.scope.name, record })))))
}

function eventTypes(captures: Capture[]): string[] {
  return allRecords(captures).flatMap(({ record }) =>
    record.attributes?.flatMap(attribute =>
      attribute.key === 'event.type' && typeof attribute.value['stringValue'] === 'string'
        ? [attribute.value['stringValue']]
        : []) ?? [])
}

describe('Native OpenTelemetry wire', () => {
  it('ships only the submitted prefix through the real SDK pipeline', async () => {
    const { url, captures } = await mockCollector()
    const provider = await openTelemetry({ exporter: { url, headers: { authorization: 'Bearer test-token' } } })
    const id = SessionId('wire')
    const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, cwd: '/tmp/w' })
    session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('turn/start', { turn: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'first complete chunksecond complete chunk' }],
        source: { provider: 'mock', model: 'mock' },
      }),
      stream: [
        {
          type: 'text-chunks',
          time0: 1_000,
          index: 0,
          dt: [7],
          texts: ['first complete chunk', 'second complete chunk'],
        },
        { type: 'chunk', time: 1_007, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } } })
    provider.telemetry.emit({
      channel: 'ledger',
      time: Date.now(),
      severity: 'info',
      attributes: { 'session.id': 'wire', 'event.type': 'manual', 'event.seq': 99 },
      body: { direct: true },
    })
    session.append('feedback/record', { text: 'explicit report' })
    try {
      await provider.submit(session)
    } finally {
      await provider.close()
    }

    expect(captures.length).toBeGreaterThan(0)
    const first = captures[0]!
    const authorization: string | undefined = first.headers.authorization
    expect(authorization).toBe('Bearer test-token')

    const resource = first.body.resourceLogs[0]!.resource.attributes
    expect(resource).toContainEqual({ key: 'service.name', value: { stringValue: 'redspark-harness' } })
    expect(resource).toContainEqual({ key: 'user.id', value: { stringValue: getOrCreateAnonymousUserId() } })

    const records = allRecords(captures)
    const ledger = records.filter(r => r.scope === '@redspark/rsh-session-telemetry-otel')
    const ops = records.filter(r => r.scope === '@redspark/rsh-session-telemetry-otel/ops')

    const start = ledger.find(r => r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'turn/start'))
    expect(start).toBeDefined()
    expect(start?.record.severityNumber).toBe(9)
    expect(BigInt(start!.record.timeUnixNano)).toBe(BigInt(session.snapshotEvents().find(event => event.type === 'turn/start')!.time) * 1_000_000n)
    expect(start?.record.attributes).toContainEqual({
      key: 'session.format_version',
      value: { intValue: SESSION_FORMAT_VERSION },
    })
    expect(start?.record.attributes).toContainEqual({ key: 'session.cwd', value: { stringValue: '/tmp/w' } })

    const end = ledger.find(r => r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'turn/end'))
    expect(end?.record.severityNumber).toBe(17)
    expect(end?.record.severityText).toBe('ERROR')
    const assistant = ledger.find(r =>
      r.record.attributes?.some(a => a.key === 'event.type' && a.value.stringValue === 'assistant/message'))
    const body = assistant?.record.body as {
      kvlistValue: { values: { key: string; value: unknown }[] }
    }
    expect(body.kvlistValue.values.find(value => value.key === 'stream')?.value).toEqual({
      arrayValue: {
        values: [
          {
            kvlistValue: {
              values: [
                { key: 'type', value: { stringValue: 'text-chunks' } },
                { key: 'time0', value: { intValue: 1_000 } },
                { key: 'index', value: { intValue: 0 } },
                { key: 'dt', value: { arrayValue: { values: [{ intValue: 7 }] } } },
                {
                  key: 'texts',
                  value: {
                    arrayValue: {
                      values: [
                        { stringValue: 'first complete chunk' },
                        { stringValue: 'second complete chunk' },
                      ],
                    },
                  },
                },
              ],
            },
          },
          {
            kvlistValue: {
              values: [
                { key: 'type', value: { stringValue: 'chunk' } },
                { key: 'time', value: { intValue: 1_007 } },
                {
                  key: 'chunk',
                  value: {
                    kvlistValue: {
                      values: [
                        { key: 'type', value: { stringValue: 'finish' } },
                        {
                          key: 'reason',
                          value: { kvlistValue: { values: [{ key: 'kind', value: { stringValue: 'stop' } }] } },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    })
    expect(eventTypes(captures)).not.toContain('manual')
    expect(eventTypes(captures)).toEqual(session.snapshotEvents().map(event => event.type))
    expect(ops).toHaveLength(0)
  })

  it('passes compression through and sends only the newly authorized suffix', async () => {
    const { url, captures } = await mockCollector()
    const provider = await openTelemetry({
      exporter: { url, compression: CompressionAlgorithm.GZIP },
      processor: { scheduledDelayMillis: 1 },
    })
    const session = Session.create(SessionId('feedback-suffix'))
    session.append('turn/start', { turn: 1 })
    session.append('feedback/record', { text: 'first report' })
    try {
      await provider.submit(session)
      await expect.poll(() => eventTypes(captures)).toEqual(['turn/start', 'feedback/record'])
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await provider.submit(session)
      session.append('feedback/record', { text: 'second report' })
      await provider.submit(session)
      await provider.submit(session)
      session.append('turn/start', { turn: 2 })
    } finally {
      await provider.close()
    }
    expect(captures[0]?.headers['content-encoding']).toBe('gzip')
    expect(eventTypes(captures)).toEqual(['turn/start', 'feedback/record', 'turn/end', 'feedback/record'])
    const wire = JSON.stringify(captures)
    expect(wire).toContain('first report')
    expect(wire).toContain('second report')
  })

  it('requires new own feedback for inherited records', async () => {
    const { url, captures } = await mockCollector()
    const provider = await openTelemetry({ exporter: { url } })
    const parent = Session.create(SessionId('feedback-parent'))
    parent.append('feedback/record', { text: 'parent report' })
    const inherited = parent.snapshotEvents()
    const id = SessionId('feedback-child')
    const header: SessionHeader = { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: true, parentSession: parent.id }
    const child = Session.fromRestore(id, inherited, header, SessionLogOffset(inherited.length), 'detached')
    try {
      await provider.submit(child)
    } finally {
      await provider.close()
    }
    expect(captures).toEqual([])
  })

  it('bounds SDK shutdown while preserving Native Host cleanup', async () => {
    const arrived = Promise.withResolvers<undefined>()
    const unpause = Promise.withResolvers<undefined>()
    const { url, captures } = await mockCollector(async () => {
      arrived.resolve(undefined)
      await unpause.promise
    })
    const provider = await openTelemetry({ exporter: { url, timeoutMillis: 5_000 },
      processor: { scheduledDelayMillis: 1 }, shutdownTimeoutMillis: 100 })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const session = Session.create(SessionId('shutdown-deadline'))
      session.append('feedback/record', { text: 'Slow report.' })
      await provider.submit(session)
      await arrived.promise
      await expect(provider.telemetry.shutdown()).rejects.toThrow('exporter shutdown exceeded 100ms')
      expect(captures).toHaveLength(0)
      await expect(provider.close()).resolves.toBeUndefined()
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('exporter shutdown exceeded 100ms'))
    } finally {
      unpause.resolve(undefined)
      warning.mockRestore()
      await provider.close()
    }
    await expect.poll(() => captures.length).toBe(1)
  })

  it('refuses unsupported sharing modes before starting a transport', () => {
    expect(() => plugin.resolve({ mode: 'FULL' })).toThrow('Invalid option')
  })

  it.each([
    [{}, 'exporter.url is required'],
    [{ exporter: { url: 'file:///tmp/telemetry' } }, 'exporter.url must use http or https'],
    [{ exporter: { url: 'http://127.0.0.1' }, processor: { maxExportBatchSize: 0 } }, 'processor.maxExportBatchSize'],
    [{ exporter: { url: 'http://127.0.0.1' }, shutdownTimeoutMillis: 2_147_483_648 }, 'shutdownTimeoutMillis'],
  ])('refuses invalid uploading settings %j', async (settings, message) => {
    await expect(openTelemetry(settings)).rejects.toThrow(message)
  })

  it('leaves feedback local in disabled mode even with invalid transport settings', async () => {
    const provider = await openTelemetry({ mode: SessionTelemetryMode.DISABLED, exporter: { url: 'invalid' }, shutdownTimeoutMillis: -1 })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const session = Session.create(SessionId('disabled-feedback'))
      session.append('feedback/record', { text: 'local only' })
      await provider.submit(session)
      expect(provider.telemetry.sharing).toBe('disabled')
      expect(warning).toHaveBeenCalledWith('session-telemetry: recorded feedback is not uploaded because telemetry is disabled')
    } finally {
      warning.mockRestore()
      await provider.close()
    }
  })
})
