/** Source-mode snapshot and e2e runs stage the addon only when they launch one. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  HOST_TURN_SETUP_FILE, SOURCE_E2E_TURNS, SOURCE_SNAPSHOT_TURNS, sourceTurnGlobalSetup,
} from './source-turn-setup.ts'

const snapshotArgv = ['node', 'vitest', 'run', '--config', 'config/vitest/snapshot.config.ts']
const schedule = SOURCE_SNAPSHOT_TURNS[0]!

describe('source turn setup', () => {
  it('stages the addon for an unfiltered source snapshot run', () => {
    expect(sourceTurnGlobalSetup({ exampleMode: undefined, argv: snapshotArgv, turns: SOURCE_SNAPSHOT_TURNS }))
      .toEqual({ globalSetup: [HOST_TURN_SETUP_FILE] })
  })

  it('leaves built mode and unrelated filters alone', () => {
    expect(sourceTurnGlobalSetup({ exampleMode: 'lib', argv: snapshotArgv, turns: SOURCE_SNAPSHOT_TURNS })).toEqual({})
    expect(sourceTurnGlobalSetup({
      exampleMode: undefined,
      argv: [...snapshotArgv, '-t', 'compaction-recovery'],
      turns: SOURCE_SNAPSHOT_TURNS,
    })).toEqual({})
    expect(sourceTurnGlobalSetup({
      exampleMode: undefined,
      argv: [...snapshotArgv, 'snapshots/native-sdk'],
      turns: SOURCE_SNAPSHOT_TURNS,
    })).toEqual({})
    expect(sourceTurnGlobalSetup({
      exampleMode: undefined,
      argv: [...snapshotArgv, '--maxWorkers=4', 'snapshots/native-headless'],
      turns: SOURCE_SNAPSHOT_TURNS,
    })).toEqual({ globalSetup: [HOST_TURN_SETUP_FILE] })
    expect(sourceTurnGlobalSetup({
      exampleMode: undefined,
      argv: [...snapshotArgv, '--testNamePattern', 'reminder'],
      turns: SOURCE_SNAPSHOT_TURNS,
    })).toEqual({ globalSetup: [HOST_TURN_SETUP_FILE] })
  })

  it('selects a source e2e file without selecting the rest of that config', () => {
    expect(sourceTurnGlobalSetup({
      exampleMode: undefined,
      argv: ['node', 'vitest', 'run', '--config', 'config/vitest/e2e.config.ts', SOURCE_E2E_TURNS[1]!.file],
      turns: SOURCE_E2E_TURNS,
    })).toEqual({ globalSetup: [HOST_TURN_SETUP_FILE] })
    expect(sourceTurnGlobalSetup({
      exampleMode: 'lib',
      argv: ['node', 'vitest', 'run', '--config', 'config/vitest/e2e.config.ts'],
      turns: SOURCE_E2E_TURNS,
    })).toEqual({})
  })

  it('keeps the declared launch titles in the files that start them', () => {
    for (const turn of [...SOURCE_SNAPSHOT_TURNS, ...SOURCE_E2E_TURNS]) {
      const source = readFileSync(turn.file, 'utf8')
      expect(source).toContain(turn.name)
      expect(source).toContain('src/bin.ts')
    }
    expect(schedule.file).toContain('schedule.snapshot.ts')
  })

  it('wires snapshot and e2e setup through the helper and leaves other lanes unchanged', () => {
    const snapshot = readFileSync('config/vitest/snapshot.config.ts', 'utf8')
    const e2e = readFileSync('config/vitest/e2e.config.ts', 'utf8')
    expect(snapshot).toContain('sourceTurnGlobalSetup')
    expect(snapshot).toContain('SOURCE_SNAPSHOT_TURNS')
    expect(e2e).toContain('sourceTurnGlobalSetup')
    expect(e2e).toContain('SOURCE_E2E_TURNS')
    for (const config of ['config/vitest/expected.config.ts', 'config/vitest/web.config.ts']) {
      const source = readFileSync(config, 'utf8')
      expect(source).not.toContain('sourceTurnGlobalSetup')
      expect(source).not.toContain('ensure-host-turn-control')
    }
  })
})
