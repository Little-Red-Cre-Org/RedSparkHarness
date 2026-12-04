/**
 * End-to-end tests for dsh-mcp-client. Exercises the REAL MCP protocol against:
 * 1. A self-written fixture server over stdio (controlled edge cases)
 * 2. @modelcontextprotocol/server-everything (official integration test server)
 * 3. @modelcontextprotocol/server-filesystem (real filesystem operations)
 * 4. An in-process StreamableHTTPServerTransport server over Streamable HTTP
 *
 * No API key needed — all servers are local/keyless.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { NativeLocalAttachmentStore } from '@redspark/rsh-attachment-local/native'
import { LocalAttachmentBackend } from '@redspark/rsh-attachment-local/backend'
import { publicToolName } from '../src/tool-core.ts'
import type { Config } from '../src/types.ts'
import { nativeToolFixture, selectModel } from './native-fixture.ts'

const fixtureServerPath = fileURLToPath(new URL('./fixture-server.ts', import.meta.url))

// Resolve package-local .bin for pnpm-hoisted MCP server binaries.
const packageDir = fileURLToPath(new URL('..', import.meta.url))
const localBin = join(packageDir, 'node_modules', '.bin')

// ---- Helpers ----

type Fixture = ReturnType<typeof nativeToolFixture>

function mountImageRegistry(rshHome: string) {
  const attachments = new NativeLocalAttachmentStore(new LocalAttachmentBackend({ rshHome }))
  const fixture = nativeToolFixture({
    attachments,
    model: {
      async resolveModel(provider, model) {
        return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
      },
      stream() { throw new Error('MCP image tests do not stream') },
    },
  })
  selectModel(fixture.session, 'vision')
  return {
    ...fixture,
    attachments,
    async dispose() {
      try { await fixture.dispose() } finally { await attachments.close() }
    },
  }
}

function sleep(ms: number): Promise<void> {
  const gate: PromiseWithResolvers<void> = Promise.withResolvers()
  setTimeout(gate.resolve, ms)
  return gate.promise
}

interface FixtureServerStart {
  event: 'start'
  pid: number
  nonce: string
}

async function readFixtureServerStarts(path: string): Promise<FixtureServerStart[]> {
  const lines = (await readFile(path, 'utf8')).split(/\r?\n/).filter(line => line.length > 0)
  return lines.map((line) => {
    const value: unknown = JSON.parse(line)
    if (typeof value !== 'object' || value === null
      || !('event' in value) || value.event !== 'start'
      || !('pid' in value) || typeof value.pid !== 'number' || !Number.isSafeInteger(value.pid) || value.pid < 1
      || !('nonce' in value) || typeof value.nonce !== 'string' || value.nonce.length === 0) {
      throw new Error(`invalid fixture server start record: ${line}`)
    }
    return { event: value.event, pid: value.pid, nonce: value.nonce }
  })
}

function isFixtureProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

async function waitForFixtureProcessExit(pid: number): Promise<void> {
  await vi.waitFor(() => { expect(isFixtureProcessAlive(pid)).toBe(false) }, { timeout: 5_000, interval: 10 })
}

/** Narrow a result content block to its text, failing the test on any other shape. */
function textOf(block: unknown): string {
  if (block && typeof block === 'object' && 'text' in block && typeof block.text === 'string') {
    return block.text
  }
  throw new Error(`expected a text content block, got ${JSON.stringify(block)}`)
}

// ---- Fixture server tests ----

describe('fixture server — controlled scenarios', () => {
  let ctx: ReturnType<typeof mountImageRegistry>
  let home: string

  const fixtureConfig: Config = {
    transport: 'stdio',
    serverName: 'fixture',
    command: process.execPath,
    args: [fixtureServerPath],
    env: {},
    cwd: packageDir,
    toolCallTimeoutMs: 15_000,
    failOnStartupError: false,
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'mcp-image-e2e-'))
    ctx = mountImageRegistry(home)
    await ctx.install(fixtureConfig).ready
  }, 30_000)

  afterAll(async () => {
    if (ctx) await ctx.dispose()
    await rm(home, { recursive: true, force: true })
  })

  it('discovers all fixture tools under the server namespace', () => {
    const schemas = ctx.tools.schemas(ctx.scope)
    const names = schemas.map(s => s.name)
    expect(names).toContain('mcp__fixture__add')
    expect(names).toContain('mcp__fixture__greet')
    expect(names).toContain('mcp__fixture__fail')
    expect(names).toContain('mcp__fixture__image')
    // Raw names are not registered.
    expect(names).not.toContain('add')
  })

  it('normalizes the dotted tool name with a deterministic hash suffix', () => {
    const publicName = publicToolName('fixture', 'admin.reset')
    expect(publicName).toMatch(/^mcp__fixture__admin_reset_[0-9a-f]{12}$/)
    expect(ctx.get(publicName)).toBeDefined()
  })

  it('executes the dotted tool via its normalized public name', async () => {
    const result = await ctx.execute(publicToolName('fixture', 'admin.reset'), {})
    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: 'reset done' })
  })

  it('executes add(2, 3) → "5"', async () => {
    const result = await ctx.execute('mcp__fixture__add', { a: 2, b: 3 })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: '5' })
  })

  it('executes greet("World") → "Hello, World!"', async () => {
    const result = await ctx.execute('mcp__fixture__greet', { name: 'World' })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: 'Hello, World!' })
  })

  it('rejects fail() with the server diagnostic', async () => {
    await expect(ctx.execute('mcp__fixture__fail', {})).rejects.toThrow(/something went wrong/i)
  })

  it('executes image() → ordered durable image content', async () => {
    const result = await ctx.execute('mcp__fixture__image', {})
    expect(result.isError).toBe(false)
    expect(result.content).toHaveLength(3)
    expect(result.content[0]).toEqual({ type: 'text', text: 'Here is an image:' })
    expect(result.content[2]).toEqual({ type: 'text', text: 'End of image.' })
    const image = result.content[1]
    if (image?.type !== 'image') throw new Error(`expected an image block, got ${JSON.stringify(image)}`)
    expect(image.attachment).toMatchObject({ mediaType: 'image/png', width: 1, height: 1 })
    const stored = await ctx.attachments.readImage(image.attachment)
    expect(stored.data.byteLength).toBe(image.attachment.bytes)
    if (result.isError) throw new Error('expected MCP image success')
    expect(JSON.stringify(result.value)).toContain('iVBORw0KGgo')
    expect(JSON.stringify(result.content)).not.toContain('iVBORw0KGgo')
  })
})

describe('fixture server — duplicate serverName', () => {
  it('rejects a second instance with the same serverName on one root', async () => {
    const ctx = nativeToolFixture()
    const config: Config = {
      transport: 'stdio',
      serverName: 'dup',
      command: process.execPath,
      args: [fixtureServerPath],
      env: {},
      cwd: packageDir,
      toolCallTimeoutMs: 15_000,
      failOnStartupError: false,
    }
    await ctx.install(config).ready

    await expect(ctx.install(config).ready).rejects.toThrow(/duplicate visible serverName dup/)

    await ctx.dispose()
  }, 30_000)

  it('rejects activation when discovery repeats a cursor over the wire', async () => {
    const ctx = nativeToolFixture()
    const server = fileURLToPath(new URL('./fixtures/repeated-cursor-server.ts', import.meta.url))
    try {
      await expect(ctx.install({
        transport: 'stdio', serverName: 'pagination-cycle', command: process.execPath,
        args: [server], cwd: packageDir, env: {}, toolCallTimeoutMs: 15_000,
        failOnStartupError: true, reconnect: { enabled: false },
      }).ready).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/repeated.*cursor/) as unknown },
      })
      expect(ctx.tools.schemas(ctx.scope)).toEqual([])
    } finally {
      await ctx.dispose()
    }
  }, 30_000)
})

describe('fixture server — disposal', () => {
  it('disposes cleanly without error', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mcp-dispose-e2e-'))
    const lifecycleFile = join(home, 'starts.jsonl')
    await writeFile(lifecycleFile, '')
    const ctx = nativeToolFixture()
    try {
      await ctx.install({
        transport: 'stdio',
        serverName: 'fixture',
        command: process.execPath,
        args: [fixtureServerPath],
        env: { MCP_FIXTURE_LIFECYCLE_FILE: lifecycleFile },
        cwd: packageDir,
        toolCallTimeoutMs: 15_000,
        failOnStartupError: false,
      }).ready
      await vi.waitFor(async () => { expect(await readFixtureServerStarts(lifecycleFile)).toHaveLength(1) },
        { timeout: 5_000, interval: 10 })
      const [started] = await readFixtureServerStarts(lifecycleFile)
      if (started === undefined) throw new Error('fixture server did not publish its PID')

      expect(ctx.get('mcp__fixture__add')).toBeDefined()
      expect(ctx.tools.schemas(ctx.scope).length).toBeGreaterThanOrEqual(4)

      await ctx.dispose()
      expect(isFixtureProcessAlive(started.pid)).toBe(false)
    } finally {
      await ctx.dispose()
      const starts = await readFixtureServerStarts(lifecycleFile)
      for (const start of starts) await waitForFixtureProcessExit(start.pid)
      await rm(home, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('fixture server — crash recovery', () => {
  function crashConfig(serverName: string, reconnect: NonNullable<Config['reconnect']>, env: Record<string, string> = {}): Config {
    return {
      transport: 'stdio',
      serverName,
      command: process.execPath,
      args: [fixtureServerPath],
      env,
      cwd: packageDir,
      toolCallTimeoutMs: 15_000,
      failOnStartupError: false,
      reconnect,
    }
  }

  it('auto-reconnects after a stdio crash and serves tool calls again', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mcp-crash-e2e-'))
    const lifecycleFile = join(home, 'starts.jsonl')
    await writeFile(lifecycleFile, '')
    const ctx = nativeToolFixture()
    try {
      await ctx.install(crashConfig('crashy', { initialDelayMs: 50, maxDelayMs: 500, maxAttempts: 40 },
        { MCP_FIXTURE_LIFECYCLE_FILE: lifecycleFile })).ready
      await vi.waitFor(async () => { expect(await readFixtureServerStarts(lifecycleFile)).toHaveLength(1) },
        { timeout: 5_000, interval: 10 })
      const [firstStart] = await readFixtureServerStarts(lifecycleFile)
      if (firstStart === undefined) throw new Error('first fixture generation did not publish its PID')
      expect(isFixtureProcessAlive(firstStart.pid)).toBe(true)

      const before = await ctx.execute('mcp__crashy__add', { a: 2, b: 3 })
      expect(textOf(before.content[0])).toBe('5')

      const crash = await ctx.execute('mcp__crashy__crash', {})
      expect(crash.isError).toBe(false)
      await waitForFixtureProcessExit(firstStart.pid)

      await vi.waitFor(async () => {
        const after = await ctx.execute('mcp__crashy__add', { a: 20, b: 22 })
        expect(after.isError).toBe(false)
        expect(textOf(after.content[0])).toBe('42')
      }, { timeout: 15_000, interval: 250 })

      await vi.waitFor(async () => { expect(await readFixtureServerStarts(lifecycleFile)).toHaveLength(2) },
        { timeout: 15_000, interval: 10 })
      const [, recoveredStart] = await readFixtureServerStarts(lifecycleFile)
      if (recoveredStart === undefined) throw new Error('reconnected fixture generation did not publish its PID')
      expect(recoveredStart.nonce).not.toBe(firstStart.nonce)
      const addEntries = ctx.tools.schemas(ctx.scope).map(s => s.name).filter(name => name === 'mcp__crashy__add')
      expect(addEntries).toHaveLength(1)

      await ctx.dispose()
      expect(isFixtureProcessAlive(recoveredStart.pid)).toBe(false)
    } finally {
      await ctx.dispose()
      const starts = await readFixtureServerStarts(lifecycleFile)
      for (const start of starts) await waitForFixtureProcessExit(start.pid)
      await rm(home, { recursive: true, force: true })
    }
  }, 30_000)

  it('plugin unload during an outage stops reconnection and unregisters tools', async () => {
    const ctx = nativeToolFixture()
    const installation = ctx.install(crashConfig('ephemeral', { initialDelayMs: 8_000, maxDelayMs: 8_000, maxAttempts: 5 }))
    await installation.ready

    const crash = await ctx.execute('mcp__ephemeral__crash', {})
    expect(crash.isError).toBe(false)

    // Give the transport close a moment to land the supervisor in its 8s
    // backoff wait, then unload: disposal must not sit out the backoff.
    await sleep(300)
    const started = Date.now()
    await installation.dispose()
    expect(Date.now() - started).toBeLessThan(4_000)

    expect(ctx.get('mcp__ephemeral__add')).toBeUndefined()
    expect(ctx.get('mcp__ephemeral__add')).toBeUndefined()

    await ctx.dispose()
  }, 30_000)
})

// ---- @modelcontextprotocol/server-everything ----

describe('server-everything — official test server', () => {
  let ctx: Fixture

  const config: Config = {
    transport: 'stdio',
    serverName: 'everything',
    command: join(localBin, 'mcp-server-everything'),
    args: ['stdio'],
    env: {},
    cwd: '',
    toolCallTimeoutMs: 30_000,
    failOnStartupError: true,
  }

  beforeAll(async () => {
    ctx = nativeToolFixture()
    await ctx.install(config).ready
  }, 60_000)

  afterAll(async () => {
    if (ctx) await ctx.dispose()
  })

  it('discovers tools from server-everything', () => {
    const schemas = ctx.tools.schemas(ctx.scope)
    const names = schemas.map(s => s.name)
    expect(names).toContain('mcp__everything__echo')
    expect(names).toContain('mcp__everything__get-sum')
    expect(names).toContain('mcp__everything__get-tiny-image')
    expect(names.length).toBeGreaterThanOrEqual(8)
  })

  it('executes echo({ message: "hello" }) → "Echo: hello"', async () => {
    const result = await ctx.execute('mcp__everything__echo', { message: 'hello' })
    expect(result.isError).toBe(false)
    expect(textOf(result.content[0])).toBe('Echo: hello')
  })

  it('executes get-sum({ a: 3, b: 7 }) → contains "10"', async () => {
    const result = await ctx.execute('mcp__everything__get-sum', { a: 3, b: 7 })
    expect(result.isError).toBe(false)
    expect(textOf(result.content[0])).toContain('10')
  })

  it('rejects inputs outside the server-advertised numeric bounds', async () => {
    await expect(ctx.execute('mcp__everything__get-resource-links', { count: 0 })).rejects.toThrow('must be at least 1')
    await expect(ctx.execute('mcp__everything__get-resource-links', { count: 11 })).rejects.toThrow('must be at most 10')
  })

  it('executes get-tiny-image → explicit refusal without a durable route', async () => {
    const result = await ctx.execute('mcp__everything__get-tiny-image', {})
    expect(result.isError).toBe(false)
    expect(result.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('[image unavailable: image/png; no attachment store is mounted;')
  })
})

// ---- @modelcontextprotocol/server-filesystem ----

describe('server-filesystem — real filesystem operations', () => {
  let ctx: Fixture
  let tempDir: string

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'mcp-fs-e2e-'))

    ctx = nativeToolFixture()
    const config: Config = {
      transport: 'stdio',
      serverName: 'filesystem',
      command: join(localBin, 'mcp-server-filesystem'),
      args: [tempDir],
      env: {},
      cwd: '',
      toolCallTimeoutMs: 30_000,
      failOnStartupError: true,
    }
    await ctx.install(config).ready
  }, 60_000)

  afterAll(async () => {
    if (ctx) await ctx.dispose()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('discovers filesystem tools', () => {
    const schemas = ctx.tools.schemas(ctx.scope)
    const names = schemas.map(s => s.name)
    expect(names).toContain('mcp__filesystem__read_file')
    expect(names).toContain('mcp__filesystem__write_file')
    expect(names).toContain('mcp__filesystem__list_directory')
  })

  it('rejects empty path lists before invoking read_multiple_files', async () => {
    await expect(ctx.execute('mcp__filesystem__read_multiple_files', { paths: [] })).rejects.toThrow('item count must be at least 1')
  })

  it('write_file + read_file round-trip', async () => {
    const filePath = join(tempDir, 'test.txt')
    const content = 'Hello from MCP e2e test!'

    const writeResult = await ctx.execute('mcp__filesystem__write_file', { path: filePath, content })
    expect(writeResult.isError).toBe(false)

    // Assert the filesystem effect independently of the tool result.
    const onDisk = await readFile(filePath, 'utf8')
    expect(onDisk).toBe(content)

    const readResult = await ctx.execute('mcp__filesystem__read_file', { path: filePath })
    expect(readResult.isError).toBe(false)
    expect(textOf(readResult.content[0])).toContain(content)
  })

  it('list_directory shows written file', async () => {
    await writeFile(join(tempDir, 'listed.txt'), 'listed')

    const result = await ctx.execute('mcp__filesystem__list_directory', { path: tempDir })
    expect(result.isError).toBe(false)
    expect(textOf(result.content[0])).toContain('listed.txt')
  })
})

// ---- Streamable HTTP transport ----

describe('streamable-http — in-process MCP server', () => {
  let ctx: Fixture
  let httpServer: Server
  let baseUrl: string
  /** Authorization header values observed by the HTTP server, in arrival order. */
  const seenAuth: Array<string | undefined> = []

  /**
   * Stateless Streamable HTTP endpoint: a fresh McpServer + server transport
   * per request (the SDK's documented stateless pattern — no session id, no
   * SSE stream to keep). The tool set mirrors a minimal fixture server.
   */
  async function handleMcpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    seenAuth.push(req.headers.authorization)
    const server = new McpServer(
      { name: 'http-fixture', version: '1.0.0' },
      { capabilities: { tools: {} } },
    )
    server.registerTool('ping', {
      description: 'Replies pong.',
      inputSchema: {},
    }, async () => ({
      content: [{ type: 'text', text: 'pong' }],
    }))
    server.registerTool('shout', {
      description: 'Upper-cases a message.',
      inputSchema: { message: z.string().describe('Message to upper-case') },
    }, async args => ({
      content: [{ type: 'text', text: args.message.toUpperCase() }],
    }))
    // Stateless mode: sessionIdGenerator ABSENT (the runtime treats absent and
    // explicit-undefined identically; exactOptionalPropertyTypes forbids the
    // SDK-documented explicit `sessionIdGenerator: undefined` spelling).
    const transport = new StreamableHTTPServerTransport({})
    res.on('close', () => { void transport.close(); void server.close() })
    // Same exactOptionalPropertyTypes mismatch the client transport factory
    // documents (src/transport.ts): the SDK types optional callbacks without
    // `| undefined`. The SDK constructed the object; the cast is safe.
    await server.connect(transport as Transport)
    await transport.handleRequest(req, res)
  }

  beforeAll(async () => {
    httpServer = createServer((req, res) => {
      handleMcpRequest(req, res).catch((error: unknown) => {
        res.writeHead(500).end(String(error))
      })
    })
    const listening: PromiseWithResolvers<void> = Promise.withResolvers()
    httpServer.listen(0, '127.0.0.1', listening.resolve)
    await listening.promise
    const address = httpServer.address()
    if (address === null || typeof address === 'string') throw new Error(`expected a TCP AddressInfo, got ${String(address)}`)
    baseUrl = `http://127.0.0.1:${address.port}/mcp`

    ctx = nativeToolFixture()
    const config: Config = {
      transport: 'streamable-http',
      serverName: 'web',
      url: baseUrl,
      headers: { Authorization: 'Bearer e2e-test-token' },
      toolCallTimeoutMs: 15_000,
      failOnStartupError: false,
    }
    await ctx.install(config).ready
  }, 30_000)

  afterAll(async () => {
    if (ctx) await ctx.dispose()
    const closed: PromiseWithResolvers<void> = Promise.withResolvers()
    httpServer.close(() => { closed.resolve() })
    await closed.promise
  })

  it('discovers tools under the server namespace over HTTP', () => {
    const names = ctx.tools.schemas(ctx.scope).map(s => s.name)
    expect(names).toContain('mcp__web__ping')
    expect(names).toContain('mcp__web__shout')
  })

  it('executes ping() → "pong" over HTTP', async () => {
    const result = await ctx.execute('mcp__web__ping', {})
    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: 'pong' })
  })

  it('executes shout({ message }) with args over HTTP', async () => {
    const result = await ctx.execute('mcp__web__shout', { message: 'quiet' })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: 'QUIET' })
  })

  it('sends configured headers on every HTTP request', () => {
    expect(seenAuth.length).toBeGreaterThan(0)
    for (const auth of seenAuth) expect(auth).toBe('Bearer e2e-test-token')
  })
})
