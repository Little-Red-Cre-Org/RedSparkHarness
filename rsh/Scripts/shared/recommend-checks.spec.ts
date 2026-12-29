import { describe, expect, it } from 'vitest'
import { recommendChecks } from './recommend-checks.ts'

const empty = { committed: [], staged: [], unstaged: [], untracked: [] }

describe('change-scope check recommendations', () => {
  it('recommends doctor for an empty scope', () => {
    expect(recommendChecks(empty)).toEqual(['pnpm run doctor'])
  })

  it('recommends documentation quick checks for Markdown', () => {
    expect(recommendChecks({ ...empty, committed: ['rsh/Docs/testing.md'] })).toEqual([
      'pnpm run doctor',
      'pnpm run test:docs',
    ])
  })

  it('combines source, script, and Desktop checks deterministically', () => {
    expect(recommendChecks({
      committed: ['rsh/Programs/Desktop/src/main.ts'],
      staged: ['package.json'],
      unstaged: [],
      untracked: ['rsh/Scripts/shared/doctor.ts'],
    })).toEqual([
      'pnpm exec vitest run rsh/Programs/Desktop/tests',
      'pnpm run constraints',
      'pnpm run doctor',
      'pnpm run lint',
      'pnpm run typecheck',
    ])
  })

  it('selects benchmark and workflow checks for their owners', () => {
    expect(recommendChecks({ ...empty, committed: ['rsh/Tests/benchmarks/session-open/session-open.bench.ts'] }))
      .toContain('pnpm run test:bench')
    expect(recommendChecks({ ...empty, committed: ['.github/workflows/redspark-ci.yml'] }))
      .toContain('pnpm run check:ci:static')
  })
})
