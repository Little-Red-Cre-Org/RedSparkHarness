/** Prepare the host turn controller before source tests that execute a Rust Session. */
import { resolve } from 'node:path'
import { ensureHostTurnControl } from '../build.ts'

/**
 * Build the host addon when this checkout has not staged it.
 * Static checks do not load this file. An existing payload is not rebuilt.
 */
export default function ensureHostTurnControlForTests(): void {
  ensureHostTurnControl(resolve(import.meta.dirname, '..', '..', '..'), process.env)
}
