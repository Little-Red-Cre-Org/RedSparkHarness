import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeSyntheticReleasedV0Session } from '../../../../../../rsh/Tests/benchmarks/session-open/synthetic-released-v0-session.ts'

const root = process.argv[2]
if (root === undefined) throw new Error('usage: prepare-profile.ts <root>')
await rm(root, { recursive: true, force: true })
await mkdir(root, { recursive: true })
const facts = await writeSyntheticReleasedV0Session(root, { turns: 200, textDeltas: 500 })
process.stdout.write(`${JSON.stringify(facts)}\n`)
