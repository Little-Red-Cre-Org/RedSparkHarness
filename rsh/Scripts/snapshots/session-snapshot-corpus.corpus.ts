/** Repository-wide ownership and storage invariants for the recorded-session corpus. */

import { existsSync } from 'node:fs'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'
import {
  assertSessionFixtureVersion,
  captureExpectedWorkspaceSnapshot,
  EMPTY_WORKSPACE_MARKER,
  parseSnapshotManifest,
  parseSessionFixtureName,
  redactSessionSnapshotIds,
  scrubSystemPrompts,
  scrubToolSchemas,
  sessionFixtureFiles,
  sessionFixtureNames,
  type SnapshotManifest,
} from '@redspark/rsh-session-snapshot'
import { assertSnapshotCorpusPolicy } from './session-snapshot-corpus-policy.ts'

const repoRoot = resolve(import.meta.dirname, '..', '..', '..')
const corpusRoot = join(repoRoot, 'snapshots')
const profiles = ['desktop', 'native-acp', 'native-headless', 'native-headless-query', 'native-sdk', 'native-tui', 'sdk', 'session', 'web'] as const
const expectedProfilesByDirectory: Partial<Record<typeof profiles[number], readonly string[]>> = {
  'native-acp': ['native-acp', 'acp'],
  'native-sdk': ['native-sdk', 'sdk'],
  sdk: ['sdk'],
  session: ['headless'],
  web: ['web', 'native-web'],
}
const snapshotAdapters = [
  'snapshots/web/native-session-core.snapshot.ts',
  'snapshots/web/native-github-webhook.snapshot.ts',
  'snapshots/desktop/native-session-core.snapshot.ts',
  'snapshots/native-acp/external-child.snapshot.ts',
  'snapshots/native-acp/text-turn.snapshot.ts',
  'snapshots/native-acp/legacy-handshake.snapshot.ts',
  'snapshots/native-acp/cancel.snapshot.ts',
  'snapshots/native-acp/tool-cancel.snapshot.ts',
  'snapshots/native-acp/fs-escalation.snapshot.ts',
  'snapshots/native-headless/goal-continuation.snapshot.ts',
  'snapshots/native-headless/human-question.snapshot.ts',
  'snapshots/native-headless/fs-read-native.snapshot.ts',
  'snapshots/native-headless/native-persona.snapshot.ts',
  'snapshots/native-headless/fs-sandbox-tool-round.snapshot.ts',
  'snapshots/native-headless/task-delivery.snapshot.ts',
  'snapshots/native-headless/checkpoint-evidence.snapshot.ts',
  'snapshots/native-headless/delivery-checks.snapshot.ts',
  'snapshots/native-headless/intermediate-review.snapshot.ts',
  'snapshots/native-headless/workspace-file-approval.snapshot.ts',
  'snapshots/native-headless/external-operation.snapshot.ts',
  'snapshots/native-headless/mcp-image-native.snapshot.ts',
  'snapshots/native-headless/model-choice-native.snapshot.ts',
  'snapshots/native-headless/native-headless.snapshot.ts',
  'snapshots/native-headless/ptc-jobs.snapshot.ts',
  'snapshots/native-headless/ptc-external-cancel.snapshot.ts',
  'snapshots/native-headless/claude-code.snapshot.ts',
  'snapshots/native-headless/read-image-native.snapshot.ts',
  'snapshots/native-headless/schedule.snapshot.ts',
  'snapshots/native-headless/search-native.snapshot.ts',
  'snapshots/native-headless-query/session-query.snapshot.ts',
  'snapshots/native-headless/terminal-lifecycle.snapshot.ts',
  'snapshots/native-headless/todo-native.snapshot.ts',
  'snapshots/native-headless/tool-results.snapshot.ts',
  'snapshots/native-headless/web-tools-native.snapshot.ts',
  'snapshots/native-headless/workflow-native.snapshot.ts',
  'snapshots/native-headless/text-turn-native.snapshot.ts',
  'snapshots/native-headless/todo-write-native.snapshot.ts',
  'snapshots/native-headless/repeat-tool-reminder-native.snapshot.ts',
  'snapshots/native-headless/session-sandbox-root-native.snapshot.ts',
  'snapshots/native-headless/fs-policy-reject-native.snapshot.ts',
  'snapshots/native-headless/fs-read-window-native.snapshot.ts',
  'snapshots/native-headless/fs-write-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-invalid-matcher-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-invalid-matcher-native.snapshot.ts',
  'snapshots/native-headless/pi-ai-replay-metadata-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-pretool-deny-native.snapshot.ts',
  'snapshots/native-headless/fs-write-overwrite-native.snapshot.ts',
  'snapshots/native-headless/fs-delete-recreate-native.snapshot.ts',
  'snapshots/native-headless/tool-call-turn-native.snapshot.ts',
  'snapshots/native-headless/workspace-edit-native.snapshot.ts',
  'snapshots/native-headless/bash-tool-turn-native.snapshot.ts',
  'snapshots/native-headless/error-finish-native.snapshot.ts',
  'snapshots/native-headless/subagent-spawn-in-process-native.snapshot.ts',
  'snapshots/native-headless/subagent-parallel-native.snapshot.ts',
  'snapshots/native-headless/subagent-multi-native.snapshot.ts',
  'snapshots/native-headless/subagent-tool-filter-native.snapshot.ts',
  'snapshots/native-headless/subagent-max-tokens-partial-native.snapshot.ts',
  'snapshots/native-headless/subagent-depth-two-rejection-native.snapshot.ts',
  'snapshots/native-headless/workflow-run-native.snapshot.ts',
  'snapshots/native-headless/subagent-child-question-rejection-native.snapshot.ts',
  'snapshots/native-headless/ralph-loop-native.snapshot.ts',
  'snapshots/native-headless/codex-subscription-replay-metadata-native.snapshot.ts',
  'snapshots/native-headless/archify-auto-routing-native.snapshot.ts',
  'snapshots/native-headless/fs-edit-native.snapshot.ts',
  'snapshots/native-headless/fs-write-overwrite-bounded-native.snapshot.ts',
  'snapshots/native-headless/both-mode-turn-native.snapshot.ts',
  'snapshots/native-headless/parallel-tool-calls-native.snapshot.ts',
  'snapshots/native-headless/bash-spill-native.snapshot.ts',
  'snapshots/native-headless/bash-startup-timeout-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-posttool-block-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-posttool-context-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-posttool-block-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-posttool-context-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-pretool-block-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-promptsubmit-block-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-stop-continue-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-stop-continue-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-promptsubmit-block-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-promptsubmit-context-native.snapshot.ts',
  'snapshots/native-headless/hook-codex-promptsubmit-context-native.snapshot.ts',
  'snapshots/native-headless/read-image-dimension-native.snapshot.ts',
  'snapshots/native-headless/read-image-gif-native.snapshot.ts',
  'snapshots/native-headless/read-image-reencode-native.snapshot.ts',
  'snapshots/native-headless/read-image-attachment-path-native.snapshot.ts',
  'snapshots/native-headless/ptc-turn-native.snapshot.ts',
  'snapshots/native-headless/ptc-python-turn-native.snapshot.ts',
  'snapshots/native-headless/ptc-workspace-context-native.snapshot.ts',
  'snapshots/native-headless/pwsh-tool-turn-native.snapshot.ts',
  'snapshots/native-headless/compaction-recovery-native.snapshot.ts',
  'snapshots/native-headless/hook-cc-pretool-ask-native.snapshot.ts',
  'snapshots/native-headless/read-image-text-route-native.snapshot.ts',
  'snapshots/native-headless/empty-response-retry-current-native.snapshot.ts',
  'snapshots/native-headless/empty-response-retry-native.snapshot.ts',
  'snapshots/native-headless/fs-glob-sampling-native.snapshot.ts',
  'snapshots/native-headless/background-job-admission-native.snapshot.ts',
  'snapshots/native-headless/system-prompt-in-history-native.snapshot.ts',
  'snapshots/native-headless/model-switch-notice-native.snapshot.ts',
  'snapshots/native-headless/web-fetch-native.snapshot.ts',
  'snapshots/native-headless/web-search-endpoint-guidance-native.snapshot.ts',
  'snapshots/native-headless/ptc-read-image-native.snapshot.ts',
  'snapshots/native-headless/ptc-read-image-attachment-path-native.snapshot.ts',
  'snapshots/native-headless/packed-chunks-native.snapshot.ts',
  'snapshots/native-headless/pty-tools-sandbox-backend-native.snapshot.ts',
  'snapshots/native-headless/product-subagent-codex-native.snapshot.ts',
  'snapshots/native-headless/product-subagent-both-native.snapshot.ts',
  'snapshots/native-headless/product-subagent-result-diagnostic-native.snapshot.ts',
  'snapshots/native-headless/subagent-acp-diagnostic-native.snapshot.ts',
  'snapshots/native-headless/agent-instructions-native.snapshot.ts',
  'snapshots/native-headless/agent-teams-native.snapshot.ts',
  'snapshots/native-headless/lsp-definition-native.snapshot.ts',
  'snapshots/native-headless/missing-sandbox-runner-native.snapshot.ts',
  'snapshots/native-headless/partial-landlock-child-failure-native.snapshot.ts',
  'snapshots/native-headless/session-reference-spill-native.snapshot.ts',
  'snapshots/native-headless/session-query-spill-native.snapshot.ts',
  'snapshots/native-headless/skill-load-native.snapshot.ts',
  'snapshots/native-sdk/text-turn.snapshot.ts',
  'snapshots/native-sdk/legacy-text-turn.snapshot.ts',
  'snapshots/native-sdk/legacy-session-title.snapshot.ts',
  'snapshots/native-sdk/legacy-inline-image.snapshot.ts',
  'snapshots/native-sdk/legacy-system-prompt.snapshot.ts',
  'snapshots/native-sdk/legacy-ptc-turn.snapshot.ts',
  'snapshots/native-sdk/legacy-persistent-tools.snapshot.ts',
  'snapshots/native-sdk/legacy-bash-tool.snapshot.ts',
  'snapshots/native-sdk/legacy-subagent-spawn.snapshot.ts',
  'snapshots/native-sdk/legacy-subagent-fork.snapshot.ts',
  'snapshots/native-sdk/legacy-subagent-mixed.snapshot.ts',
  'snapshots/native-sdk/legacy-max-tokens.snapshot.ts',
  'snapshots/native-sdk/legacy-multi-turn.snapshot.ts',
  'snapshots/native-sdk/legacy-dsh-sdk-diagnostic.snapshot.ts',
  'snapshots/native-sdk/legacy-dynamic-route.snapshot.ts',
  'snapshots/native-sdk/legacy-list-agents.snapshot.ts',
  'snapshots/native-sdk/legacy-continuable.snapshot.ts',
  'snapshots/native-sdk/legacy-send-message.snapshot.ts',
  'snapshots/native-sdk/legacy-inheritance.snapshot.ts',
  'snapshots/native-sdk/staged-files.snapshot.ts',
  'snapshots/native-sdk/external-operation.snapshot.ts',
  'snapshots/native-sdk/inbox-moved.snapshot.ts',
  'snapshots/native-sdk/skills.snapshot.ts',
  'snapshots/native-sdk/archify.snapshot.ts',
  'snapshots/native-sdk/goal-control.snapshot.ts',
  'snapshots/native-sdk/scheduled-root-origin.snapshot.ts',
  'snapshots/native-tui/native-tui.snapshot.ts',
  'snapshots/native-tui/task-schedule.snapshot.ts',
  'snapshots/native-tui/model-controls.snapshot.ts',
  'snapshots/native-tui/preset-controls.snapshot.ts',
  'snapshots/native-tui/commands-presets.snapshot.ts',
  'snapshots/native-tui/human-interaction.snapshot.ts',
] as const

interface Scenario {
  readonly key: string
  readonly profile: string
  readonly name: string
  readonly dir: string
  readonly manifest: SnapshotManifest & {
    composition: string
    recording: 'live' | 'authored'
    header: NonNullable<SnapshotManifest['header']>
  }
}

async function scenarios(): Promise<Scenario[]> {
  const result: Scenario[] = []
  for (const profile of profiles) {
    const root = join(corpusRoot, profile)
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = join(root, entry.name)
      const path = join(dir, 'snapshot.yml')
      expect(existsSync(path), `${profile}/${entry.name}/snapshot.yml`).toBe(true)
      const manifest = parseSnapshotManifest(await readFile(path, 'utf8'), path)
      expect(manifest.scenario, `${profile}/${entry.name}: scenario`).toBe(entry.name)
      const expectedProfiles = expectedProfilesByDirectory[profile] ?? [profile]
      expect(expectedProfiles, `${profile}/${entry.name}: profile`).toContain(manifest.profile)
      expect(manifest.composition, `${profile}/${entry.name}: composition`).toBeTypeOf('string')
      expect(manifest.recording, `${profile}/${entry.name}: recording`).toMatch(/^(live|authored)$/)
      expect(manifest.header, `${profile}/${entry.name}: header`).toBeDefined()
      result.push({
        key: `${profile}/${entry.name}`,
        profile,
        name: entry.name,
        dir,
        manifest: {
          ...manifest,
          composition: manifest.composition as string,
          recording: manifest.recording as 'live' | 'authored',
          header: manifest.header as NonNullable<SnapshotManifest['header']>,
        },
      })
    }
  }
  return result
}

function referencedScenario(owner: Scenario, source: string): string {
  return source.includes('/') ? source : `${owner.profile}/${source}`
}

async function snapshotNamedTests(): Promise<string[]> {
  const files: string[] = []
  const visit = async (directory: string, relativeDir: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (['dist', 'lib', 'node_modules'].includes(entry.name)) continue
        await visit(join(directory, entry.name), join(relativeDir, entry.name))
      } else if (entry.isFile() && /\.snapshot\.tsx?$/u.test(entry.name)) {
        files.push(join(relativeDir, entry.name).split(/[/\\]/u).join('/'))
      }
    }
  }
  for (const root of ['rsh', 'snapshots']) {
    await visit(join(repoRoot, root), root)
  }
  return files.sort()
}

it('reserves the snapshot test suffix for recorded-session adapters', async () => {
  expect(await snapshotNamedTests()).toEqual([...snapshotAdapters].sort())
})

it('keeps every recorded session owned, pinned, redacted, and header-scrubbed', async () => {
  const all = await scenarios()
  const byKey = new Map(all.map(scenario => [scenario.key, scenario]))
  const pinByClass = new Map<string, Scenario>()

  for (const scenario of all) {
    if (scenario.manifest.header.pin !== true) continue
    const key = `${scenario.manifest.composition}/${scenario.manifest.header.class}`
    expect(pinByClass.has(key), `${key}: duplicate header pin`).toBe(false)
    pinByClass.set(key, scenario)
  }

  for (const scenario of all) {
    const { manifest, dir, key } = scenario
    const classKey = `${manifest.composition}/${manifest.header.class}`
    expect(pinByClass.has(classKey), `${key}: missing composition/header pin ${classKey}`).toBe(true)

    const localEntries = await readdir(dir)
    const localSessionNames = localEntries.filter(name => parseSessionFixtureName(name) !== undefined)
    if (manifest.session === undefined) {
      expect(localSessionNames.length, `${key}: owner Session fixture`).toBeGreaterThan(0)
    } else {
      expect(localSessionNames, `${key}: borrower must not own a Session fixture`).toEqual([])
      const target = resolve(dir, manifest.session.source)
      expect(existsSync(target), `${key}: session source`).toBe(true)
      const targetDir = await realpath(dirname(target))
      const sourceKey = relative(corpusRoot, targetDir).split(/[/\\]/).join('/')
      expect(byKey.has(sourceKey), `${key}: session source must name a corpus owner`).toBe(true)
      expect(byKey.get(sourceKey)?.manifest.session, `${key}: session source cannot chain through a borrower`).toBeUndefined()
      const [selectedParent] = sessionFixtureFiles(await readdir(targetDir))
      expect(basename(target), `${key}: session source must name the owner's selected parent generation`)
        .toBe(selectedParent?.name)
    }

    expect(existsSync(join(dir, 'replay.override.json')), `${key}: replay override presence`)
      .toBe(manifest.replay?.override === true)
    expect(existsSync(join(dir, 'workspace.expected')), `${key}: final workspace presence`)
      .toBe(manifest.workspace?.final === true)
    if (manifest.workspace?.final === true) {
      const expectedRoot = join(dir, 'workspace.expected')
      const expectedWorkspace = await captureExpectedWorkspaceSnapshot(expectedRoot)
      expect(existsSync(join(expectedRoot, EMPTY_WORKSPACE_MARKER)), `${key}: empty workspace marker`)
        .toBe(expectedWorkspace.length === 0)
    }
    expect(existsSync(join(dir, 'input.json')), `${key}: executable input metadata is ACP-only`)
      .toBe(scenario.profile === 'acp')
    if (scenario.profile !== 'acp') {
      expect(existsSync(join(dir, 'stdout.expected.jsonl')), `${key}: ACP transcript outside ACP`).toBe(false)
    }

    if (manifest.header.pin === true) {
      const promptSource = byKey.get(referencedScenario(scenario, manifest.header.systemPromptSource ?? scenario.name))
      const schemaSource = byKey.get(referencedScenario(scenario, manifest.header.toolSchemasSource ?? scenario.name))
      expect(promptSource, `${key}: system-prompt source`).toBeDefined()
      expect(schemaSource, `${key}: tool-schema source`).toBeDefined()
      expect(existsSync(join((promptSource as Scenario).dir, 'system-prompt.expected.md')), `${key}: system-prompt sidecar`).toBe(true)
      expect(existsSync(join((schemaSource as Scenario).dir, 'tool-schemas.expected.json')), `${key}: tool-schema sidecar`).toBe(true)
      for (const [field, source] of [
        ['system-prompt.expected.md', promptSource],
        ['tool-schemas.expected.json', schemaSource],
      ] as const) {
        const local = join(dir, field)
        if (!existsSync(local) || !(await lstat(local)).isSymbolicLink()) continue
        expect(await realpath(local), `${key}: ${field} symlink follows its manifest source`)
          .toBe(await realpath(join((source as Scenario).dir, field)))
      }
    }

    if (manifest.session !== undefined) continue
    const names = sessionFixtureNames(localEntries)
    const fixtures = await Promise.all(names.map(name => readFile(join(dir, name), 'utf8')))
    for (const name of localSessionNames) {
      assertSessionFixtureVersion(name, await readFile(join(dir, name), 'utf8'))
    }
    expect(redactSessionSnapshotIds(fixtures), `${key}: typed identity fixed point`).toEqual(fixtures)
    for (const [index, fixture] of fixtures.entries()) {
      expect(scrubSystemPrompts(fixture), `${key}/${names[index]}: system prompt must be a sidecar`).toBe(fixture)
      expect(scrubToolSchemas(fixture), `${key}/${names[index]}: tool schemas must be a sidecar`).toBe(fixture)
    }
    for (const index of manifest.header.childSystemPrompts ?? []) {
      expect(names[index], `${key}: child prompt index ${index}`).toBeDefined()
      expect(existsSync(join(dir, `system-prompt.${index}.expected.md`)), `${key}: child prompt sidecar ${index}`).toBe(true)
    }
    for (const index of manifest.header.childToolSchemas ?? []) {
      expect(names[index], `${key}: child schema index ${index}`).toBeDefined()
      expect(existsSync(join(dir, `tool-schemas.${index}.expected.json`)), `${key}: child schema sidecar ${index}`).toBe(true)
    }
  }
})

it('keeps a current-writer majority plus bounded declared historical migration coverage', async () => {
  const owners = (await scenarios()).filter(scenario => scenario.manifest.session === undefined)
  const inventory = await Promise.all(owners.map(async scenario => ({
    key: scenario.key,
    selectedVersions: sessionFixtureFiles(await readdir(scenario.dir)).map(file => file.version),
    ...(scenario.manifest.sessionFormat === undefined
      ? {}
      : { retained: scenario.manifest.sessionFormat }),
  })))

  expect(assertSnapshotCorpusPolicy(inventory)).toMatchObject({
    retainedRoles: 9,
    retainedScenarios: 7,
  })
})
