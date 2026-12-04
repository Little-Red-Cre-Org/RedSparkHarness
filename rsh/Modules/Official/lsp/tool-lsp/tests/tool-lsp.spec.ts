import { afterEach, describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LspProviderId, type LspProvider, type LspProviderQuery, type LspQueryResult } from '@redspark/rsh-lsp'
import { DEFAULT_LSP_TOOL_TIMEOUT_MS, LSP_PROMPT_TEXT, presentLspCall, type Config } from '@redspark/rsh-tool-lsp'
import { mountLspTool } from './harness.ts'
import { MAX_TIMER_DELAY_MS } from '@redspark/rsh-timeout'

/** A scripted provider recording queries; `respond` yields the result or throws. */
function stubProvider(
  respond: (request: LspProviderQuery) => LspQueryResult,
  extensionToLanguage: Record<string, string> = { '.ts': 'typescript' },
): LspProvider & { seen: LspProviderQuery[] } {
  const seen: LspProviderQuery[] = []
  return {
    id: LspProviderId('stub'),
    extensionToLanguage,
    seen,
    query(request) {
      seen.push(request)
      return Promise.resolve(respond(request))
    },
  }
}

const mounted: Awaited<ReturnType<typeof mountLspTool>>[] = []
afterEach(async () => { await Promise.all(mounted.splice(0).map(fixture => fixture.host.stop())) })

async function mount(provider?: LspProvider, config: Config = {}) {
  const fixture = await mountLspTool({ providers: provider === undefined ? [] : [provider], config })
  mounted.push(fixture)
  return fixture
}

const workspaceRoot = resolve('/virtual/workspace')
const resolvedWorkspaceRoot = resolve('/virtual/real-workspace')
const resolvedWorkspaceUri = pathToFileURL(resolvedWorkspaceRoot).href
const workspaceAlias = resolve('/virtual/workspace-alias')
function call(fixture: Awaited<ReturnType<typeof mount>>, args: unknown, cwd: string | null = workspaceRoot) {
  return fixture.call(args, cwd)
}

const okLocations: LspQueryResult = {
  kind: 'locations',
  locations: [{ uri: pathToFileURL(join(workspaceRoot, 'a.ts')).href, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }],
  resolvedWorkspaceUri: pathToFileURL(workspaceRoot).href,
}

describe('tool-lsp registration', () => {
  it('registers the lsp tool and its prompt section', async () => {
    const fixture = await mount(stubProvider(() => okLocations))
    expect(fixture.tools.schemas().some(schema => schema.name === 'lsp')).toBe(true)
    expect(await fixture.prompt.render()).toContain(LSP_PROMPT_TEXT)
  })

  it('attaches the default timeout budget to the tool definition', async () => {
    const fixture = await mount(stubProvider(() => okLocations))
    await call(fixture, { operation: 'hover', file_path: 'a.ts', line: 1, character: 1 })
    expect(fixture.observedTimeout()).toBe(DEFAULT_LSP_TOOL_TIMEOUT_MS)
  })

  it('honors a configured timeout override', async () => {
    const fixture = await mount(stubProvider(() => okLocations), { timeoutMs: 5000 })
    await call(fixture, { operation: 'hover', file_path: 'a.ts', line: 1, character: 1 })
    expect(fixture.observedTimeout()).toBe(5000)
  })

  it('exposes exactly the four operations in the schema enum', async () => {
    const fixture = await mount(stubProvider(() => okLocations))
    const schema = fixture.tools.schemas().find(schema => schema.name === 'lsp')?.parameters as { properties: { operation: { enum: string[] } } }
    expect(schema.properties.operation.enum).toEqual(['goToDefinition', 'findReferences', 'goToImplementation', 'hover'])
  })

  it('rejects a non-positive config value at load', async () => {
    await expect(mount(stubProvider(() => okLocations), { maxLocations: 0 })).rejects.toThrow(/maxLocations/)
  })

  it('rejects a timeout above Node timer range at load', async () => {
    await expect(mount(stubProvider(() => okLocations), { timeoutMs: MAX_TIMER_DELAY_MS + 1 }))
      .rejects.toThrow(/timeoutMs/)

  })
})

describe('tool-lsp execution', () => {
  it('converts one-based coordinates and passes the session cwd as workspaceRoot', async () => {
    const provider = stubProvider(() => okLocations)
    const fixture = await mount(provider)
    const result = await call(fixture, { operation: 'goToDefinition', file_path: 'a.ts', line: 3, character: 5 }, workspaceRoot)
    expect(result.isError).toBe(false)
    expect(provider.seen[0]).toMatchObject({
      operation: 'goToDefinition',
      filePath: 'a.ts',
      position: { line: 2, character: 4 },
      workspaceRoot,
    })
  })

  it('renders locations relative to the workspace', async () => {
    const fixture = await mount(stubProvider(() => okLocations))
    const result = await call(fixture, { operation: 'findReferences', file_path: 'a.ts', line: 1, character: 1 }, workspaceRoot)
    expect(result.content[0]).toEqual({ type: 'text', text: 'a.ts:1:1' })
    expect(result).toMatchObject({ isError: false, value: okLocations })
  })

  it('keeps all acquired locations in the canonical value when presentation is capped', async () => {
    const cappedWorkspaceRoot = resolve('/virtual/capped-workspace')
    const locations = [
      { uri: pathToFileURL(join(cappedWorkspaceRoot, 'a.ts')).href, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
      { uri: pathToFileURL(join(cappedWorkspaceRoot, 'b.ts')).href, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } } },
    ]
    const fixture = await mount(stubProvider(() => ({
      kind: 'locations',
      locations,
      resolvedWorkspaceUri: pathToFileURL(cappedWorkspaceRoot).href,
    })), { maxLocations: 1 })
    const result = await call(fixture, { operation: 'findReferences', file_path: 'a.ts', line: 1, character: 1 }, cappedWorkspaceRoot)
    expect(result.content[0]).toEqual({
      type: 'text',
      text: 'a.ts:1:1\n… 1 more location omitted (limit 1).',
    })
    expect(result).toMatchObject({
      isError: false,
      value: { kind: 'locations', locations, resolvedWorkspaceUri: pathToFileURL(cappedWorkspaceRoot).href },
    })
  })

  it('relativizes against the provider resolvedWorkspaceUri, not the session cwd', async () => {
    // A symlinked session cwd resolves to the real path that contains the provider's location URIs.
    // Relativizing against the alias would misclassify the location as external.
    const provider = stubProvider(() => ({
      kind: 'locations',
      locations: [{ uri: pathToFileURL(join(resolvedWorkspaceRoot, 'a.ts')).href, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }],
      resolvedWorkspaceUri,
    }))
    const fixture = await mount(provider)
    const result = await call(fixture, { operation: 'goToDefinition', file_path: 'a.ts', line: 1, character: 1 }, workspaceAlias)
    expect(provider.seen[0]).toMatchObject({ workspaceRoot: workspaceAlias })
    expect(result.content[0]).toEqual({ type: 'text', text: 'a.ts:1:1' })
  })

  it('renders hover content', async () => {
    const fixture = await mount(stubProvider(() => ({ kind: 'hover', hover: { contents: 'number' } })))
    const result = await call(fixture, { operation: 'hover', file_path: 'a.ts', line: 1, character: 1 }, workspaceRoot)
    expect(result.content[0]).toEqual({ type: 'text', text: 'number' })
    expect(result).toMatchObject({ isError: false, value: { kind: 'hover', hover: { contents: 'number' } } })
  })

  it('preserves an optional hover range in the canonical value', async () => {
    const range = { start: { line: 2, character: 3 }, end: { line: 2, character: 7 } }
    const fixture = await mount(stubProvider(() => ({ kind: 'hover', hover: { contents: 'number', range } })))
    const result = await call(fixture, { operation: 'hover', file_path: 'a.ts', line: 3, character: 4 }, '/ws')
    expect(result).toMatchObject({ isError: false, value: { kind: 'hover', hover: { contents: 'number', range } } })
  })

  it('preserves a null hover result as an explicit value', async () => {
    const fixture = await mount(stubProvider(() => ({ kind: 'hover', hover: null })))
    const result = await call(fixture, { operation: 'hover', file_path: 'a.ts', line: 1, character: 1 }, '/ws')
    expect(result.content[0]).toEqual({ type: 'text', text: 'No hover information.' })
    expect(result).toMatchObject({ isError: false, value: { kind: 'hover', hover: null } })
  })

  it('fails LSP_WORKSPACE_REQUIRED without a session cwd', async () => {
    const fixture = await mount(stubProvider(() => okLocations))
    await expect(call(fixture, { operation: 'goToDefinition', file_path: 'a.ts', line: 1, character: 1 }, null)).rejects.toMatchObject({ code: 'LSP_WORKSPACE_REQUIRED' })
  })

  it('surfaces a structured LSP_UNAVAILABLE when no provider handles the file', async () => {
    const fixture = await mount(stubProvider(() => okLocations, { '.py': 'python' }))
    await expect(call(fixture, { operation: 'goToDefinition', file_path: 'a.ts', line: 1, character: 1 }, workspaceRoot)).rejects.toMatchObject({ code: 'LSP_UNAVAILABLE' })
  })

  it('returns a structured INVALID_ARGS on a bad operation', async () => {
    const fixture = await mount(stubProvider(() => okLocations))
    await expect(call(fixture, { operation: 'rename', file_path: 'a.ts', line: 1, character: 1 }, workspaceRoot)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  })

  it('forwards exec.signal to the seam query', async () => {
    const seen: (AbortSignal | undefined)[] = []
    const provider: LspProvider = {
      id: LspProviderId('sig'),
      extensionToLanguage: { '.ts': 'typescript' },
      query(_request, signal) {
        seen.push(signal)
        return Promise.resolve(okLocations)
      },
    }
    const fixture = await mount(provider)
    await call(fixture, { operation: 'goToDefinition', file_path: 'a.ts', line: 1, character: 1 }, workspaceRoot)
    expect(seen).toEqual([expect.any(AbortSignal)])
  })

  it('renders the pending card from call arguments', () => {
    const view = presentLspCall({ operation: 'hover', file_path: 'a.ts', line: 2, character: 3 })
    expect(view).toEqual({
      card: 'generic',
      kind: 'search',
      title: 'LSP hover a.ts:2:3',
      locations: [{ path: 'a.ts', line: 2 }],
    })
  })
})
