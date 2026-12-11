/**
 * The writable-root derivation shared by every enforcement dialect that
 * expresses a mode as a canonical allow-list: `workspace-write` means "the
 * workspace root plus the platform temp areas", and this module is that
 * meaning's one home. The Seatbelt profile
 * (`@redspark/rsh-sandbox-local`) and the in-process filesystem fence
 * (`@redspark/rsh-fs-sandbox`) both derive their allow-list here, so "the
 * write tool cannot write /tmp but bash can" asymmetries cannot arise between
 * them. bwrap and Landlock consume the same explicit Host grants and retain
 * their own temp-area semantics.
 *
 * @module dsh-sandbox/roots
 */

import { lstatSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { SandboxExecutionPolicy } from './native-types.ts'

/**
 * Resolve a granted root to the path the enforcement layer actually compares:
 * canonical (symlinks resolved), because both Seatbelt filters and the fs
 * fence's containment check match resolved paths — `/tmp` IS `/private/tmp`
 * on darwin, and an as-spelled grant would match nothing.
 * @param path - the root as configured or platform-reported.
 * @returns the canonical path, or the spelling as-is when resolution fails
 *   (a missing root matches nothing until it exists — the conservative
 *   outcome; inventing a fallback would grant a path the caller never named).
 */
export function canonicalPath(path: string): string {
  try {
    // Node's JavaScript realpath implementation lexically collapses `..`
    // before resolving a preceding symlink on some platforms. The native
    // implementation follows the filesystem's component-by-component lookup,
    // matching chdir/spawn and the enforcement layers this identity feeds.
    return realpathSync.native(path)
  } catch {
    // realpathSync.native failed: the path (or a prefix) is missing or unreadable.
    return path
  }
}

/**
 * Require a canonical absolute path for one explicitly granted directory.
 * @param path - Host-declared directory spelling.
 * @throws when the directory is absent, aliases another path, or names a filesystem root.
 */
function assertAdditionalWritableRoot(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || dirname(path) === path || path.includes('\0')) {
    throw new Error(`additionalWritableRoots requires a normalized absolute directory below a filesystem root: ${JSON.stringify(path)}`)
  }
  let canonical: string
  try {
    canonical = realpathSync.native(path)
  } catch (error: unknown) {
    throw new Error(`additionalWritableRoots cannot resolve ${JSON.stringify(path)}`, { cause: error })
  }
  if (canonical !== path || !lstatSync(path).isDirectory()) {
    throw new Error(`additionalWritableRoots requires an existing canonical directory: ${JSON.stringify(path)}`)
  }
}

function contains(parent: string, child: string): boolean {
  const suffix = relative(parent, child)
  return suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
}

/**
 * Derive the shared allow-list from the workspace, Host grants and backend temp areas.
 * Host grants must still have their declared canonical spelling at enforcement.
 * @param policy - the file-effect policy to derive the allow-list from.
 * @param tempRoots - host temp paths exposed by the backend. Defaults to the shared filesystem and Seatbelt set.
 * @returns the canonical writable roots under `workspace-write`.
 */
export function writableRoots(policy: SandboxExecutionPolicy, tempRoots: readonly string[] = ['/tmp', tmpdir()]): string[] {
  if (policy.mode !== 'workspace-write') return []
  const additional = policy.additionalWritableRoots ?? []
  if (additional.length > 0) {
    const protectedRoots = [policy.workspaceRoot, '/tmp', tmpdir()].map(canonicalPath)
    for (const root of additional) {
      assertAdditionalWritableRoot(root)
      if (protectedRoots.some(other => contains(other, root) || contains(root, other))) {
        throw new Error(`additionalWritableRoots must be disjoint from the workspace, temporary areas and each other: ${JSON.stringify(root)}`)
      }
      protectedRoots.push(root)
    }
  }
  const standing = [policy.workspaceRoot, ...tempRoots].map(canonicalPath)
  return [...new Set([...standing, ...additional])]
}
