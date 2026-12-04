/** Runtime defaults for filesystem providers and errors. */
import { describe, expect, it } from 'vitest'
import { FileSystemOperations, FsError, FsTargetKey, FsVersion } from '@redspark/rsh-fs/native'

it('uses no host path mapping in providers that leave those operations at their defaults', () => {
  expect(FileSystemOperations.prototype.processPathFromHostPath('/host/file')).toBeUndefined()
  expect(FileSystemOperations.prototype.hostPathFor('/execution/file')).toBeUndefined()
})

describe('branded id factories', () => {
  it('FsTargetKey and FsVersion brand a string at compile time (identity at runtime)', () => {
    expect(FsTargetKey('k')).toBe('k')
    expect(FsVersion('v')).toBe('v')
  })
})

describe('FsError', () => {
  it('carries a stable code and HarnessError name', () => {
    const error = new FsError('nope', 'FS_NOT_FOUND')
    expect(error.code).toBe('FS_NOT_FOUND')
    expect(error.name).toBe('FsError')
    expect(error).toBeInstanceOf(Error)
  })

  it('chains an underlying cause through ErrorOptions', () => {
    const root = new Error('EACCES')
    const error = new FsError('cannot read', 'FS_ABORTED', { cause: root })
    expect(error.cause).toBe(root)
    expect(error.code).toBe('FS_ABORTED')
  })
})
