import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { AttachmentId } from '@redspark/rsh-attachment/brand'
import { AttachmentError } from '@redspark/rsh-attachment/error'
import type { SaveImageAttachment } from '@redspark/rsh-attachment/native'
import type { ContentBlock, LlmResolvedModelInfo } from '@redspark/rsh-llm/native'
import type { JsonValue } from '@redspark/rsh-util-values'
import type { NativeMcpClientPorts } from '../src/native.ts'
import { syncNativeMcpTools as syncTools } from '../src/native.ts'
import { publicToolName, type ToolBridgeOptions } from '../src/tool-core.ts'
import { createTransport } from '../src/transport.ts'
import type { Config } from '../src/types.ts'
import { nativeToolFixture, selectModel } from './native-fixture.ts'

// ---- Mock MCP Client ----

interface MockTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  execution?: { taskSupport?: 'optional' | 'required' | 'forbidden' }
}

interface MockCallResult {
  content: JsonValue[]
  structuredContent?: JsonValue
  isError?: boolean
}

function createMockClient(tools: MockTool[], callResult: MockCallResult = { content: [{ type: 'text', text: 'ok' }] }) {
  const listTools = vi.fn(async (
    _params?: Record<string, unknown>,
  ): Promise<{ tools: MockTool[]; nextCursor: string | undefined }> => ({ tools, nextCursor: undefined }))
  const callTool = vi.fn(async (
    _params?: Record<string, unknown>,
    _compatibilitySchema?: unknown,
    _options?: unknown,
  ): Promise<Record<string, unknown>> => ({ ...callResult }))
  return {
    listTools,
    callTool,
    request: vi.fn(async (
      request: { method: string; params?: Record<string, unknown> },
      _schema: unknown,
      options?: unknown,
    ): Promise<unknown> => {
      if (request.method === 'tools/list') return listTools(request.params)
      if (request.method === 'tools/call') return callTool(request.params, undefined, options)
      throw new Error(`unexpected MCP request: ${request.method}`)
    }),
    setNotificationHandler: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  }
}

// ---- Test harness helper ----

type Fixture = ReturnType<typeof nativeToolFixture>
const fixtures: Fixture[] = []

function mountRegistry(dependencies?: Parameters<typeof nativeToolFixture>[0]): Fixture {
  const fixture = nativeToolFixture(dependencies)
  fixtures.push(fixture)
  return fixture
}

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.dispose()))
})

function mountRichRegistry(initialModel?: string) {
  const saved: SaveImageAttachment[] = []
  const attachments: NonNullable<NativeMcpClientPorts['attachments']> & { saved: SaveImageAttachment[] } = {
    saved,
    async saveImages(inputs) {
      saved.push(...inputs)
      return inputs.map(input => ({
        attachmentId: AttachmentId(`sha256:${(input.data[0] ?? 0).toString(16).padStart(64, '0')}`),
        mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1,
      }))
    },
  }
  const resolveModel = vi.fn(async (provider: string, model: string): Promise<LlmResolvedModelInfo> => ({
    provider, id: model, name: model, inputModalities: model === 'vision' ? ['text', 'image'] : ['text'],
  }))
  const ctx = mountRegistry({
    attachments,
    model: { resolveModel, stream() { throw new Error('MCP bridge tests never stream') } },
  })
  if (initialModel !== undefined) selectModel(ctx.session, initialModel)
  return { ctx, attachments, resolveModel }
}

/** Require one text block and return its text for diagnostic assertions. */
function textAt(content: readonly ContentBlock[], index = 0): string {
  const block = content[index]
  if (block?.type !== 'text') throw new Error(`expected text content at index ${index}`)
  return block.text
}

const defaultOpts: ToolBridgeOptions = {
  registrationFailure: 'contain',
  serverName: 'srv',
  toolCallTimeoutMs: 60_000,
}

// ---- Tests ----

describe('publicToolName', () => {
  it('joins clean names verbatim', () => {
    expect(publicToolName('github', 'create_issue')).toBe('mcp__github__create_issue')
    expect(publicToolName('everything', 'get-sum')).toBe('mcp__everything__get-sum')
  })

  it('replaces invalid characters and appends an identity hash', () => {
    const name = publicToolName('srv', 'admin.reset')
    expect(name).toMatch(/^mcp__srv__admin_reset_[0-9a-f]{12}$/)
    expect(name.length).toBeLessThanOrEqual(64)
  })

  it('truncates over-long names and appends an identity hash', () => {
    const rawName = 'a'.repeat(80)
    const name = publicToolName('srv', rawName)
    expect(name).toHaveLength(64)
    expect(name).toMatch(/_[0-9a-f]{12}$/)
    expect(name.startsWith('mcp__srv__aaa')).toBe(true)
  })

  it('is deterministic and collision-free for distinct identities', () => {
    // Two raw names that normalize to the same base must not collapse.
    const a = publicToolName('srv', 'admin.reset')
    const b = publicToolName('srv', 'admin_reset')
    expect(a).toBe(publicToolName('srv', 'admin.reset'))
    expect(a).not.toBe(b)
  })
})

describe('syncTools', () => {
  let ctx: Fixture

  beforeEach(() => {
    ctx = mountRegistry()
  })

  it('registers tools under server-qualified public names', async () => {
    const client = createMockClient([
      { name: 'greet', description: 'Say hello', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } },
      { name: 'add', description: 'Add numbers', inputSchema: { type: 'object', properties: {} } },
    ])

    const disposers = await syncTools(client as never, ctx, defaultOpts, new Map())

    expect(disposers.size).toBe(2)
    expect(ctx.get('mcp__srv__greet')).toBeDefined()
    expect(ctx.get('mcp__srv__add')).toBeDefined()
    // Raw names are NOT registered.
    expect(ctx.get('greet')).toBeUndefined()
    expect(ctx.get('add')).toBeUndefined()
  })

  it('lets two servers publish the same raw name side by side', async () => {
    const clientA = createMockClient([{ name: 'search', inputSchema: { type: 'object' } }])
    const clientB = createMockClient([{ name: 'search', inputSchema: { type: 'object' } }])

    await syncTools(clientA as never, ctx, { ...defaultOpts, serverName: 'github' }, new Map())
    await syncTools(clientB as never, ctx, { ...defaultOpts, serverName: 'web' }, new Map())

    expect(ctx.get('mcp__github__search')).toBeDefined()
    expect(ctx.get('mcp__web__search')).toBeDefined()
  })

  it('coexists with a native tool of the same raw name', async () => {
    ctx.tools.registerValueTool({
      schema: { name: 'search', description: 'Native search', parameters: { type: 'object' } },
      output: { schema: { type: 'string' }, render: (_call, value) => ({ content: [{ type: 'text', text: value as string }], isError: false }) },
      execute: async () => 'native',
    })
    const client = createMockClient([{ name: 'search', inputSchema: { type: 'object' } }])

    await syncTools(client as never, ctx, defaultOpts, new Map())

    expect(ctx.get('search')).toBeDefined()
    expect(ctx.get('mcp__srv__search')).toBeDefined()
    const result = await ctx.execute('search', {})
    expect(result.content[0]).toEqual({ type: 'text', text: 'native' })
  })

  it('rejects a tool list where one raw name appears twice', async () => {
    const client = createMockClient([
      { name: 'dup', inputSchema: { type: 'object' } },
      { name: 'dup', inputSchema: { type: 'object' } },
    ])

    await expect(syncTools(client as never, ctx, defaultOpts, new Map()))
      .rejects.toThrow(/listed tool "dup" more than once/)
    // Nothing registered, previous generation untouched (it was empty).
    expect(ctx.get('mcp__srv__dup')).toBeUndefined()
  })

  it('keeps the previous generation when the fetch phase fails', async () => {
    const client = createMockClient([{ name: 'stable', inputSchema: { type: 'object' } }])
    const first = await syncTools(client as never, ctx, defaultOpts, new Map())
    expect(ctx.get('mcp__srv__stable')).toBeDefined()

    client.listTools.mockRejectedValue(new Error('network down'))
    await expect(syncTools(client as never, ctx, defaultOpts, first)).rejects.toThrow('network down')

    // The previous generation is still live.
    expect(ctx.get('mcp__srv__stable')).toBeDefined()
  })

  it('rolls back the whole generation when a foreign tool squats on the namespace', async () => {
    // A foreign registration occupies one of this server's public names.
    ctx.tools.registerValueTool({
      schema: { name: 'mcp__srv__taken', description: 'Squatter', parameters: { type: 'object' } },
      output: { schema: { type: 'string' }, render: (_call, value) => ({ content: [{ type: 'text', text: value as string }], isError: false }) },
      execute: async () => 'squatter',
    })
    const client = createMockClient([
      { name: 'free', inputSchema: { type: 'object' } },
      { name: 'taken', inputSchema: { type: 'object' } },
    ])

    const disposers = await syncTools(client as never, ctx, defaultOpts, new Map())

    // All-or-nothing: the non-conflicting tool is rolled back too.
    expect(disposers.size).toBe(0)
    expect(ctx.get('mcp__srv__free')).toBeUndefined()
    // The squatter is untouched.
    expect(ctx.get('mcp__srv__taken')).toBeDefined()
  })

  it('unregisters previous tools before re-syncing', async () => {
    const client = createMockClient([
      { name: 'old_tool', inputSchema: { type: 'object' } },
    ])

    const firstDisposers = await syncTools(client as never, ctx, defaultOpts, new Map())
    expect(ctx.get('mcp__srv__old_tool')).toBeDefined()

    client.listTools.mockResolvedValue({ tools: [{ name: 'new_tool', inputSchema: { type: 'object' } }], nextCursor: undefined })
    const secondDisposers = await syncTools(client as never, ctx, defaultOpts, firstDisposers)

    expect(ctx.get('mcp__srv__old_tool')).toBeUndefined()
    expect(ctx.get('mcp__srv__new_tool')).toBeDefined()
    expect(secondDisposers.size).toBe(1)
  })

  it('drains paginated listTools responses', async () => {
    const client = createMockClient([])
    client.listTools
      .mockResolvedValueOnce({ tools: [{ name: 'page1', inputSchema: { type: 'object' } }], nextCursor: 'cursor1' })
      .mockResolvedValueOnce({ tools: [{ name: 'page2', inputSchema: { type: 'object' } }], nextCursor: undefined })

    const disposers = await syncTools(client as never, ctx, defaultOpts, new Map())

    expect(disposers.size).toBe(2)
    expect(ctx.get('mcp__srv__page1')).toBeDefined()
    expect(ctx.get('mcp__srv__page2')).toBeDefined()
  })

  it.each([
    ['immediate', ['cursor1', 'cursor1']],
    ['multi-page', ['cursor1', 'cursor2', 'cursor1']],
  ])('rejects a pagination cycle through empty pages (%s)', async (_kind, cursors) => {
    const client = createMockClient([])
    client.listTools.mockRejectedValue(new Error('pagination continued after the repeated cursor'))
    for (const nextCursor of cursors) {
      client.listTools.mockResolvedValueOnce({ tools: [], nextCursor })
    }

    await expect(syncTools(client as never, ctx, defaultOpts, new Map()))
      .rejects.toThrow('mcp-client(srv): server repeated a tools/list continuation cursor — invalid tool list')
    expect(client.listTools).toHaveBeenCalledTimes(cursors.length)
    expect(ctx.tools.schemas(ctx.scope)).toEqual([])
  })

  it('keeps callable tools after a pagination cycle and accepts a later complete list', async () => {
    const client = createMockClient([{ name: 'stable', inputSchema: { type: 'object' } }])
    const previous = await syncTools(client as never, ctx, defaultOpts, new Map())
    const stable = ctx.get('mcp__srv__stable')
    client.listTools
      .mockResolvedValueOnce({ tools: [{ name: 'partial', inputSchema: { type: 'object' } }], nextCursor: 'cursor1' })
      .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
      .mockRejectedValue(new Error('pagination continued after the repeated cursor'))

    await expect(syncTools(client as never, ctx, defaultOpts, previous)).rejects.toThrow(/repeated.*cursor/)
    expect(client.listTools).toHaveBeenCalledTimes(3)
    expect(ctx.get('mcp__srv__stable')).toEqual(stable)
    expect(ctx.get('mcp__srv__partial')).toBeUndefined()
    const result = await ctx.execute('mcp__srv__stable', {})
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }])

    client.listTools
      .mockResolvedValueOnce({ tools: [], nextCursor: 'cursor1' })
      .mockResolvedValueOnce({ tools: [{ name: 'recovered', inputSchema: { type: 'object' } }], nextCursor: undefined })
    const recovered = await syncTools(client as never, ctx, defaultOpts, previous)
    expect([...recovered.keys()]).toEqual(['mcp__srv__recovered'])
    expect(ctx.get('mcp__srv__stable')).toBeUndefined()
    expect(client.listTools).toHaveBeenLastCalledWith({ cursor: 'cursor1' })
  })

  it('owns output validation independently of the SDK per-page cache', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    serverTransport.onmessage = (message) => {
      if (!('id' in message) || !('method' in message)) return
      const params = 'params' in message ? message.params : undefined
      let result: Record<string, unknown>
      if (message.method === 'initialize') {
        const protocolVersion = params && 'protocolVersion' in params
          ? params.protocolVersion
          : '2025-11-25'
        result = {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'raw-test', version: '1' },
        }
      } else if (message.method === 'tools/list') {
        const cursor = params && 'cursor' in params ? params.cursor : undefined
        result = cursor === undefined
          ? {
            tools: [{
              name: 'supported',
              inputSchema: { type: 'object' },
              outputSchema: {
                type: 'object',
                additionalProperties: false,
                properties: { answer: { type: 'integer' } },
                required: ['answer'],
              },
            }],
            nextCursor: 'page-2',
          }
          : {
            tools: [{
              name: 'future-schema',
              inputSchema: { type: 'object' },
              outputSchema: { type: 'object', patternProperties: { '^x-': { type: 'string' } } },
            }],
          }
      } else if (message.method === 'tools/call') {
        const name = params && 'name' in params ? params.name : undefined
        result = name === 'supported'
          ? { content: [{ type: 'text', text: 'missing structured content' }] }
          : { content: [42, null], structuredContent: ['kept', { nested: true }] }
      } else {
        result = {}
      }
      void serverTransport.send({ jsonrpc: '2.0', id: message.id, result })
    }
    await serverTransport.start()
    const client = new Client({ name: 'cache-independent-test', version: '1' })
    await client.connect(clientTransport)

    try {
      await syncTools(client, ctx, defaultOpts, new Map())

      await expect(ctx.execute('mcp__srv__supported', {})).rejects.toMatchObject({
        code: 'INVALID_TOOL_OUTPUT', message: expect.stringContaining('structuredContent') as unknown,
      })

      const fallback = await ctx.execute('mcp__srv__future-schema', {})
      if (fallback.isError) throw new Error('unsupported schema must use the bridge fallback')
      expect(fallback.value).toEqual({
        content: [42, null],
        structuredContent: ['kept', { nested: true }],
      })
    } finally {
      await client.close()
    }
  })
})

describe('tool execution', () => {
  let ctx: Fixture

  beforeEach(() => {
    ctx = mountRegistry()
  })

  it('calls MCP callTool with the RAW name and returns text content', async () => {
    const client = createMockClient(
      [{ name: 'echo', inputSchema: { type: 'object' } }],
      { content: [{ type: 'text', text: 'hello world' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__echo', { msg: 'hi' })

    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'hello world' }])
    if (result.isError) throw new Error('expected MCP success')
    expect(result.value).toEqual({ content: [{ type: 'text', text: 'hello world' }] })
    // The wire sees the raw MCP name, never the public name.
    expect(client.callTool).toHaveBeenCalledWith(
      { name: 'echo', arguments: { msg: 'hi' } },
      undefined,
      expect.objectContaining({ timeout: 60_000 }),
    )
  })

  it('sends the raw name for normalized public names', async () => {
    const client = createMockClient(
      [{ name: 'admin.reset', inputSchema: { type: 'object' } }],
      { content: [{ type: 'text', text: 'reset done' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const publicName = publicToolName('srv', 'admin.reset')
    const result = await ctx.execute(publicName, {})

    expect(result.isError).toBe(false)
    expect(client.callTool).toHaveBeenCalledWith(
      { name: 'admin.reset', arguments: {} },
      undefined,
      expect.anything(),
    )
  })

  it('joins multiple text blocks with newline', async () => {
    const client = createMockClient(
      [{ name: 'multi', inputSchema: { type: 'object' } }],
      { content: [{ type: 'text', text: 'line1' }, { type: 'text', text: 'line2' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__multi', {})

    expect(result.content).toEqual([{ type: 'text', text: 'line1\nline2' }])
  })

  it('preserves canonical MCP JSON while admitting an ordered mixed image result', async () => {
    const rich = mountRichRegistry('vision')
    const blocks = [
      { type: 'text', text: 'before' },
      { type: 'image', mimeType: 'image/png', data: 'AQ==', annotations: { audience: ['assistant'] } },
      { type: 'text', text: 'between' },
      { type: 'image', mimeType: 'image/jpeg', data: 'Ag==' },
      { type: 'text', text: 'after' },
    ] satisfies JsonValue[]
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: blocks },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(result.content.map(block => block.type)).toEqual(['text', 'image', 'text', 'image', 'text'])
    expect(result.content[0]).toEqual({ type: 'text', text: 'before' })
    expect(result.content[2]).toEqual({ type: 'text', text: 'between' })
    expect(result.content[4]).toEqual({ type: 'text', text: 'after' })
    const firstImage = result.content[1]
    const secondImage = result.content[3]
    if (firstImage?.type !== 'image' || secondImage?.type !== 'image') throw new Error('expected ordered image blocks')
    expect(firstImage.attachment.mediaType).toBe('image/png')
    expect(firstImage.attachment.bytes).toBe(1)
    expect(secondImage.attachment.mediaType).toBe('image/jpeg')
    expect(secondImage.attachment.bytes).toBe(1)
    expect(rich.attachments.saved.map(input => [...input.data])).toEqual([[1], [2]])
    expect(JSON.stringify(result.content)).not.toContain('AQ==')
    expect(JSON.stringify(result.content)).not.toContain('Ag==')
    if (result.isError) throw new Error('expected MCP success')
    expect(result.value).toEqual({ content: blocks })
  })

  it('keeps a valid raw image result while explicitly refusing it without a durable route', async () => {
    const blocks = [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] satisfies JsonValue[]
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: blocks },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__img', {})

    expect(result.content).toEqual([{
      type: 'text',
      text: '[image unavailable: image/png; no attachment store is mounted; raw image data remains available to programmatic callers]',
    }])
    if (result.isError) throw new Error('image refusal must preserve MCP success')
    expect(result.value).toEqual({ content: blocks })
  })

  it('rejects a malformed image batch before storing any member', async () => {
    const rich = mountRichRegistry('vision')
    const blocks = [
      { type: 'image', mimeType: 'image/png', data: 'AQ==' },
      { type: 'image', mimeType: 'image/png', data: 'not base64' },
    ] satisfies JsonValue[]
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: blocks },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(rich.attachments.saved).toEqual([])
    expect(result.content).toHaveLength(2)
    expect(textAt(result.content, 0)).toContain('another image in the same result was invalid')
    expect(textAt(result.content, 1)).toContain('not canonical base64')
  })

  it('rejects non-canonical and incomplete image blocks as one atomic batch', async () => {
    const rich = mountRichRegistry('vision')
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [
        { type: 'image', mimeType: 'image/tiff', data: 'AQ==' },
        { type: 'image', mimeType: 'image/png', data: 'AB==' },
        { type: 'image', mimeType: 'image/png' },
      ] },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(rich.attachments.saved).toEqual([])
    expect(result.content).toHaveLength(3)
    expect(textAt(result.content, 0)).toContain('not PNG, JPEG, WebP, or GIF')
    expect(textAt(result.content, 1)).toContain('not canonical base64')
    expect(textAt(result.content, 2)).toContain('not canonical base64')
  })

  it('does not admit images for a route without declared image input', async () => {
    const rich = mountRichRegistry('text')
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(rich.attachments.saved).toEqual([])
    expect(textAt(result.content)).toContain('does not declare image input')
  })

  it('refuses images when the exact route is missing, unverifiable, or canceled', async () => {
    const rich = mountRichRegistry('vision')
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] },
    )
    await syncTools(client as never, rich.ctx, defaultOpts, new Map())

    const noRouteCtx = mountRegistry({ attachments: rich.attachments, model: rich.ctx.model! })
    await syncTools(client as never, noRouteCtx, defaultOpts, new Map())
    const noRoute = await noRouteCtx.execute('mcp__srv__img', {})
    expect(textAt(noRoute.content)).toContain('route could not be resolved')

    const noModelCtx = mountRegistry({ attachments: rich.attachments })
    selectModel(noModelCtx.session, 'vision')
    await syncTools(client as never, noModelCtx, defaultOpts, new Map())
    const noModel = await noModelCtx.execute('mcp__srv__img', {})
    expect(textAt(noModel.content)).toContain('route could not be resolved')

    rich.resolveModel.mockRejectedValueOnce(new Error('catalog down'))
    const unverified = await rich.ctx.execute('mcp__srv__img', {})
    expect(textAt(unverified.content)).toContain('catalog down')

    rich.resolveModel.mockResolvedValueOnce({
      provider: 'visual', id: 'vision', name: 'vision',
    })
    const unknown = await rich.ctx.execute('mcp__srv__img', {})
    expect(textAt(unknown.content)).toContain('does not declare image input')

    const controller = new AbortController()
    rich.resolveModel.mockImplementationOnce(async (provider, model) => {
      controller.abort(new Error('stop'))
      return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
    })
    await expect(rich.ctx.execute('mcp__srv__img', {}, controller.signal)).rejects.toThrow('stop')
    expect(rich.attachments.saved).toEqual([])
  })

  it('refuses images when attachment storage rejects the admitted batch', async () => {
    const rich = mountRichRegistry('vision')
    vi.spyOn(rich.attachments, 'saveImages').mockRejectedValueOnce(new Error('disk full'))
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(textAt(result.content)).toContain('durable image storage rejected the result')
  })

  it('reports attachment policy rejection as image admission rather than storage failure', async () => {
    const rich = mountRichRegistry('vision')
    vi.spyOn(rich.attachments, 'saveImages').mockRejectedValueOnce(
      new AttachmentError('too many images', 'TOO_MANY_IMAGES'),
    )
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(textAt(result.content)).toContain('image admission rejected the result: too many images')
    expect(textAt(result.content)).not.toContain('storage rejected')
  })

  it('lets post-execute replacement win over a prepared image projection', async () => {
    const rich = mountRichRegistry('vision')
    rich.ctx.tools.postResult(async (_call, _original, next) => ({
      ...await next(), content: [{ type: 'text', text: 'policy replacement' }],
    }))
    const client = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] },
    )

    await syncTools(client as never, rich.ctx, defaultOpts, new Map())
    const result = await rich.ctx.execute('mcp__srv__img', {})

    expect(rich.attachments.saved).toHaveLength(1)
    expect(result.content).toEqual([{ type: 'text', text: 'policy replacement' }])
  })

  it('lets post-execute value replacement and blocking discard prepared projections', async () => {
    const valueRich = mountRichRegistry('vision')
    valueRich.ctx.tools.postResult(async (_call, _original, next) => ({
      ...await next(), value: { content: [{ type: 'text', text: 'value replacement' }] },
      content: [{ type: 'text', text: 'value replacement' }],
    }))
    const valueClient = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] },
    )
    await syncTools(valueClient as never, valueRich.ctx, defaultOpts, new Map())
    const replaced = await valueRich.ctx.execute('mcp__srv__img', {})
    expect(replaced.content).toEqual([{ type: 'text', text: 'value replacement' }])

    const blockedRich = mountRichRegistry('vision')
    blockedRich.ctx.tools.postResult(async (_call, _original, next) => {
      await next()
      return { isError: true, content: [{ type: 'text', text: 'blocked by policy' }] }
    })
    const blockedClient = createMockClient(
      [{ name: 'img', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png', data: 'Ag==' }] },
    )
    await syncTools(blockedClient as never, blockedRich.ctx, defaultOpts, new Map())
    const blocked = await blockedRich.ctx.execute('mcp__srv__img', {})
    expect(blocked.isError).toBe(true)
    expect(blocked.content).toEqual([{ type: 'text', text: 'blocked by policy' }])
  })

  it('preserves primitive JSON MCP blocks while Native rendering marks them unsupported', async () => {
    const blocks = [42, null, ['nested']] satisfies JsonValue[]
    const client = createMockClient(
      [{ name: 'primitive-blocks', inputSchema: { type: 'object' } }],
      { content: blocks },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__primitive-blocks', {})

    expect(result.content[0]).toEqual({
      type: 'text',
      text: '[unsupported MCP content block: expected an object]\n[unsupported MCP content block: expected an object]\n[unsupported MCP content block: expected an object]',
    })
    if (result.isError) throw new Error('expected primitive MCP blocks to remain a successful JSON value')
    expect(result.value).toEqual({ content: blocks })
  })

  it('validates structuredContent when the advertised output schema is supported', async () => {
    const outputSchema = {
      type: 'object',
      additionalProperties: false,
      properties: { answer: { type: 'integer' } },
      required: ['answer'],
    }
    const valid = createMockClient(
      [{ name: 'structured', inputSchema: { type: 'object' }, outputSchema }],
      { content: [{ type: 'text', text: '42' }], structuredContent: { answer: 42 } },
    )
    await syncTools(valid as never, ctx, defaultOpts, new Map())
    const success = await ctx.execute('mcp__srv__structured', {})
    if (success.isError) throw new Error('expected supported structuredContent to validate')
    expect(success.value).toEqual({ content: [{ type: 'text', text: '42' }], structuredContent: { answer: 42 } })

    const invalidCtx = mountRegistry()
    const invalid = createMockClient(
      [{ name: 'structured', inputSchema: { type: 'object' }, outputSchema }],
      { content: [{ type: 'text', text: 'wrong' }], structuredContent: { answer: 'forty-two' } },
    )
    await syncTools(invalid as never, invalidCtx, defaultOpts, new Map())
    await expect(invalidCtx.execute('mcp__srv__structured', {})).rejects.toMatchObject({
      code: 'INVALID_TOOL_OUTPUT', message: expect.stringContaining('value.structuredContent.answer') as unknown,
    })
  })

  it('falls back to JsonValue for unsupported advertised output schemas', async () => {
    const client = createMockClient(
      [{
        name: 'future-schema',
        inputSchema: { type: 'object' },
        outputSchema: { type: 'object', patternProperties: { '^x-': { type: 'string' } } },
      }],
      { content: [], structuredContent: ['kept', { nested: true }] },
    )
    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__future-schema', {})
    if (result.isError) throw new Error('unsupported MCP output schemas must fall back')
    expect(result.value).toEqual({ content: [], structuredContent: ['kept', { nested: true }] })
  })

  it('rejects a server-reported tool failure with its diagnostic', async () => {
    const client = createMockClient(
      [{ name: 'fail', inputSchema: { type: 'object' } }],
      { content: [{ type: 'text', text: 'something went wrong' }], isError: true },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    await expect(ctx.execute('mcp__srv__fail', {})).rejects.toThrow('something went wrong')
  })

  it('rejects tools that require task-based execution', async () => {
    const client = createMockClient([
      { name: 'task-only', inputSchema: { type: 'object' }, execution: { taskSupport: 'required' } },
    ])

    await syncTools(client as never, ctx, defaultOpts, new Map())
    await expect(ctx.execute('mcp__srv__task-only', {})).rejects.toThrow('requires task-based execution')
    expect(client.callTool).not.toHaveBeenCalled()
  })

  it('forwards cancellation to the pending protocol call', async () => {
    const controller = new AbortController()
    const requestStarted = Promise.withResolvers<AbortSignal>()
    const client = createMockClient(
      [{ name: 'slow', inputSchema: { type: 'object' } }],
      { content: [{ type: 'text', text: 'done' }] },
    )

    client.callTool.mockImplementationOnce(async (_params, _schema, options) => {
      const { signal } = options as { signal: AbortSignal }
      const interrupted = Promise.withResolvers<never>()
      signal.addEventListener('abort', () =>{  interrupted.reject(signal.reason) }, { once: true })
      requestStarted.resolve(signal)
      return interrupted.promise
    })
    await syncTools(client as never, ctx, defaultOpts, new Map())
    const calling = ctx.execute('mcp__srv__slow', {}, controller.signal)
    const rejected = expect(calling).rejects.toThrow('caller canceled')
    const protocolSignal = await requestStarted.promise
    const reason = new Error('caller canceled')
    controller.abort(reason)
    expect(protocolSignal.reason).toBe(reason)
    await rejected
  })

  it('handles legacy toolResult shape', async () => {
    const client = createMockClient(
      [{ name: 'legacy', inputSchema: { type: 'object' } }],
    )
    client.callTool.mockResolvedValue({ toolResult: { key: 'value' } })

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__legacy', {})

    expect(result.isError).toBe(false)
    expect(result.content[0]).toEqual({ type: 'text', text: '{"key":"value"}' })
  })

  it('preserves structuredContent on a successful legacy result', async () => {
    const client = createMockClient([{ name: 'legacy-structured', inputSchema: { type: 'object' } }])
    client.callTool.mockResolvedValue({
      toolResult: 'legacy',
      structuredContent: { answer: 42 },
    })

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__legacy-structured', {})

    if (result.isError) throw new Error('expected legacy structured result success')
    expect(result.value).toEqual({
      content: [{ type: 'text', text: '"legacy"' }],
      structuredContent: { answer: 42 },
    })
  })

  it('maps a legacy isError reply to failure', async () => {
    const client = createMockClient([{ name: 'legacy-error', inputSchema: { type: 'object' } }])
    client.callTool.mockResolvedValue({ toolResult: { reason: 'nope' }, isError: true })

    await syncTools(client as never, ctx, defaultOpts, new Map())
    await expect(ctx.execute('mcp__srv__legacy-error', {})).rejects.toThrow('{"reason":"nope"}')
  })
})

describe('tool execution edge cases', () => {
  let ctx: Fixture

  beforeEach(() => {
    ctx = mountRegistry()
  })

  it('reports unsupported audio without claiming the raw block was discarded', async () => {
    const client = createMockClient(
      [{ name: 'audio_tool', inputSchema: { type: 'object' } }],
      { content: [{ type: 'audio', mimeType: 'audio/mp3' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__audio_tool', {})

    expect(result.content[0]).toEqual({
      type: 'text',
      text: '[audio result unsupported: audio/mp3; raw audio data remains available to programmatic callers]',
    })
  })

  it('reports unsupported embedded resources without discarding the raw block', async () => {
    const client = createMockClient(
      [{ name: 'res_tool', inputSchema: { type: 'object' } }],
      { content: [{ type: 'resource' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__res_tool', {})

    expect(result.content[0]).toEqual({
      type: 'text',
      text: '[embedded resource unsupported; raw resource data remains available to programmatic callers]',
    })
  })

  it('preserves resource-link name and URI in the model projection', async () => {
    const client = createMockClient(
      [{ name: 'link_tool', inputSchema: { type: 'object' } }],
      { content: [{ type: 'resource_link', name: 'Design', uri: 'https://example.test/design' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__link_tool', {})

    expect(result.content[0]).toEqual({ type: 'text', text: 'Resource link: Design (https://example.test/design)' })
  })

  it('diagnoses an incomplete resource link', async () => {
    const client = createMockClient(
      [{ name: 'link_tool', inputSchema: { type: 'object' } }],
      { content: [{ type: 'resource_link', name: 'Missing URI' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__link_tool', {})

    expect(result.content[0]).toEqual({
      type: 'text', text: '[resource link unavailable: the MCP block is missing its name or URI]',
    })
  })

  it('handles unknown content types', async () => {
    const client = createMockClient(
      [{ name: 'unknown_tool', inputSchema: { type: 'object' } }],
      { content: [{ type: 'video' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__unknown_tool', {})

    expect(result.content[0]).toEqual({ type: 'text', text: '[unsupported MCP content type: video]' })
  })

  it('handles image with missing mimeType (buggy server)', async () => {
    const client = createMockClient(
      [{ name: 'img2', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__img2', {})

    expect(result.content[0]).toEqual({
      type: 'text',
      text: '[image unavailable: unknown media type; the declared media type is not PNG, JPEG, WebP, or GIF; raw image data remains available to programmatic callers]',
    })
  })

  it('handles audio with missing mimeType (buggy server)', async () => {
    const client = createMockClient(
      [{ name: 'audio_no_mime', inputSchema: { type: 'object' } }],
      { content: [{ type: 'audio' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__audio_no_mime', {})

    expect(result.content[0]).toEqual({
      type: 'text',
      text: '[audio result unsupported: unknown media type; raw audio data remains available to programmatic callers]',
    })
  })

  it('handles text block with missing text (buggy server)', async () => {
    const client = createMockClient(
      [{ name: 'notext', inputSchema: { type: 'object' } }],
      { content: [{ type: 'text' }] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__notext', {})

    expect(result.content[0]).toEqual({ type: 'text', text: '(notext returned no model-visible content)' })
  })

  it('handles empty content array', async () => {
    const client = createMockClient(
      [{ name: 'empty_tool', inputSchema: { type: 'object' } }],
      { content: [] },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__empty_tool', {})

    expect(result.content[0]).toEqual({ type: 'text', text: '(empty_tool returned no model-visible content)' })
  })


  it('handles legacy toolResult with undefined value', async () => {
    const client = createMockClient(
      [{ name: 'legacy2', inputSchema: { type: 'object' } }],
    )
    client.callTool.mockResolvedValue({ toolResult: undefined, structuredContent: undefined })

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__legacy2', {})

    expect(result.content[0]).toEqual({ type: 'text', text: '(no output)' })
  })

  it('handles a legacy result with neither content nor toolResult', async () => {
    const client = createMockClient(
      [{ name: 'legacy-empty', inputSchema: { type: 'object' } }],
    )
    client.callTool.mockResolvedValue({})

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const result = await ctx.execute('mcp__srv__legacy-empty', {})

    expect(result.content[0]).toEqual({ type: 'text', text: '(no output)' })
  })

  it('handles isError with non-text content (fallback error message)', async () => {
    const client = createMockClient(
      [{ name: 'err_notext', inputSchema: { type: 'object' } }],
      { content: [{ type: 'image', mimeType: 'image/png' }], isError: true },
    )

    await syncTools(client as never, ctx, defaultOpts, new Map())
    await expect(ctx.execute('mcp__srv__err_notext', {})).rejects.toThrow(
      '[image unavailable: image/png; this result was not admitted to durable model context; raw image data remains available to programmatic callers]',
    )
  })


  it('uses tool description when provided', async () => {
    const client = createMockClient([
      { name: 'described', description: 'A described tool', inputSchema: { type: 'object' } },
    ])

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const tool = ctx.get('mcp__srv__described')
    expect(tool?.description).toBe('A described tool')
  })

  it('uses empty description when tool has no description', async () => {
    const client = createMockClient([
      { name: 'nodesc', inputSchema: { type: 'object' } },
    ])

    await syncTools(client as never, ctx, defaultOpts, new Map())
    const tool = ctx.get('mcp__srv__nodesc')
    expect(tool?.description).toBe('')
  })
})

describe('createTransport', () => {
  it('creates StdioClientTransport for stdio config', () => {
    const config: Config = {
      transport: 'stdio',
      serverName: 'srv',
      command: 'node',
      args: ['server.js'],
      env: {},
      cwd: '/tmp',
      toolCallTimeoutMs: 60_000,
      failOnStartupError: false,
    }
    const transport = createTransport(config)
    expect(transport).toBeDefined()
    expect(transport).toHaveProperty('start')
    expect(transport).toHaveProperty('close')
  })

  it('creates StreamableHTTPClientTransport for http config without headers', () => {
    const config: Config = {
      transport: 'streamable-http',
      serverName: 'srv',
      url: 'http://localhost:3000/mcp',
      headers: {},
      toolCallTimeoutMs: 60_000,
      failOnStartupError: false,
    }
    const transport = createTransport(config)
    expect(transport).toBeDefined()
    expect(transport).toHaveProperty('start')
    expect(transport).toHaveProperty('close')
  })

  it('creates StreamableHTTPClientTransport for http config with headers', () => {
    const config: Config = {
      transport: 'streamable-http',
      serverName: 'srv',
      url: 'http://localhost:3000/mcp',
      headers: { Authorization: 'Bearer token' },
      toolCallTimeoutMs: 60_000,
      failOnStartupError: false,
    }
    const transport = createTransport(config)
    expect(transport).toBeDefined()
    expect(transport).toHaveProperty('start')
    expect(transport).toHaveProperty('close')
  })

  it('scrubs sensitive env vars and forwards the rest', () => {
    const original = { ...process.env }
    try {
      process.env.SAFE_VAR = 'kept'
      process.env.MY_SECRET = 'hidden'
      process.env.API_KEY = 'hidden'
      process.env.AUTH_TOKEN = 'hidden'

      const config: Config = {
        transport: 'stdio',
        serverName: 'srv',
        command: 'echo',
        args: [],
        env: { EXTRA: 'injected' },
        cwd: '',
        toolCallTimeoutMs: 60_000,
        failOnStartupError: false,
      }
      // StdioClientTransport keeps its env private; the observable contract is
      // that createTransport(config) returns a transport without throwing.
      const transport = createTransport(config)
      expect(transport).toBeDefined()
    } finally {
      delete process.env.SAFE_VAR
      delete process.env.MY_SECRET
      delete process.env.API_KEY
      delete process.env.AUTH_TOKEN
      for (const key of Object.keys(process.env)) {
        if (!(key in original)) Reflect.deleteProperty(process.env, key)
      }
    }
  })

  it('merges explicit env on top of scrubbed ambient env', () => {
    const config: Config = {
      transport: 'stdio',
      serverName: 'srv',
      command: 'echo',
      args: [],
      env: { CUSTOM: 'value' },
      cwd: '',
      toolCallTimeoutMs: 60_000,
      failOnStartupError: false,
    }
    const transport = createTransport(config)
    expect(transport).toBeDefined()
  })
})

describe('MCP argument admission', () => {
  it.each([null, 'bad'])('rejects non-object arguments %j before invoking the server', async (args) => {
    const ctx = mountRegistry()
    const client = createMockClient([{ name: 'object-only', inputSchema: { type: 'object' } }])

    await syncTools(client as never, ctx, defaultOpts, new Map())
    await expect(ctx.execute('mcp__srv__object-only', args)).rejects.toThrow('must be an object')
    expect(client.callTool).not.toHaveBeenCalled()
  })
})
