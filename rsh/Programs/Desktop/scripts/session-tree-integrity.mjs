/** Snapshot and verify Session files across Desktop update or migration trials. */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

function filesUnder(root) {
  const files = []
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  visit(root)
  return files.sort((left, right) => left.localeCompare(right))
}

function snapshot(root) {
  return Object.fromEntries(filesUnder(root).map(path => {
    const bytes = readFileSync(path)
    return [relative(root, path).split(sep).join('/'), {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }]
  }))
}

function usage() {
  process.stderr.write('usage: session-tree-integrity.mjs snapshot <session-root> <output.json>\n')
    + '       session-tree-integrity.mjs verify <session-root> <snapshot.json> [--allow-successor <version>]\n'
  process.exitCode = 2
}

const argv = process.argv.slice(2)
const [command, rootValue, snapshotValue, flag, versionValue] = argv[0] === '--' ? argv.slice(1) : argv
if (command === undefined || rootValue === undefined || snapshotValue === undefined) usage()
else {
  const root = resolve(rootValue)
  if (!statSync(root).isDirectory()) throw new Error(`Session root is not a directory: ${root}`)
  if (command === 'snapshot') {
    writeFileSync(resolve(snapshotValue), `${JSON.stringify({ formatVersion: 1, root, files: snapshot(root) }, null, 2)}\n`)
  } else if (command === 'verify') {
    const before = JSON.parse(readFileSync(resolve(snapshotValue), 'utf8'))
    const after = snapshot(root)
    const changed = []
    const missing = []
    const added = []
    for (const [path, facts] of Object.entries(before.files)) {
      const current = after[path]
      if (current === undefined) missing.push(path)
      else if (current.sha256 !== facts.sha256 || current.bytes !== facts.bytes) changed.push(path)
    }
    const successor = flag === '--allow-successor' && /^\d+$/u.test(versionValue ?? '')
      ? new RegExp(`(?:^|/)session\\.v${versionValue}\\.jsonl(?:\\.zstd)?$`, 'u')
      : undefined
    for (const path of Object.keys(after)) {
      if (before.files[path] === undefined && successor?.test(path) !== true) added.push(path)
    }
    const result = { ok: changed.length === 0 && missing.length === 0 && added.length === 0, changed, missing, added }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.ok) process.exitCode = 1
  } else usage()
}
