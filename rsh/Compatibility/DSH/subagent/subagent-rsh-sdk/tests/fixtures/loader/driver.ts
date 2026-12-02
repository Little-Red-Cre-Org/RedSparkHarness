#!/usr/bin/env node
/** Test driver: one delegation turn through a headless Loader composition. */

import { resolveConfigPath } from '@redspark/rsh-app-boot'
import { runFixtureTurn } from '@redspark/rsh-loader-smoke'
import { bootCompatibilityHeadlessFixture } from '../../../../../../../Tests/test-support/loader-smoke/tests/fixtures/compatibility-headless.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('sdk-subagent cwd driver requires a config path')

const ctx = await bootCompatibilityHeadlessFixture({
  binName: 'sdk-subagent-cwd-e2e',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
try {
  await runFixtureTurn(ctx, { task: 'delegate' })
} finally {
  await ctx.fiber.dispose()
}
