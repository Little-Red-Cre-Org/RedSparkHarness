/**
 * File-reference discovery seam shared by host-backed user interfaces.
 *
 * @module @redspark/rsh-file-reference
 */

export { activeAtToken, formatFileMention } from './grammar.ts'
export type { ActiveAtToken } from './grammar.ts'
export type { FileReferenceCandidate } from './types.ts'
export { FILE_REFERENCE_PROMPT } from './prompt.ts'
export type { NativeFileReferenceOperations } from './native.ts'
