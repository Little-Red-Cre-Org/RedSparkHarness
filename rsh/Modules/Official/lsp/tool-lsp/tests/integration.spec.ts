import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { plugin as filesystem } from '@redspark/rsh-fs-local/native'
import { plugin as subprocess } from '@redspark/rsh-subprocess-local/native'
import { plugin as stdio } from '@redspark/rsh-lsp-stdio/native'
import { plugin as timeoutPolicy } from '@redspark/rsh-tool-call-timeout-policy/native'
import { mountLspTool } from './harness.ts'

let root: string
let ws: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lsp-tool-int-')))
  ws = join(root, 'ws')
  await mkdir(ws)
  await writeFile(join(ws, 'a.ts'), 'const x = 1\n')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** An inline stdio server that answers initialize + definition; `hang` makes textDocument/* stall. */
function serverScript(hang: boolean): string {
  const definition = JSON.stringify({ uri: pathToFileURL(join(ws, 'a.ts')).href, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } })
  return 'let b=Buffer.alloc(0);'
    + `const DEF=${definition};`
    + 'const fr=(o)=>{const x=Buffer.from(JSON.stringify({jsonrpc:"2.0",...o}));return Buffer.concat([Buffer.from(`Content-Length: ${x.length}\\r\\n\\r\\n`),x]);};'
    + 'process.stdin.on("data",c=>{b=Buffer.concat([b,c]);for(;;){const s=b.indexOf("\\r\\n\\r\\n");if(s<0)break;const len=Number(/(\\d+)/.exec(b.toString("ascii",0,s))[1]);if(b.length<s+4+len)break;const m=JSON.parse(b.toString("utf8",s+4,s+4+len));b=b.subarray(s+4+len);'
    + 'if(m.method==="initialize")process.stdout.write(fr({id:m.id,result:{capabilities:{positionEncoding:"utf-16",textDocumentSync:1,definitionProvider:true}}}));'
    + `else if(m.method==="textDocument/definition"){${hang ? '' : 'process.stdout.write(fr({id:m.id,result:DEF}));'}}`
    + 'else if(m.method==="shutdown")process.stdout.write(fr({id:m.id,result:null}));'
    + 'else if(m.method==="exit")process.exit(0);'
    + '}});'
}

async function mount(hang: boolean, timeoutMs?: number) {
  return mountLspTool({
    config: timeoutMs === undefined ? undefined : { timeoutMs },
    extra: scope => [
      { plugin: filesystem, scope, config: { cwd: process.cwd() } },
      { plugin: subprocess, scope, config: undefined },
      { plugin: timeoutPolicy, scope, config: undefined },
      { plugin: stdio, scope, config: { servers: {
        inline: {
          command: process.execPath,
          args: ['-e', serverScript(hang)],
          extensionToLanguage: { '.ts': 'typescript' },
          shutdownTimeoutMs: 200,
          killGraceMs: 200,
        },
      } } },
    ],
  })
}

describe('tool-lsp integration', () => {
  it('round-trips a definition query through the real provider and renders a location', async () => {
    const fixture = await mount(false)
    try {
      const result = await fixture.call({ operation: 'goToDefinition', file_path: 'a.ts', line: 1, character: 7 }, ws)
      expect(result.isError).toBe(false)
      expect(result.content[0]).toEqual({ type: 'text', text: 'a.ts:1:1' })
    } finally {
      await fixture.host.stop()
    }
  }, 30_000)

  it('enforces the TOOL_TIMEOUT budget when the server hangs', async () => {
    const fixture = await mount(true, 300)
    try {
      const result = await fixture.call({ operation: 'goToDefinition', file_path: 'a.ts', line: 1, character: 7 }, ws)
      expect(result.isError).toBe(true)
      expect(result.error?.code).toBe('TOOL_TIMEOUT')
    } finally {
      await fixture.host.stop()
    }
  }, 30_000)
})
