/** Native MCP activation, namespace ownership and generation replacement. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type { Config } from '../src/types.ts'
import { nativeToolFixture } from './native-fixture.ts'

// ---- Mock MCP SDK ----

// vi.mock factories are hoisted above every import/const, so the mock fns and
// class must be created inside vi.hoisted to exist when the factories run.
const { mockConnect, mockClose, mockListTools, mockCallTool, mockSetNotificationHandler, MockClient } = vi.hoisted(() => {
  const mockConnect = vi.fn<() => Promise<void>>()
  const mockClose = vi.fn<() => Promise<void>>()
  const mockListTools = vi.fn<(_params?: Record<string, unknown>) => Promise<unknown>>()
  const mockCallTool = vi.fn<(
    _params?: Record<string, unknown>, _compatibilitySchema?: unknown, _options?: unknown,
  ) => Promise<unknown>>()
  const mockSetNotificationHandler = vi.fn()
  const mockRequest = vi.fn(async (
    request: { method: string; params?: Record<string, unknown> },
    _schema: unknown,
    options?: unknown,
  ): Promise<unknown> => {
    if (request.method === 'tools/list') return await mockListTools(request.params)
    if (request.method === 'tools/call') return await mockCallTool(request.params, undefined, options)
    throw new Error(`unexpected MCP request: ${request.method}`)
  })
  class MockClient {
    connect = mockConnect
    close = mockClose
    listTools = mockListTools
    callTool = mockCallTool
    request = mockRequest
    setNotificationHandler = mockSetNotificationHandler
  }
  return { mockConnect, mockClose, mockListTools, mockCallTool, mockSetNotificationHandler, MockClient }
})

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: MockClient,
}))

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: vi.fn(),
}))

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: vi.fn(),
}))

// vi.mock is hoisted above static imports, so the module under test sees the
// mocked SDK even through a static import.
import { plugin, resolveNativeMcpConfig } from '../src/native.ts'

type Fixture = ReturnType<typeof nativeToolFixture>
const fixtures: Fixture[] = []
function mountRegistry(): Fixture {
  const fixture = nativeToolFixture()
  fixtures.push(fixture)
  return fixture
}
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.dispose() })

const stdioConfig: Config = {
  transport: 'stdio',
  serverName: 'srv',
  command: 'echo',
  args: [],
  env: {},
  cwd: '',
  toolCallTimeoutMs: 60_000,
  failOnStartupError: false,
}

// ---- Tests ----

describe('Native MCP profile settings', () => {
  it('requires tools and resolves optional attachment and model services', () => {
    expect(plugin).toMatchObject({ name: '@redspark/rsh-mcp-client', requires: ['tools'], optional: ['attachments', 'model'] })
  })

  it.each(['bad name!', 'x'.repeat(33), undefined])('rejects invalid server name %j', (serverName) => {
    expect(() => resolveNativeMcpConfig({ ...stdioConfig, serverName })).toThrow(/serverName/)
  })

  it('defaults reconnect and merges validated overrides', () => {
    const resolved = resolveNativeMcpConfig(stdioConfig)
    expect(resolved.reconnect).toEqual({ enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 })
    const partial = resolveNativeMcpConfig({ ...stdioConfig, reconnect: { initialDelayMs: 100 } })
    expect(partial.reconnect).toEqual({ ...resolved.reconnect, initialDelayMs: 100 })
    expect(() => resolveNativeMcpConfig({ ...stdioConfig, reconnect: { maxAttempts: 0 } })).toThrow(/maxAttempts/)
  })
})

describe('Native MCP lifecycle', () => {
  let ctx: Fixture

  beforeEach(() => {
    vi.clearAllMocks()
    mockConnect.mockResolvedValue(undefined)
    mockClose.mockImplementation(function (this: { onclose?: () => void }) {
      this.onclose?.()
      return Promise.resolve()
    })
    mockListTools.mockResolvedValue({
      tools: [{ name: 'remote', description: 'A remote tool', inputSchema: { type: 'object' } }],
      nextCursor: undefined,
    })
    mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] })
    ctx = mountRegistry()
  })

  it('connects, syncs tools under the namespace, and registers a notification handler', async () => {
    await ctx.install(stdioConfig).ready

    expect(mockConnect).toHaveBeenCalled()
    expect(mockListTools).toHaveBeenCalled()
    expect(mockSetNotificationHandler).toHaveBeenCalled()
    expect(ctx.get('mcp__srv__remote')).toBeDefined()
    expect(ctx.get('remote')).toBeUndefined()
  })

  it('keeps the Native installation pending until initial discovery publishes its tools', async () => {
    const connection: PromiseWithResolvers<void> = Promise.withResolvers()
    mockConnect.mockImplementation(async () => {
      await connection.promise
    })
    const installation = ctx.install(stdioConfig)
    let activated = false
    const activation = installation.ready.then(() => { activated = true })

    await vi.waitFor(() => { expect(mockConnect).toHaveBeenCalled() })
    expect(activated).toBe(false)
    expect(ctx.get('mcp__srv__remote')).toBeUndefined()

    connection.resolve()
    await activation
    expect(ctx.get('mcp__srv__remote')).toBeDefined()
    await installation.dispose()
  })

  it('rejects a duplicate serverName at load and leaves the first instance intact', async () => {
    await ctx.install(stdioConfig).ready
    expect(ctx.get('mcp__srv__remote')).toBeDefined()

    await expect(ctx.install(stdioConfig).ready).rejects.toThrow(/duplicate visible serverName srv/)
    expect(ctx.get('mcp__srv__remote')).toBeDefined()
  })

  it('allows one serverName in each unrelated registration scope', async () => {
    const one = new NativeScope(ctx.scope)
    const two = new NativeScope(ctx.scope)
    const first = ctx.install(stdioConfig, one)
    const second = ctx.install(stdioConfig, two)
    await Promise.all([first.ready, second.ready])
    expect(mockConnect).toHaveBeenCalledTimes(2)
    expect(ctx.get('mcp__srv__remote', one)).toBeDefined()
    expect(ctx.get('mcp__srv__remote', two)).toBeDefined()
    expect(ctx.get('mcp__srv__remote')).toBeUndefined()
  })

  it('releases the serverName reservation while the enclosing registry stays live', async () => {
    const first = ctx.install(stdioConfig)
    await first.ready
    await first.dispose()
    expect(ctx.get('mcp__srv__remote')).toBeUndefined()
    const second = ctx.install(stdioConfig)
    await expect(second.ready).resolves.toBeUndefined()
    expect(ctx.get('mcp__srv__remote')).toBeDefined()
  })

  it('holds the namespace while a closing generation still owns its tools', async () => {
    const first = ctx.install(stdioConfig)
    await first.ready
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const release: PromiseWithResolvers<void> = Promise.withResolvers()
    mockClose.mockImplementationOnce(async function (this: { onclose?: () => void }) {
      entered.resolve()
      await release.promise
      this.onclose?.()
    })
    const closing = first.dispose()
    try {
      await entered.promise
      await expect(ctx.install(stdioConfig).ready).rejects.toThrow(/duplicate visible serverName srv/)
    } finally {
      release.resolve()
      await closing
    }
    await expect(ctx.install(stdioConfig).ready).resolves.toBeUndefined()
  })

  it('scopes serverName reservations per app root', async () => {
    const other = mountRegistry()

    const first = ctx.install(stdioConfig).ready
    // Same serverName on a DIFFERENT root is fine.
    const second = other.install(stdioConfig).ready
    await Promise.all([first, second])

    expect(ctx.get('mcp__srv__remote')).toBeDefined()
    expect(other.get('mcp__srv__remote')).toBeDefined()
  })

  it('logs error and registers no tools when connect fails; dispose closes the client', async () => {
    mockConnect.mockRejectedValue(new Error('connection refused'))

    await ctx.install(stdioConfig).ready

    expect(mockListTools).not.toHaveBeenCalled()
    expect(ctx.get('mcp__srv__remote')).toBeUndefined()

    // Disposal cancels the scheduled reconnect attempt: nothing to
    // unregister, close already attempted by the failed attempt, no throw.
    await ctx.dispose()
    expect(mockClose).toHaveBeenCalled()
  })

  it('rejects activation and still closes the client when startup failure is configured as fatal', async () => {
    const cause = new Error('connection refused')
    mockConnect.mockRejectedValue(cause)
    await expect(ctx.install({
      ...stdioConfig,
      failOnStartupError: true,
    }).ready).rejects.toMatchObject({
      message: 'mcp-client(srv): initial connection or tool synchronization failed',
      cause,
    })

    expect(mockListTools).not.toHaveBeenCalled()
    expect(ctx.get('mcp__srv__remote')).toBeUndefined()
    await ctx.dispose()
    expect(mockClose).toHaveBeenCalled()
  })

  it('rejects strict startup when the initial tool generation cannot be registered', async () => {
    ctx.tools.register({
      schema: { name: 'mcp__srv__remote', description: 'Foreign squatter', parameters: { type: 'object' } },
      execute: async () => ({ content: [{ type: 'text', text: 'foreign' }], isError: false }),
    })

    await expect(ctx.install({
      ...stdioConfig,
      failOnStartupError: true,
    }).ready).rejects.toThrow('initial connection or tool synchronization failed')

    expect(ctx.get('mcp__srv__remote')).toBeDefined()
    await ctx.dispose()
    expect(mockClose).toHaveBeenCalled()
  })

  it('rejects strict startup on a repeated discovery cursor and closes the client', async () => {
    mockListTools
      .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
      .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
      .mockRejectedValue(new Error('pagination continued after the repeated cursor'))
    try {
      await expect(ctx.install({
        ...stdioConfig,
        failOnStartupError: true,
        reconnect: { enabled: false },
      }).ready).rejects.toMatchObject({
        message: 'mcp-client(srv): initial connection or tool synchronization failed',
        cause: new Error('mcp-client(srv): server repeated a tools/list continuation cursor — invalid tool list'),
      })
      expect(mockListTools).toHaveBeenCalledTimes(2)
      expect(mockClose).toHaveBeenCalledTimes(1)
      expect(ctx.tools.schemas()).toEqual([])
    } finally {
      await ctx.dispose()
    }
  })

  it('preserves strict startup registration when list_changed arrives before connect resolves', async () => {
    ctx.tools.register({
      schema: { name: 'mcp__srv__remote', description: 'Foreign squatter', parameters: { type: 'object' } },
      execute: async () => ({ content: [{ type: 'text', text: 'foreign' }], isError: false }),
    })
    mockConnect.mockImplementation(async () => {
      const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => Promise<void>
      await handler()
    })

    await expect(ctx.install({
      ...stdioConfig,
      failOnStartupError: true,
    }).ready).rejects.toThrow('initial connection or tool synchronization failed')

    expect(mockListTools).toHaveBeenCalledTimes(2)
    expect(ctx.get('mcp__srv__remote')?.description).toBe('Foreign squatter')
    await ctx.dispose()
  })

  it('re-syncs tools on ToolListChanged notification', async () => {
    await ctx.install(stdioConfig).ready

    expect(ctx.get('mcp__srv__remote')).toBeDefined()

    mockListTools.mockResolvedValue({
      tools: [{ name: 'updated', inputSchema: { type: 'object' } }],
      nextCursor: undefined,
    })

    const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => Promise<void>
    await handler()

    expect(ctx.get('mcp__srv__remote')).toBeUndefined()
    expect(ctx.get('mcp__srv__updated')).toBeDefined()
  })

  it('keeps the previous generation when a re-sync fails', async () => {
    await ctx.install(stdioConfig).ready
    expect(ctx.get('mcp__srv__remote')).toBeDefined()

    mockListTools.mockRejectedValue(new Error('flaky server'))
    const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => Promise<void>
    // Must not reject (contained), and must keep the last good generation.
    await handler()

    expect(ctx.get('mcp__srv__remote')).toBeDefined()
  })

  it('continues notification synchronization after rejecting a pagination cycle', async () => {
    try {
      await ctx.install(stdioConfig).ready
      const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => Promise<void>
      mockListTools
        .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
        .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
        .mockRejectedValue(new Error('pagination continued after the repeated cursor'))

      await handler()
      expect(mockListTools).toHaveBeenCalledTimes(3)
      expect(ctx.get('mcp__srv__remote')).toBeDefined()

      mockListTools
        .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
        .mockResolvedValueOnce({ tools: [{ name: 'updated', inputSchema: { type: 'object' } }], nextCursor: undefined })
      await handler()
      expect(ctx.get('mcp__srv__remote')).toBeUndefined()
      expect(ctx.get('mcp__srv__updated')).toBeDefined()
    } finally {
      await ctx.dispose()
    }
    expect(mockClose).toHaveBeenCalledTimes(1)
  })

  it('effect disposer unregisters the CURRENT generation and closes client', async () => {
    const installation = ctx.install(stdioConfig)
    await installation.ready

    // Advance to a second generation first.
    mockListTools.mockResolvedValue({
      tools: [{ name: 'updated', inputSchema: { type: 'object' } }],
      nextCursor: undefined,
    })
    const handler = mockSetNotificationHandler.mock.calls[0]![1] as () => Promise<void>
    await handler()
    expect(ctx.get('mcp__srv__updated')).toBeDefined()

    await installation.dispose()

    expect(mockClose).toHaveBeenCalled()
    // The live (second) generation was unregistered, not just the first.
    expect(ctx.get('mcp__srv__updated')).toBeUndefined()
  })

  it('reports a client close failure after releasing its registration', async () => {
    mockClose.mockImplementation(function (this: { onclose?: () => void }) {
      this.onclose?.()
      return Promise.reject(new Error('already closed'))
    })

    await ctx.install(stdioConfig).ready

    await expect(ctx.dispose()).rejects.toThrow('resource cleanup failed')

    expect(mockClose).toHaveBeenCalled()
  })

  it('uses streamable-http config path', async () => {
    const httpConfig: Config = {
      transport: 'streamable-http',
      serverName: 'web',
      url: 'http://localhost:3000/mcp',
      headers: { Authorization: 'Bearer x' },
      toolCallTimeoutMs: 30_000,
      failOnStartupError: false,
    }

    await ctx.install(httpConfig).ready

    expect(mockConnect).toHaveBeenCalled()
    expect(ctx.get('mcp__web__remote')).toBeDefined()
  })
})
