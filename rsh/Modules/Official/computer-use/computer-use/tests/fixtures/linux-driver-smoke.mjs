/** Runs against the built driver under a private X server and D-Bus session. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

assert.equal(process.platform, 'linux')
assert.ok(process.env.DISPLAY && process.env.DBUS_SESSION_BUS_ADDRESS)
const { CuaDriver, SessionPermissionMode } = await import(`../../lib/native/linux-${process.arch}/index.js`)
const mode = SessionPermissionMode.Standard
const scratch = await mkdtemp(join(tmpdir(), 'rsh-computer-use-x11-'))
const session = 'linux-window-smoke'
const children = []
let fixture
let driver

function start(command, args, env) {
  const child = spawn(command, args, { env, stdio: 'inherit' })
  const run = { child, closed: new Promise(resolve => child.once('close', resolve)), error: undefined }
  child.once('error', error => { run.error = error })
  children.unshift(run)
  return child
}

async function fixtureState() {
  try { return JSON.parse(await readFile(join(scratch, 'state.json'), 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

async function until(read) {
  const deadline = performance.now() + 10_000
  while (performance.now() < deadline) {
    for (const run of children) if (run.error) throw run.error
    assert.equal(fixture.exitCode, null, 'GTK fixture must remain running')
    const value = await read()
    if (value !== undefined && value !== false) return value
    await setTimeout(25)
  }
  throw new Error('The GTK fixture did not reach the expected state.')
}

try {
  const busReply = execFileSync('gdbus', ['call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus',
    '--method', 'org.a11y.Bus.GetAddress'], { encoding: 'utf8', timeout: 10_000 })
  const bus = /^\('([^']+)',\)/u.exec(busReply)?.[1]
  assert.ok(bus)
  const service = await readFile('/usr/share/dbus-1/accessibility-services/org.a11y.atspi.Registry.service', 'utf8')
  const registry = /^Exec=(\S+)/mu.exec(service)?.[1]
  assert.ok(registry)
  process.env.AT_SPI_BUS_ADDRESS = bus
  start(registry, [], { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus })
  execFileSync('gdbus', ['wait', '--address', bus, '--timeout', '10', 'org.a11y.atspi.Registry'], { timeout: 12_000 })
  fixture = start('/usr/bin/python3', [fileURLToPath(new URL('x11-controls.py', import.meta.url)), scratch], {
    ...process.env, GDK_BACKEND: 'x11', GTK_MODULES: 'atk-bridge', NO_AT_BRIDGE: '0',
  })
  await until(fixtureState)
  driver = CuaDriver.createConfigured({
    claudeCodeCompatibility: false,
    authorization: {
      allowedModes: [mode], compatibilityMode: mode, unrestrictedAcknowledged: false,
      maxSessionTtlSeconds: 600n, maxIdleTtlSeconds: 120n,
    },
  })
  const pid = fixture.pid
  assert.ok(pid)
  const call = (tool, args) => driver.callTool(tool, JSON.stringify({ pid, ...args }), { signal: AbortSignal.timeout(10_000) })
  const data = result => JSON.parse(result.structuredJson ?? '{}')
  const windows = await until(async () => {
    const result = await driver.listWindows({ pid }, { signal: AbortSignal.timeout(10_000) })
    return result.windows.length >= 2 && result.windows
  })
  const approved = windows.find(window => window.title === 'Approved fixture')
  const sibling = windows.find(window => window.title === 'Sibling fixture')
  assert.ok(approved && sibling)
  const window_id = Number(approved.windowId)
  const pin = await call('rsh_x11_pin', { window_id })
  assert.equal(pin.isError, false, pin.text)
  const window_generation = data(pin).rsh_window_generation
  assert.equal(typeof window_generation, 'string')
  const target = { window_id, window_generation, session }
  const snapshot = () => call('get_window_state', { ...target, tree_format: 'elements', include_accessibility_tree: true,
    include_screenshot: false, max_elements: 64, max_depth: 16 })
  const scoped = await until(async () => {
    const tree = data(await snapshot())
    return tree.window_scope_proven === true && tree.elements?.some(row => row.label === 'Approved fixture entry')
      && tree
  })
  assert.ok(!scoped.elements.some(row => row.label === 'Separate sibling window'))
  async function element(label) {
    const tree = data(await snapshot())
    assert.equal(tree.window_scope_proven, true)
    const token = tree.elements.find(row => row.label === label)?.element_token
    assert.equal(typeof token, 'string', label)
    return token
  }
  const act = (action, element_token, fields = {}) => call('rsh_x11_act', { ...target, action, element_token, ...fields })
  const refused = result => assert.equal(data(result).rsh_status, 'refused', result.text)

  assert.equal((await act('click', await element('Apply fixture selection'))).isError, false)
  await until(async () => (await fixtureState())?.clicks === 1)
  assert.equal((await act('type_text', await element('Approved fixture entry'), { text: 'RSH 输入' })).isError, false)
  await until(async () => (await fixtureState())?.text === '前RSH 输入后')

  const beforeRename = await element('Apply fixture selection')
  await writeFile(join(scratch, 'rename'), '', { flag: 'wx' })
  await until(async () => (await fixtureState())?.phase === 'renamed')
  refused(await act('click', beforeRename))

  const final = data(await snapshot())
  const movedButton = final.elements.find(row => row.label === 'Changed fixture action').element_token
  const movedEntry = final.elements.find(row => row.label === 'Approved fixture entry').element_token
  await writeFile(join(scratch, 'move'), '', { flag: 'wx' })
  await until(async () => (await fixtureState())?.phase === 'moved')
  refused(await act('click', movedButton))
  refused(await act('type_text', movedEntry, { text: 'Unexpected' }))
  assert.deepEqual(await fixtureState(), {
    clicks: 1, replacement_clicks: 0, text: '前RSH 输入后', phase: 'moved',
  })
  const wrongWindow = await call('get_window_state', { ...target, window_id: Number(sibling.windowId), include_screenshot: false })
  assert.equal(wrongWindow.isError, true)

  await writeFile(join(scratch, 'overlap'), '', { flag: 'wx' })
  await until(async () => (await fixtureState())?.phase === 'overlapping')
  for (const window of [approved, sibling]) {
    const window_id = Number(window.windowId)
    const pin = await call('rsh_x11_pin', { window_id })
    assert.equal(pin.isError, false, pin.text)
    const result = await call('get_window_state', { window_id, window_generation: data(pin).rsh_window_generation,
      session, tree_format: 'elements', include_accessibility_tree: true, include_screenshot: false })
    assert.equal(result.isError, false, result.text)
    const overlap = data(result)
    assert.equal(overlap.window_scope_proven, false)
    assert.equal(overlap.degraded, true)
    assert.deepEqual(overlap.elements, [])
    assert.deepEqual(result.images, [])
  }
  await writeFile(join(scratch, 'destroy'), '', { flag: 'wx' })
  await until(async () => (await fixtureState())?.phase === 'destroyed')
  assert.equal((await snapshot()).isError, true)
  console.log('Linux Computer Use verified scoped input, stale control rejection, and ambiguous window observation.')
} finally {
  try {
    if (driver !== undefined) {
      try { await driver.endSession({ session }) }
      finally {
        try { await driver.shutdown() } finally { driver.uniffiDestroy() }
      }
    }
  } finally {
    for (const run of children) {
      run.child.kill('SIGKILL')
      await run.closed
    }
    await rm(scratch, { recursive: true, force: true })
  }
}
