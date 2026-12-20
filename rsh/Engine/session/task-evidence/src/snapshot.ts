/** Read regular files from the verified Git objects of an authorized commit. */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { devNull } from 'node:os'
import { REPO_SNAPSHOT_PATTERN } from './types.ts'

/**
 * Resolve the selected repository-relative paths through content-addressed Git objects.
 * Reads use the authorized object IDs with replacement objects and lazy fetching disabled.
 * @param gitRoot - Git worktree containing the object database.
 * @param commit - authorized commit ID.
 * @param paths - slash-separated paths of regular files selected by the trusted observer.
 * @returns file bytes in selection order, or throws if any object or path cannot be verified.
 */
export function readSnapshotFiles(gitRoot: string, commit: string, paths: readonly string[]): readonly Buffer[] {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = devNull

  const readObject = (type: 'commit' | 'tree' | 'blob', oid: string): Buffer => {
    if (!REPO_SNAPSHOT_PATTERN.test(oid)) throw new Error('Invalid observation object ID')
    const bytes = execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', 'cat-file', type, oid], {
      cwd: gitRoot,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const actualId = createHash('sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex')
    if (actualId !== oid) throw new Error('Observation object does not match its Git ID')
    return bytes
  }

  const commitBytes = readObject('commit', commit)
  const rootTree = /^tree ([0-9a-f]{40})\n/u.exec(commitBytes.subarray(0, 46).toString('latin1'))?.[1]
  if (rootTree === undefined) throw new Error('Observation commit does not name a tree')

  return paths.map((path) => {
    const names = path.split('/')
    let tree = rootTree
    for (const [index, name] of names.entries()) {
      if (name === '' || name === '.' || name === '..' || /[\\\0]/u.test(name)) break
      const entry = lookupTreeEntry(readObject('tree', tree), Buffer.from(name))
      const last = index === names.length - 1
      if (last && (entry?.mode === '100644' || entry?.mode === '100755')) return readObject('blob', entry.oid)
      if (entry?.mode !== '40000') break
      tree = entry.oid
    }
    throw new Error('Observation path is not a regular file in the authorized snapshot')
  })
}

function lookupTreeEntry(tree: Buffer, name: Buffer): { readonly mode: string; readonly oid: string } | undefined {
  for (let start = 0; start < tree.length;) {
    const separator = tree.indexOf(0, start)
    const modeEnd = tree.indexOf(0x20, start)
    const end = separator + 21
    if (modeEnd < start || separator <= modeEnd || end > tree.length) break
    if (name.equals(tree.subarray(modeEnd + 1, separator))) {
      return { mode: tree.toString('latin1', start, modeEnd), oid: tree.toString('hex', separator + 1, end) }
    }
    start = end
  }
  return undefined
}
