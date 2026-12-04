import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { plugin } from '../src/native.ts'
import { resultText, startFileTools } from './native-fixture.ts'

let test: Awaited<ReturnType<typeof startFileTools>>
beforeEach(async () => { test = await startFileTools({ readLimit: 4, readMaxLineLength: 16, readMaxBytes: 128, readStreamMinSize: 32 }) })
afterEach(async () => { await test?.close() })

function path(file: string): string { return join(test.cwd, file) }
function read(file: string, args: { offset?: number; limit?: number } = {}) { return test.call('read', { file_path: file, ...args }) }
function write(file: string, content: string) { return test.call('write', { file_path: file, content }) }
function edit(file: string, old: string, replacement: string, replaceAll = false) {
  return test.call('edit', { file_path: file, old_string: old, new_string: replacement, replace_all: replaceAll })
}

describe('Native file tool registration', () => {
  it('advertises scoped schemas and removes the tools with the installation', async () => {
    expect(test.tools.schemas(test.scope).map(schema => schema.name)).toEqual(['read', 'write', 'edit'])
    expect(test.tools.schemas(test.scope)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'read', parameters: {
      type: 'object', additionalProperties: false, required: ['file_path'], properties: expect.objectContaining({
        limit: expect.objectContaining({ description: expect.stringContaining('4') as unknown }) as unknown,
      }) as unknown,
    } }) as unknown]) as unknown)
    expect(test.tools.sdkSchemas(test.scope)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'edit', output: expect.any(Object) as unknown }) as unknown]) as unknown)
    await test.removeToolSuite()
    expect(test.tools.schemas(test.scope)).toEqual([])
  })

  it('rejects unsupported configuration and values before dispatch', async () => {
    expect(() => plugin.resolve({ extra: 1 })).toThrow('unknown native configuration field')
    expect(() => plugin.resolve({ readLimit: 0 })).toThrow('must be a positive integer')
    await expect(read('a', { limit: 5 })).rejects.toThrow(/limit/iu)
    await expect(read('a', { offset: 1.5 })).rejects.toThrow(/offset/iu)
    await expect(read(' ')).rejects.toThrow(/file_path/iu)
    await expect(edit('a', '', 'text')).rejects.toThrow(/old_string/iu)
    await expect(edit('a', 'a', 'a')).rejects.toThrow(/differ/iu)
    await expect(readFile(path('a'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('Native guarded file operations', () => {
  it('writes exact bytes and edits its own observed version without re-reading', async () => {
    const created = await write('a.txt', 'first\nsecond\n')
    expect(created).toMatchObject({ isError: false, value: { operation: 'create', before: null, after: 'first\nsecond\n' } })
    const updated = await edit('a.txt', 'second', 'SECOND')
    expect(updated).toMatchObject({ isError: false, value: { before: 'first\nsecond\n', after: 'first\nSECOND\n' } })
    expect(await readFile(path('a.txt'), 'utf8')).toBe('first\nSECOND\n')
  })

  it('protects unread files from edits and overwrites and lets a windowed read authorize both', async () => {
    await writeFile(path('a.txt'), 'first\nsecond')
    await expect(write('a.txt', 'replacement')).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
    await expect(edit('a.txt', 'second', 'SECOND')).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
    expect(await readFile(path('a.txt'), 'utf8')).toBe('first\nsecond')
    expect(resultText(await read('a.txt', { limit: 1 }))).toContain('Use offset=2 to continue.')
    await edit('a.txt', 'second', 'SECOND')
    await write('a.txt', 'full replacement')
    expect(await readFile(path('a.txt'), 'utf8')).toBe('full replacement')
  })

  it('rejects stale edit and overwrite before matching and accepts both after a re-read', async () => {
    await writeFile(path('a.txt'), 'before')
    await read('a.txt')
    await writeFile(path('a.txt'), 'changed outside the tool')
    await expect(edit('a.txt', 'before', 'after')).rejects.toMatchObject({ code: 'FS_STALE_VERSION', message: expect.stringContaining('re-read the file, then retry') as unknown })
    await expect(write('a.txt', 'after')).rejects.toMatchObject({ code: 'FS_STALE_VERSION' })
    expect(await readFile(path('a.txt'), 'utf8')).toBe('changed outside the tool')
    await read('a.txt')
    await edit('a.txt', 'outside', 'inside')
    await write('a.txt', 'after')
    expect(await readFile(path('a.txt'), 'utf8')).toBe('after')
  })

  it('records missing reads and can recreate a file deleted after a successful read', async () => {
    await writeFile(path('a.txt'), 'original')
    await read('a.txt')
    await rm(path('a.txt'))
    await expect(edit('a.txt', 'original', 'x')).rejects.toMatchObject({ code: 'FS_STALE_VERSION' })
    await expect(write('a.txt', 'premature')).rejects.toMatchObject({ code: 'FS_STALE_VERSION' })
    await expect(read('a.txt')).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    await expect(edit('a.txt', 'original', 'x')).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    await write('a.txt', 'fresh')
    expect(await readFile(path('a.txt'), 'utf8')).toBe('fresh')
  })

  it('rejects ambiguous matches and replaces all occurrences when requested', async () => {
    await write('a.txt', 'a a a')
    await expect(edit('a.txt', 'a', 'b')).rejects.toMatchObject({ code: 'FS_AMBIGUOUS_EDIT' })
    expect(await readFile(path('a.txt'), 'utf8')).toBe('a a a')
    await edit('a.txt', 'a', 'b', true)
    expect(await readFile(path('a.txt'), 'utf8')).toBe('b b b')
  })

  it('isolates observations by exact Session and uses the Session workspace', async () => {
    await mkdir(path('child'))
    await write('a.txt', 'parent')
    const child = test.withSession('child', path('child'))
    await writeFile(path('child/a.txt'), 'child')
    await test.fs.readText(await test.fs.resolve('child/a.txt'))
    const args = { file_path: 'a.txt', old_string: 'child', new_string: 'CHILD' }
    await expect(test.call('edit', args, child)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
    await test.call('read', { file_path: 'a.txt' }, child)
    await test.call('edit', args, child)
    expect(await readFile(path('a.txt'), 'utf8')).toBe('parent')
    expect(await readFile(path('child/a.txt'), 'utf8')).toBe('CHILD')
  })

  it('stops a pre-aborted operation before writing', async () => {
    const signal = AbortSignal.abort(new Error('cancelled before execution'))
    await expect(test.call('write', { file_path: 'a.txt', content: 'escaped' }, test.session, signal)).rejects.toThrow('cancelled before execution')
    await expect(readFile(path('a.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('uses the Session workspace check without restatting a mutation target', async () => {
    await writeFile(path('a.txt'), 'a')
    const stat = vi.spyOn(test.fs, 'stat')
    try {
      await read('a.txt')
      expect(stat.mock.calls.map(([target]) => target.displayPath)).toEqual([test.cwd, path('a.txt')])
      stat.mockClear()
      await edit('a.txt', 'a', 'b')
      await write('a.txt', 'c')
      expect(stat.mock.calls.map(([target]) => target.displayPath)).toEqual([test.cwd, test.cwd])
    } finally { stat.mockRestore() }
  })
})

describe('Native text result rendering', () => {
  it('renders a bounded line window and rejects binary or non-file targets', async () => {
    await writeFile(path('a.txt'), 'one\ntwo\nthree\nfour')
    const page = await read('a.txt', { offset: 2, limit: 2 })
    expect(resultText(page)).toContain('Use offset=4 to continue.')
    expect(page).toMatchObject({ value: { offset: 2, totalLines: 4, lines: [{ number: 2, text: 'two' }, { number: 3, text: 'three' }] } })
    await writeFile(path('binary'), Buffer.from([0, 1, 0, 2]))
    await expect(read('binary')).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
    await mkdir(path('directory'))
    await expect(read('directory')).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
  })

  it('enforces the line and byte caps on streamed text and renders its truncation', async () => {
    const stream = vi.spyOn(test.fs, 'streamText')
    try {
      await writeFile(path('a.txt'), `${'x'.repeat(200)}\nsecond\nthird\nfourth\nfifth`)
      const result = await read('a.txt')
      expect(stream).toHaveBeenCalledOnce()
      expect(resultText(result)).toContain('line truncated to 16 chars')
      expect(resultText(result)).toContain('Use offset=5 to continue.')
      await writeFile(path('capped.txt'), Array.from({ length: 5 }, () => 'x'.repeat(30)).join('\n'))
      expect(resultText(await read('capped.txt'))).toContain('Output capped')
      await writeFile(path('empty.txt'), '')
      expect(await read('empty.txt')).toMatchObject({ value: { lines: [], totalLines: 0 } })
    } finally { stream.mockRestore() }
  })
})
