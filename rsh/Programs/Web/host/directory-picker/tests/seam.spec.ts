/** Directory picker failures carry a structured code and the subject path. */

import { describe, expect, it } from 'vitest'
import { DirectoryPickerError } from '../src/index.ts'

describe('DirectoryPickerError', () => {
  it('carries the business code and subject path on DirectoryPickerError', () => {
    const failure = new DirectoryPickerError('directory-exists', '/home/u/x', '/home/u/x already exists')
    expect(failure.name).toBe('DirectoryPickerError')
    expect(failure.code).toBe('directory-exists')
    expect(failure.path).toBe('/home/u/x')
    expect(failure.message).toContain('already exists')
    expect(failure).toBeInstanceOf(Error)
  })
})
