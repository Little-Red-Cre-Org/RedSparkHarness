// Shared Session-fixture and ARIA-golden helpers for Web tests.
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import {
  assertSessionFixtureVersion,
  captureExpectedWorkspaceSnapshot,
  captureWorkspaceSnapshot,
  parseSessionFixtureName,
  parseSnapshotManifest,
  redactSessionSnapshotIds,
  scrubModelRequestBulk,
  sessionFixtureFiles,
  sessionFixtureName,
} from '@redspark/rsh-session-snapshot'
import { parseSessionLog, prepareSessionSnapshotFixtureForComparison } from '@redspark/rsh-llm-replay'
import { SESSION_FORMAT_VERSION, type SessionEvent } from '@redspark/rsh-session'

/** Snapshot mode for the lane, from $RSH_SNAPSHOT (same vocabulary as the other snapshot suites). */
export type WebSnapshotMode = 'replay' | 'record' | 'refresh'

/**
 * Resolve and validate the lane's snapshot mode.
 * @returns the active mode; unset/empty selects replay.
 */
export function webSnapshotMode(): WebSnapshotMode {
  const value = process.env.RSH_SNAPSHOT
  if (value === undefined || value === '' || value === 'replay') return 'replay'
  if (value === 'record' || value === 'refresh') return value
  throw new Error(`RSH_SNAPSHOT must be replay, record, or refresh; got ${JSON.stringify(value)}`)
}

/**
 * Compare a session-driven Web scenario's complete workspace with its committed independent expected state.
 * @param scenarioDir - Absolute recorded-session scenario directory.
 * @param workspaceRoot - Absolute cwd used by the controlled session.
 */
export async function assertFinalWorkspaceSnapshot(scenarioDir: string, workspaceRoot: string): Promise<void> {
  const manifestPath = join(scenarioDir, 'snapshot.yml')
  const manifest = parseSnapshotManifest(await readFile(manifestPath, 'utf8'), manifestPath)
  expect(manifest.workspace?.final, `${manifest.scenario ?? scenarioDir}: mutating Web scenario declares workspace.final`)
    .toBe(true)
  const actual = await captureWorkspaceSnapshot(workspaceRoot)
  const expected = await captureExpectedWorkspaceSnapshot(join(scenarioDir, 'workspace.expected'))
  expect(actual, `${manifest.scenario ?? scenarioDir}: complete final workspace`).toEqual(expected)
}

/**
 * Resolve one requested fixture role to its highest committed generation.
 * @param path - any generation path for the requested parent or child role.
 * @param allowAbsent - Keep an absent canonical path only for an override-only replay script.
 * @returns the highest canonical sibling generation, or the input for non-Session files.
 */
export async function selectedSessionFixture(path: string, allowAbsent = false): Promise<string> {
  const requested = parseSessionFixtureName(basename(path))
  if (requested === undefined) return path
  const entries = await readdir(dirname(path))
  if (allowAbsent && !entries.some(name => parseSessionFixtureName(name) !== undefined)) return path
  const selected = sessionFixtureFiles(entries)
    .find(candidate => candidate.index === requested.index)
  if (selected === undefined) throw new Error(`${path}: missing Session fixture role ${requested.index}`)
  const resolved = join(dirname(path), selected.name)
  assertSessionFixtureVersion(selected.name, await readFile(resolved, 'utf8'))
  return resolved
}

/**
 * Return the current-writer target without replacing the requested older fixture.
 * @param path - any canonical fixture generation for one role.
 * @param version - generation emitted by the current writer.
 * @returns the canonical sibling path for that role and generation.
 */
export function recordedSessionFixturePath(path: string, version: number): string {
  const fixture = parseSessionFixtureName(basename(path))
  if (fixture === undefined) throw new Error(`record harvest: invalid Session fixture path ${path}`)
  return join(dirname(path), sessionFixtureName(fixture.index, version))
}

function mapJsonStringValues(value: unknown, map: (value: string) => string): unknown {
  if (typeof value === 'string') return map(value)
  if (Array.isArray(value)) return value.map(item => mapJsonStringValues(item, map))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      mapJsonStringValues(item, map),
    ]))
  }
  return value
}

/**
 * The user prompts recorded in a fixture, in order — the single source tying
 * spec drive steps to recorded reality so script and fixture cannot drift.
 * @param fixtureText - raw session.jsonl contents.
 * @returns the recorded user prompt texts.
 */
export function fixtureUserPrompts(fixtureText: string): string[] {
  return parseSessionLog(fixtureText).flatMap((event) => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') return []
    const text = event.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
    return text.length > 0 ? [text] : []
  })
}

/** Deterministic UUID used when a seed fixture's typed identity token is materialized. */
export function fixtureIdentity(
  kind: 'message' | 'approval' | 'workflow' | 'command' | 'rpc' | 'retry' | 'id',
  ordinal: number,
): string {
  const hex = createHash('sha256').update(`${kind}:${ordinal}`).digest('hex').slice(0, 32).split('')
  hex[12] = '4'
  hex[16] = ['8', '9', 'a', 'b'][Number.parseInt(hex[16] as string, 16) % 4] as string
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`
}

/**
 * Rewrite one seed fixture's tokens for a temp world without a booted scaffold.
 * @param fixtureText - session JSONL containing fixture tokens.
 * @param id - Session id that replaces `{{session:1}}`.
 * @param workspaceCwd - workspace that replaces `{{cwd}}` and the recorded cwd.
 * @param harnessHome - Harness home that replaces `{{harnessHome}}`.
 * @returns the realized JSONL text.
 */
export function realizeSeedText(fixtureText: string, id: string, workspaceCwd: string, harnessHome: string): string {
  const firstLine = fixtureText.split(/\r?\n/).find(line => line.trim().length > 0)
  const fixtureCwd = firstLine === undefined
    ? undefined
    : (JSON.parse(firstLine) as { cwd?: unknown }).cwd
  return fixtureText.split(/\r?\n/).map((line) => {
    if (line.trim() === '') return line
    const realized = mapJsonStringValues(JSON.parse(line), (value) => {
      let result = typeof fixtureCwd === 'string'
        ? value.split(fixtureCwd).join(workspaceCwd)
        : value
      result = result
        .split('{{sessionId}}').join(id)
        .split('{{session:1}}').join(id)
        .replace(/\{\{session:([2-9]\d*)\}\}/g, (_token, ordinal: string) => `${id}-child-${ordinal}`)
        .replace(/\{\{(message|approval|workflow|command|rpc|retry|id):([1-9]\d*)\}\}/g, (_token, kind: string, ordinal: string) =>
          fixtureIdentity(kind as 'message' | 'approval' | 'workflow' | 'command' | 'rpc' | 'retry' | 'id', Number(ordinal)))
        .split('{{harnessHome}}').join(harnessHome)
        .split('{{cwd}}').join(workspaceCwd)
      return result
    })
    return JSON.stringify(realized)
  }).join('\n')
}

/** Give a migrated fixture stream positive relative timing before its final wall-clock rebase. */
function spreadMigratedSeedStream(
  stream: SessionEvent<'assistant/message'>['data']['stream'],
): SessionEvent<'assistant/message'>['data']['stream'] {
  let nextTime = 0
  return stream.map((record) => {
    if ('time' in record) {
      const timed = { ...record, time: nextTime }
      nextTime += 1
      return timed
    }
    const timed = { ...record, time0: nextTime }
    nextTime += record.dt.reduce((total, delta) => total + delta, 0) + 1
    return timed
  })
}

/**
 * Parse a committed web seed fixture through the replay reader.
 * @param fixtureText - session JSONL fixture contents.
 * @returns the current header line, parsed header, and logical events.
 */
export function parseSeedFixture(fixtureText: string): {
  headerLine: string
  header: Record<string, unknown>
  events: SessionEvent[]
} {
  const sourceHeaderLine = fixtureText.split(/\r?\n/).find(line => line.trim().length > 0)
  if (sourceHeaderLine === undefined) throw new Error('seed fixture has no session header')
  const sourceHeader = JSON.parse(sourceHeaderLine) as { version?: unknown }
  const current = prepareSessionSnapshotFixtureForComparison(fixtureText)
  const headerLine = current.split(/\r?\n/).find(line => line.trim().length > 0)
  if (headerLine === undefined) throw new Error('seed fixture has no session header')
  const header = JSON.parse(headerLine) as Record<string, unknown>
  if (header.type !== 'session') throw new Error('seed fixture must start with a session header')
  const events = parseSessionLog(current).map((event) => {
    if (sourceHeader.version === SESSION_FORMAT_VERSION) return event
    if (event.type === 'assistant/message') {
      return { ...event, data: { ...event.data, stream: spreadMigratedSeedStream(event.data.stream) } }
    }
    if (event.type === 'assistant/attempt') {
      return { ...event, data: { ...event.data, stream: spreadMigratedSeedStream(event.data.stream) } }
    }
    return event
  })
  return { headerLine, header, events }
}

/**
 * Render logical events as an envelope-free web seed fixture.
 * @param headerLine - original session header line.
 * @param events - logical session events in order.
 * @returns projected session JSONL.
 */
export function renderSeedFixture(
  headerLine: string,
  events: readonly ({ readonly seq: number; readonly time: number } & object)[],
): string {
  return [
    headerLine,
    ...events.map(({ seq: _seq, time: _time, ...event }) => JSON.stringify(event)),
    '',
  ].join('\n')
}

/**
 * Relative-time buckets rendered by a dated row, in both dictionaries.
 *
 * Opt-in per capture: a session-tree golden asserts its own literal age (a
 * fresh row reads `now`, an older one does not), so collapsing the vocabulary
 * everywhere would delete that assertion. A region whose rows are dated from
 * live wall-clock state asks for it instead. Anchored on an aria label's
 * closing quote, where the bucket is always last.
 */
const ARIA_AGE =
  /(?:now|\d+min|\d+h|\d+d|\d+mo|\d+y|刚刚|\d+分钟|\d+小时|\d+天|\d+个月|\d+年)(?=")/g

/** Normalize variable paths, identities, and wall-clock measurements in an ARIA snapshot. */
function normalizeAria(snapshot: string, workspaceCwd: string, age: boolean): string {
  // The session heading renders the workspace's basename, not the full
  // path, so both spellings must collapse to the token.
  const base = workspaceCwd.split('/').pop()!
  return (age ? snapshot.replace(ARIA_AGE, '{{age}}') : snapshot)
    .split(workspaceCwd).join('{{cwd}}')
    .split(base).join('{{workspace}}')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '{{uuid}}')
    // The optional space in `\d+m ?\d+s` covers both minute spellings: the
    // stats line's compact `2m42s` and the message-chrome template's `2m 42s`.
    .replace(
      /~\d+(?:y(?: \d+mo)?|mo(?: \d+d)?)|\b(?:\d+d(?: \d+h(?: \d+m \d+s)?)?|\d+h \d+m \d+s|\d+m ?\d+s|\d+(?:\.\d+)?s|\d+(?:\.\d+)?ms)\b/g,
      duration => duration.startsWith('~') ? duration : '{{duration}}',
    )
    .replace(/\b\d[\d,]*(?:\.\d+)? ms\b/g, '{{duration}}')
    .replace(
      /约\d+(?:年(?:\d+个月)?|个月(?:\d+天)?)|\d+(?:天(?:\d+小时(?:\d+分\d+秒)?)?|小时\d+分\d+秒|分\d+秒|(?:\.\d+)?秒)/g,
      duration => duration.startsWith('约') ? duration : '{{duration}}',
    )
    .replace(/\d+(?:\.\d+)?(?= tok\/s(?!\w))/g, '{{throughput}}')
    // Seeded compaction prices realized file paths, whose length differs
    // between local worktrees and CI scratch directories.
    .replace(/(Compacted \d+ history items \(~)\d+( tokens\))/g, '$1{{tokens}}$2')
    // Session summaries and Message IconActions clocks cross calendar
    // boundaries; collapse every shape so goldens stay stable across them.
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '{{timestamp}}')
    .replace(/\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}/g, '{{clock}}')
    .replace(/\d{1,2}月\d{1,2}日 \d{2}:\d{2}/g, '{{clock}}')
    .replace(/(?<!\d)\d{1,2}:\d{2}:\d{2}(?:\.\d+)?(?:\s*[AP]M)?(?!\d)/gi, '{{clock}}')
    .replace(/(?<!\d)\d{2}:\d{2}(?!\d)/g, '{{clock}}')
}

/**
 * Capture the region's aria snapshot at a settled milestone: poll until two
 * consecutive normalized captures are equal — a single-shot capture races the
 * last React commits.
 * @param page - the page under test.
 * @param selector - the region locator selector.
 * @param workspaceCwd - normalization input.
 * @param options - `normalizeAge` collapses relative-time buckets to `{{age}}`
 *   for a region whose rows are dated from live wall-clock state;
 *   `replacements` tokenizes scenario-owned values before generic normalization.
 * @returns the stable normalized snapshot.
 */
export async function captureStableAria(
  page: Page,
  selector: string,
  workspaceCwd: string,
  options: {
    normalizeAge?: boolean
    replacements?: readonly (readonly [value: string, token: string])[]
  } = {},
): Promise<string> {
  const region = page.locator(selector).first()
  const age = options.normalizeAge === true
  const normalize = (snapshot: string): string => {
    for (const [value, token] of options.replacements ?? []) {
      snapshot = snapshot.split(value).join(token)
    }
    return normalizeAria(snapshot, workspaceCwd, age)
  }
  let previous = normalize(await region.ariaSnapshot())
  await expect.poll(async () => {
    const current = normalize(await region.ariaSnapshot())
    const stable = current === previous
    previous = current
    return stable
  }, { timeout: 5_000, message: 'aria snapshot did not stabilize' }).toBe(true)
  return previous
}

/**
 * Compare a normalized golden, or rewrite it under refresh. Refresh is the
 * ONLY writer: a missing golden in replay mode fails with the healing command
 * instead of silently self-bootstrapping.
 * @param goldenPath - the committed ui.expected.md path.
 * @param actual - the stable normalized snapshot.
 * @param mode - the active snapshot mode.
 */
export async function compareOrRefreshGolden(goldenPath: string, actual: string, mode: WebSnapshotMode): Promise<void> {
  const payload = `${actual}\n`
  if (mode === 'refresh') {
    await writeFile(goldenPath, payload)
    return
  }
  if (!existsSync(goldenPath)) {
    throw new Error(`missing golden ${goldenPath} — run RSH_SNAPSHOT=refresh pnpm run test:web to generate it`)
  }
  expect(payload).toBe(await readFile(goldenPath, 'utf8'))
}

/**
 * Fixture-inventory guard: the scenario directory holds exactly the expected
 * files and every committed JSONL is a header-scrubbed, typed-redaction fixed point.
 * @param dir - the scenario snapshot directory.
 * @param expected - the exact expected file inventory.
 * @param profile - expected `snapshot.yml` profile. Defaults to `web`.
 */
export async function assertFixtureInventory(dir: string, expected: string[], profile = 'web'): Promise<void> {
  const entries = (await readdir(dir)).sort()
  const ownsManifest = entries.includes('snapshot.yml')
  const artifacts = entries.filter(name => name !== 'snapshot.yml')
  const roleInventory = (names: readonly string[]): string[] => [...new Set(names.map((name) => {
    const fixture = parseSessionFixtureName(name)
    return fixture === undefined ? name : sessionFixtureName(fixture.index, 0)
  }))].sort()
  expect(roleInventory(artifacts)).toEqual(roleInventory(expected))
  if (ownsManifest) {
    const manifestPath = join(dir, 'snapshot.yml')
    const manifest = parseSnapshotManifest(await readFile(manifestPath, 'utf8'), manifestPath)
    expect(manifest.profile).toBe(profile)
    if (manifest.session === undefined) {
      expect(
        artifacts.some(name => parseSessionFixtureName(name)?.index === 0),
        `${dir}: session owner must carry a canonical parent Session fixture`,
      ).toBe(true)
    } else {
      expect(existsSync(resolve(dir, manifest.session.source)), `${dir}: session source`).toBe(true)
    }
  }
  for (const entry of artifacts.filter(name => name.endsWith('.jsonl'))) {
    const content = await readFile(join(dir, entry), 'utf8')
    expect(scrubModelRequestBulk(content), `${dir}/${entry} carries prompt text or tool-schema bulk`).toBe(content)
    expect(redactSessionSnapshotIds([content]), `${dir}/${entry} carries unredacted identities`).toEqual([content])
  }
}
