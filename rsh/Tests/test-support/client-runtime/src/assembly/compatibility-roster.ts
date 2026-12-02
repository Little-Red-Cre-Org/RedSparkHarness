/**
 * Compatibility assemblies used by client tests in the source checkout.
 * @module @redspark/rsh-client-test-runtime/src/assembly/compatibility-roster
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseRshClient } from '@redspark/rsh-client-modules/client'
import { ClientRoster } from './roster.ts'

/** The exercised controller, shell, and settings plugins, in assembly order. */
const FIXTURE_PACKAGES = [
  'Core/typert/registry',
  'Programs/Web/api/gateway',
  'Modules/Official/automation/task-scheduler',
  'Programs/Web/api/session-controller',
  'Programs/Web/api/workspace-controller',
  'Programs/Web/client/hmr',
  'Programs/Web/client/modules',
  'Programs/Web/client/connection',
  'Programs/Web/client/file-upload',
  'Programs/Web/api/remotes',
  'Programs/Web/client/ui-theme',
  'Programs/Web/client/locale',
  'Programs/Web/client/ui-layout',
  'Programs/Web/client/ui-renderer',
  'Programs/Web/client/ui-session',
  'Programs/Web/client/ui-sidebar',
  'Programs/Web/client/ui-settings',
  'Programs/Web/client/ui-settings-general',
  'Programs/Web/client/ui-settings-models',
  'Programs/Web/client/ui-conversation',
  'Programs/Web/client/ui-brand-official',
  'Programs/Web/client/ui-workspace',
  'Programs/Web/client/ui-agent-preset',
  'Programs/Web/client/ui-settings-plugins',
]

/** Fixture composition whose injection edges and prefetch flags come from each plugin's manifest. */
export const compatibilityRoster = ClientRoster.of(FIXTURE_PACKAGES.map((directory) => {
  const manifestUrl = new URL('../../../../../' + directory + '/package.json', import.meta.url)
  const { name, dsh } = JSON.parse(readFileSync(manifestUrl, 'utf8')) as {
    name: string
    dsh?: { client?: unknown }
  }
  const client = parseRshClient(name, dsh?.client)
  assert(client?.platform === 'web', 'client-test-runtime: ' + directory + ' must declare a Web client')
  return { name, inject: client.inject ?? [], immediately: client.immediately === true }
}))
