/** Exercise filtered Desktop native and HTML dependencies under its bundled Node. */

import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createRequire, findPackageJSON } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { pathToFileURL } from 'node:url'

const runtime = process.argv[2]
assert.ok(runtime, 'Pass the filtered resources/dsh directory')
const root = resolve(runtime)
const descriptor = JSON.parse(readFileSync(join(root, 'desktop-runtime.json'), 'utf8'))
assert.equal(process.versions.node, descriptor.release.nodeVersion, 'Run with the bundled Node version')
assert.equal(process.platform, descriptor.platform)
assert.equal(process.arch, descriptor.arch)
const requireRuntime = createRequire(join(root, 'package.json'))
const scratch = mkdtempSync(join(tmpdir(), 'dsh-runtime-payload-'))

/** Spawn only a fixed Node program and await the terminal's drained exit event. */
async function checkPty() {
  const pty = requireRuntime('node-pty')
  const script = join(scratch, 'pty.cjs')
  writeFileSync(script, "process.stdout.write('runtime-payload-pty-ok\\n')\n", { flag: 'wx', mode: 0o600 })
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => (
    /^(?:path|systemroot|windir|comspec)$/iu.test(name)
  )))
  Object.assign(env, { HOME: scratch, USERPROFILE: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch })
  const terminal = pty.spawn(process.execPath, [script], { cwd: scratch, env, cols: 80, rows: 24 })
  let output = ''
  let exited = false
  let timedOut = false
  let exitSubscription
  const exit = new Promise(resolveExit => {
    exitSubscription = terminal.onExit(event => {
      exited = true
      resolveExit(event)
    })
  })
  const dataSubscription = terminal.onData(data => { output += data })
  let timer
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        reject(new Error('Packaged PTY did not exit within 45 seconds'))
      }, 45_000)
    })
    const result = await Promise.race([exit, deadline])
    assert.equal(timedOut, false)
    assert.ok(result.signal === undefined || result.signal === 0, 'PTY exited without a signal')
    assert.equal(result.exitCode, 0)
    assert.match(output, /runtime-payload-pty-ok/u)
  } finally {
    clearTimeout(timer)
    dataSubscription.dispose()
    try {
      // node-pty's Windows natural-exit event closes output but leaves its ConPTY worker owned by kill().
      if (!exited || process.platform === 'win32') terminal.kill()
      await exit
    } finally {
      exitSubscription.dispose()
    }
  }
}

/** Exercise the packaged POSIX lock binding and its explicit Windows rejection. */
async function checkFlock() {
  const { tryLockExclusive } = requireRuntime('@redspark/node-addon-system/flock')
  const file = join(scratch, 'session.lock')
  const fd = openSync(file, 'wx', 0o600)
  let held = true
  try {
    if (process.platform === 'win32') {
      await assert.rejects(tryLockExclusive(fd), { code: 'ERR_FLOCK_UNSUPPORTED_PLATFORM' })
      return
    }
    await tryLockExclusive(fd)
    const contender = openSync(file, 'r+')
    try {
      await assert.rejects(tryLockExclusive(contender), error =>
        error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK')
      closeSync(fd)
      held = false
      await tryLockExclusive(contender)
    } finally {
      closeSync(contender)
    }
  } finally {
    if (held) closeSync(fd)
  }
}

/** Resolve one system function through Koffi's packaged native module. */
function checkKoffi() {
  const koffi = requireRuntime('koffi')
  const library = koffi.load(process.platform === 'win32' ? 'kernel32.dll' : null)
  try {
    const getPid = process.platform === 'win32'
      ? library.func('uint32_t __stdcall GetCurrentProcessId(void)')
      : library.func('int getpid(void)')
    assert.equal(getPid(), process.pid)
  } finally {
    library.unload()
  }
}

/** Encode and decode a pixel through the packaged libvips binary. */
async function checkSharp() {
  const sharp = requireRuntime('sharp')
  const pixel = Buffer.from([17, 103, 231])
  const png = await sharp(pixel, { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer()
  const decoded = await sharp(png).raw().toBuffer({ resolveWithObject: true })
  assert.equal(decoded.info.width, 1)
  assert.equal(decoded.info.height, 1)
  assert.equal(decoded.info.channels, 3)
  assert.deepEqual(decoded.data, pixel)
}

/** Import the pinned CUA package and its native payload without opening a desktop session. */
async function checkComputerUse() {
  const moduleManifest = requireRuntime.resolve('@redspark/rsh-computer-use/package.json')
  const manifest = findPackageJSON('@trycua/cua-driver', pathToFileURL(moduleManifest))
  assert.ok(manifest, 'Desktop contains the CUA SDK')
  const platform = process.platform
  const arch = process.arch
  const suffix = platform === 'linux' ? '-gnu' : platform === 'win32' ? '-msvc' : ''
  const nativeManifest = createRequire(realpathSync(manifest)).resolve(`@trycua/cua-driver-${platform}-${arch}${suffix}/package.json`)
  for (const artifact of [moduleManifest, manifest, nativeManifest]) {
    const location = relative(realpathSync(root), realpathSync(artifact))
    assert.ok(!isAbsolute(location) && !location.startsWith('..'), 'Computer Use resolves inside the packaged runtime')
  }
  const modulePackage = JSON.parse(readFileSync(moduleManifest, 'utf8'))
  const sdkPackage = JSON.parse(readFileSync(manifest, 'utf8'))
  const nativePackage = JSON.parse(readFileSync(nativeManifest, 'utf8'))
  assert.equal(sdkPackage.version, modulePackage.dependencies['@trycua/cua-driver'])
  assert.equal(nativePackage.version, sdkPackage.version)
  const entry = platform === 'linux'
    ? join(dirname(moduleManifest), 'lib', 'native', `linux-${arch}`, 'index.js')
    : join(dirname(manifest), sdkPackage.exports['.'].import)
  const entryLocation = relative(realpathSync(root), realpathSync(entry))
  assert.ok(!isAbsolute(entryLocation) && !entryLocation.startsWith('..'), 'The packaged SDK entry belongs to this runtime')
  const { CuaDriver, SessionPermissionMode } = await import(pathToFileURL(entry).href)
  assert.equal(typeof CuaDriver.createConfigured, 'function')
  if (platform === 'linux') {
    const mode = SessionPermissionMode.Standard
    const driver = CuaDriver.createConfigured({ claudeCodeCompatibility: false, authorization: {
      allowedModes: [mode], compatibilityMode: mode, unrestrictedAcknowledged: false,
      maxSessionTtlSeconds: 600n, maxIdleTtlSeconds: 120n,
    } })
    try {
      const { tools } = JSON.parse(await driver.listToolsJson())
      for (const name of ['rsh_x11_pin', 'rsh_x11_act']) {
        assert.ok(tools.some(tool => tool.name === name), `Missing packaged Computer Use operation ${name}`)
      }
    } finally {
      try { await driver.shutdown() } finally { driver.uniffiDestroy() }
    }
  }
}

/** Exercise Domino parsing through the HTML converter and GFM plugin used by web_fetch. */
function checkHtml() {
  const Turndown = requireRuntime('turndown')
  const { gfm } = requireRuntime('@joplin/turndown-plugin-gfm')
  const converter = new Turndown({ bulletListMarker: '-' })
  converter.use(gfm)
  const markdown = converter.turndown('<p>A &amp; B &copy;</p><ul><li>first</li><li>second</li></ul>'
    + '<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>x</td><td>7</td></tr></tbody></table>')
  assert.match(markdown, /A & B ©/u)
  assert.match(markdown, /-\s+first\n-\s+second/u)
  assert.match(markdown, /\| Name \| Value \|/u)
  assert.match(markdown, /\| x\s+\| 7\s+\|/u)
}

try {
  await checkFlock()
  checkKoffi()
  await checkSharp()
  await checkComputerUse()
  checkHtml()
  await checkPty()
} finally {
  // This private tree contains only fixture files; Windows may release handles after terminal exit.
  await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
}

// Natural event-loop drain includes node-pty's worker and console-list helper teardown.
process.once('beforeExit', () => {
  console.log(JSON.stringify({ node: process.versions.node, platform: process.platform, arch: process.arch,
    flock: process.platform === 'win32' ? 'unsupported-platform-verified' : true,
    koffi: true, sharp: true, computerUse: true, html: true, pty: true }))
})
