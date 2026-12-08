/** Native Desktop Session round trip through Electron's real private Host byte pipes. */
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { createRequire, findPackageJSON } from 'node:module'
import type { NativeSessionFollowFrame } from '@redspark/rsh-client-native-session/follow-types'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { execa } from 'execa'
import { resolveDesktopPaths } from '../../rsh/Programs/Desktop/src/paths.ts'
import { DesktopProjectManager } from '../../rsh/Programs/Desktop/src/project-manager.ts'
import { writeDesktopRuntime } from '../../rsh/Programs/Desktop/src/runtime-tree.ts'
import { desktopRuntimeFileExclusion } from '../../rsh/Programs/Desktop/scripts/runtime-file-policy.ts'
import { DesktopBackendController } from '../../rsh/Programs/Desktop/src/backend-controller.ts'
import { DesktopHostProcess } from '../../rsh/Programs/Desktop/src/host-process.ts'
import { shippedNativeProfileComposition } from '../../rsh/Programs/CLI/src/native-profile-template.ts'
import { SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { normalizeSessionSnapshot, redactSessionSnapshotIds, normalizedSystemPrompts, normalizedToolSchemas,
  formatSystemPromptSnapshot, formatToolSchemasSnapshot, sessionFixtureName } from '@redspark/rsh-session-snapshot'

const repository = fileURLToPath(new URL('../../', import.meta.url))
const scenario = fileURLToPath(new URL('./native-session-core/', import.meta.url))

it('executes and cold-resumes a native Desktop Session over private framed pipes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rsh-desktop-native-'))
  const runtime = join(home, 'runtime')
  const deployment = join(home, 'deployment')
  let host: DesktopHostProcess | undefined
  let backend: DesktopBackendController<DesktopHostProcess> | undefined
  const diagnostics: string[] = []
  try {
    const fixture = process.env.RSH_SNAPSHOT === 'refresh' ? undefined
      : readFileSync(join(scenario, sessionFixtureName(0, SESSION_FORMAT_VERSION)), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { type?: string; data?: { content?: { type: string; text?: string }[] } })
    const inputs = fixture?.filter(event => event.type === 'user/message')
      .map(event => event.data?.content?.find(block => block.type === 'text')?.text)
      ?? ['Native desktop input.', 'Continue the native desktop conversation.']
    if (inputs.length !== 2 || inputs.some(text => text === undefined)) throw new Error('recorded Desktop Session requires two user inputs')
    const shipped = shippedNativeProfileComposition(home, 'native-web').installations
    const sessionConfig = shipped.find(row => row.plugin === '@redspark/rsh-native-web-session-controller')?.config
    const workspaceStorage = shipped.filter(row => ['storage-hub', 'storage-json', 'storage-domain', 'workspace', 'tools', 'approval', 'attachments'].includes(row.id))
    if (sessionConfig === undefined) throw new Error('shipped native-web omitted Session settings')
    const deployed = await execa('pnpm', ['--config.node-linker=hoisted', '--config.enable-global-virtual-store=false', '--config.inject-workspace-packages=true', '--filter', '@redspark/rsh-desktop-host', 'deploy', '--prod', deployment], { cwd: repository, reject: false })
    const script = '@redspark/rsh-subprocess-local'
    const reviewed = "  '" + script + "@file:rsh/Core/subprocess/subprocess-local': true"
    expect(readFileSync(join(repository, 'pnpm-workspace.yaml'), 'utf8')).toContain(reviewed)
    if (deployed.exitCode !== 0) {
      // Deploy uses an absolute locator for this workspace package.
      const locator = script + '@' + pathToFileURL(join(repository, 'rsh/Core/subprocess/subprocess-local')).href
      const ignored = (deployed.stderr + deployed.stdout).split('\n').find(line => line.includes('ERR_PNPM_IGNORED_BUILDS'))
      expect(ignored?.trimEnd().split('Ignored build scripts: ').at(1)).toBe(locator)
      const workspaceFile = join(deployment, 'pnpm-workspace.yaml')
      const settings = readFileSync(workspaceFile, 'utf8')
      const pending = settings.split('\n').filter(line => line.includes('set this to true or false'))
      const absolute = '  ' + JSON.stringify(locator) + ': true'
      if (pending.length > 0) expect(pending).toEqual(["  '" + locator + "': set this to true or false"])
      const approval = pending[0] ?? reviewed
      expect(settings).toContain(approval)
      writeFileSync(workspaceFile, settings.replace(approval, () => absolute))
      const rebuilt = await execa('pnpm', ['--dir', deployment, 'rebuild', script], { cwd: repository, reject: false })
      expect(rebuilt.exitCode, rebuilt.stderr).toBe(0)
    }
    const modules = join(deployment, 'node_modules')
    cpSync(modules, join(runtime, 'node_modules'), { recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(modules, path), process) === undefined })
    const hostPackage = join(runtime, 'node_modules/@redspark/rsh-desktop-host')
    mkdirSync(hostPackage)
    for (const file of ['lib', 'package.json']) cpSync(join(deployment, file), join(hostPackage, file), { recursive: true, dereference: true })
    writeFileSync(join(runtime, 'package.json'), JSON.stringify({ name: 'desktop-runtime-snapshot', private: true, type: 'module' }))
    const version = JSON.parse(readFileSync(join(hostPackage, 'package.json'), 'utf8')).version as string
    const shared = readdirSync(join(runtime, 'node_modules/@redspark')).map(name => '@redspark/' + name)
    const pnpmVersion = (await execa('pnpm', ['--version'], { cwd: repository })).stdout.trim()
    writeDesktopRuntime(runtime, { version, nodeVersion: process.versions.node, pnpmVersion }, shared)
    const requireRuntime = createRequire(join(runtime, 'package.json'))
    const builtinManifest = requireRuntime.resolve('@redspark/rsh-computer-use/package.json')
    const linuxSdk = process.platform === 'linux'
    const sdkManifest = linuxSdk ? undefined : findPackageJSON('@trycua/cua-driver', pathToFileURL(builtinManifest))
    if (!linuxSdk && sdkManifest === undefined) throw new Error('Deployed Computer Use SDK is missing')
    const sdkEntry = sdkManifest === undefined
      ? join(dirname(builtinManifest), 'lib', 'native', `linux-${process.arch}`, 'index.js')
      : join(dirname(sdkManifest), (JSON.parse(readFileSync(sdkManifest, 'utf8')) as { exports: { '.': { import: string } } }).exports['.'].import)
    const sdkRelative = relative(realpathSync(runtime), realpathSync(sdkEntry))
    expect(isAbsolute(sdkRelative) || sdkRelative.startsWith('..')).toBe(false)
    const sdkURL = pathToFileURL(sdkEntry).href
    const loadedSdk = await execa(process.execPath, ['--input-type=module', '-e',
      `const { CuaDriver, SessionPermissionMode } = await import(${JSON.stringify(sdkURL)});
       if (typeof CuaDriver.createConfigured !== "function") throw new Error("Missing SDK");
       if (${linuxSdk}) {
         const mode = SessionPermissionMode.Standard;
         const driver = CuaDriver.createConfigured({ claudeCodeCompatibility: false, authorization: {
           allowedModes: [mode], compatibilityMode: mode, unrestrictedAcknowledged: false,
           maxSessionTtlSeconds: 600n, maxIdleTtlSeconds: 120n,
         } });
         try {
           const { tools } = JSON.parse(await driver.listToolsJson());
           for (const name of ["rsh_x11_pin", "rsh_x11_act"]) {
             if (!tools.some(tool => tool.name === name)) throw new Error("Missing built-in Computer Use operation: " + name);
           }
         } finally { await driver.shutdown(); driver.uniffiDestroy(); }
       }`],
    { cwd: runtime, reject: false, env: { NODE_OPTIONS: '' } })
    expect(loadedSdk.exitCode, loadedSdk.stderr).toBe(0)
    const clientManifest = join(runtime, 'node_modules/@redspark/rsh-client-native-application/package.json')
    expect(existsSync(clientManifest), deployed.stdout).toBe(true)
    const realClient = realpathSync(clientManifest)
    expect(realClient.startsWith(realpathSync(runtime)), realClient).toBe(true)
    const paths = resolveDesktopPaths(home)
    const project = paths.profile
    const workspace = join(home, 'work')
    const storage = join(home, 'sessions')
    mkdirSync(project, { recursive: true }); mkdirSync(workspace)
    const model = join(project, 'node_modules', 'desktop-fixture-model')
    mkdirSync(model, { recursive: true })
    writeFileSync(join(model, 'package.json'), JSON.stringify({
      name: 'desktop-fixture-model', version: '1.0.0', type: 'module', exports: { './native': './native.mjs', './package.json': './package.json' },
      dsh: { native: { apiVersion: 1, entry: './native', targets: ['host'], requires: ['approval'], optional: [], provides: ['model'] } },
    }))
    writeFileSync(join(model, 'native.mjs'), `import { writeFileSync } from 'node:fs';
  export const plugin = { apiVersion: 1, name: 'desktop-fixture-model', targets: ['host'], requires: ['approval'], provides: ['model'],
  resolve: () => context => { writeFileSync(${JSON.stringify(join(home, 'activated.txt'))}, 'active');
  context.effect(context.require('approval').registerAnswerer(() => {
    writeFileSync(${JSON.stringify(join(home, 'generic-approver.txt'))}, 'called');
    return 'allowed-once';
  }));
  context.provide('model', { async *stream(request) {
  writeFileSync(${JSON.stringify(join(home, 'model-request.json'))}, JSON.stringify(request));
  if (!request.messages.some(message => message.content.some(block => block.type === 'tool-result'))) {
    yield { type: 'block-start', index: 0, blockType: 'tool-call', toolName: 'computer_use_discover', callId: 'fixture-discover' };
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'fixture-discover', name: 'computer_use_discover',
      arguments: JSON.stringify({ app: 'Calculator' }) } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
    return;
  }
  const text = 'Native desktop answer.';
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
  } }); } }`)
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: '@redspark/rsh-desktop-runtime', version: '0.0.0', private: true,
      dsh: { profile: { runtime: 'native', config: 'rsh.profile.json' } } }))
    writeFileSync(join(project, 'rsh.client.json'), JSON.stringify({ formatVersion: 1, installations: [
      { id: 'application', plugin: '@redspark/rsh-client-native-application' },
      { id: 'renderer', plugin: '@redspark/rsh-client-ui-renderer' },
      { id: 'connection', plugin: '@redspark/rsh-client-connection' },
      { id: 'session', plugin: '@redspark/rsh-client-native-session' },
    ] }))
    const rows = [
      ['sessions', 'native-web-session-controller', { ...sessionConfig as object,
        cwd: workspace, provider: 'mock', model: 'fixture', systemPrompt: 'Answer the user.', maxSteps: 3 }],
      ['agents', 'native-agent'], ['execution', 'native-session-execution'], ['model-execution', 'native-model-execution'],
      ['fs', 'fs-local', { cwd: workspace }], ['storage', 'session-persistence-jsonl', { root: storage, compression: 'none' }],
      ['credentials', 'credentials-local', { path: join(home, 'credentials.json') }],
    ] as const
    writeFileSync(join(project, 'rsh.profile.json'), JSON.stringify({ formatVersion: 1, scopes: [{ id: 'root' }], installations: [
      ...workspaceStorage,
      ...rows.map(([id, name, config]) => ({ id, plugin: `@redspark/rsh-${name}`, scope: 'root', ...config === undefined ? {} : { config } })),
      { id: 'model', plugin: 'desktop-fixture-model', scope: 'root' },
    ] }))
    const manager = new DesktopProjectManager(paths, { node: process.execPath, pnpm: 'unused', dsh: runtime })
    const start = (onFailure?: (error: Error) => void): DesktopHostProcess => new DesktopHostProcess(
      process.execPath, runtime, project, undefined, { ...process.env, RSH_HOME: home }, onFailure,
      (_label, detail) => { diagnostics.push(String(detail)) },
    )
    const sessionId = 'native-desktop-recorded'
    const manifestPath = join(project, 'package.json')
    const manifest = readFileSync(manifestPath, 'utf8')
    const refusal = async (message: string): Promise<void> => {
      host = start()
      diagnostics.length = 0
      await expect(host.start()).rejects.toThrow()
      await host.stop()
      expect(diagnostics.join('\n')).toContain(message)
      host = undefined
      expect(existsSync(join(home, 'activated.txt'))).toBe(false)
    }
    const live = JSON.parse(manifest)
    live.dsh.profile.configReload = 'live'
    writeFileSync(manifestPath, JSON.stringify(live))
    await refusal('native profiles require configReload startup')
    writeFileSync(manifestPath, manifest)
    const patch = join(project, 'desktop.cordis.yml')
    writeFileSync(patch, '- id: legacy\n')
    await refusal('cannot apply Cordis patch')
    unlinkSync(patch)
    const outside = join(home, 'external-model')
    renameSync(model, outside)
    symlinkSync(outside, model, 'junction')
    await refusal('invalid package desktop-fixture-model')
    unlinkSync(model)
    renameSync(outside, model)
    diagnostics.length = 0
    backend = new DesktopBackendController(onFailure => { manager.assertProfileRuntime(project); return start(onFailure) }, () => {})
    await backend.start(async () => { expect(await manager.applyRelease()).toBe(true) })
    host = backend.host
    if (host === undefined) throw new Error('Desktop backend omitted its ready Host')
    const page = await host.fetch(new Request('dsh-app://app/'))
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('__RSH_NATIVE_CLIENT_BOOT__')
    expect(html).toContain('ownsHost:true')
    const bundle = /"bundle":"([^"]+)"/u.exec(html)?.[1]
    if (bundle === undefined) throw new Error('Desktop omitted native Client bundle')
    const bundleResponse = await host.fetch(new Request(`dsh-app://app${bundle}`))
    expect(bundleResponse.status).toBe(200)
    expect((await bundleResponse.arrayBuffer()).byteLength).toBeGreaterThan(0)
    expect((await host.fetch(new Request('http://127.0.0.1/api/session/list'))).status).toBe(403)
    const rpc = async (endpoint: string, payload: object) => {
      if (host === undefined) throw new Error('missing Desktop Host')
      const response = await host.fetch(new Request('dsh-app://app/api/' + endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'desktop-session', method: endpoint, payload }),
      }))
      return response.json()
    }
    const admitted = await rpc('session/start', { sessionId, text: inputs[0], resume: false, follow: true, lastSeq: -1 })
    expect(admitted).toMatchObject({ result: { ok: true, value: { admissionId: expect.any(String) } } })
    const admission = { sessionId, admissionId: admitted.result.value.admissionId }
    const response = await host.fetch(new Request('dsh-app://app/api/native-session/follow', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(30_000), body: JSON.stringify(admission),
    }))
    expect(response.ok).toBe(true)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    try {
      let received = ''
      let prompt: Extract<NativeSessionFollowFrame, { type: 'human' }>['prompt'] | undefined
      while (prompt === undefined) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error('Desktop ended without presenting the exact owner approval')
        received += chunk.value
        let end: number
        while ((end = received.indexOf('\n')) !== -1) {
          const line = received.slice(0, end)
          received = received.slice(end + 1)
          if (!line.startsWith('data:')) continue
          const frame = JSON.parse(line.slice(5)) as NativeSessionFollowFrame
          if (frame.type === 'human') prompt = frame.prompt
        }
      }
      expect(prompt).toMatchObject({ kind: 'approval', toolName: 'computer_use_discover',
        reason: 'List visible desktop windows in "Calculator".', detail: '{"app":"Calculator"}' })
      expect(prompt).not.toHaveProperty('canAllowSession')
      expect(await rpc('session/answer-human', { ...admission, id: prompt.id, answer: { kind: 'approval', outcome: 'rejected' } }))
        .toMatchObject({ result: { ok: true, value: { answered: true } } })
      expect(await rpc('session/await', admission))
        .toMatchObject({ result: { ok: true, value: { exitCode: 0, answer: 'Native desktop answer.' } } })
    } finally { await reader.cancel() }
    expect(existsSync(join(home, 'generic-approver.txt'))).toBe(false)
    await backend.stop()
    await backend.start(async () => { expect(await manager.applyRelease()).toBe(false) })
    host = backend.host
    if (host === undefined) throw new Error('Desktop backend omitted its resumed Host')
    expect(await rpc('session/prompt', { sessionId, text: inputs[1], resume: true }))
      .toMatchObject({ result: { ok: true, value: { exitCode: 0, answer: 'Native desktop answer.' } } })
    expect(readFileSync(join(home, 'model-request.json'), 'utf8')).toContain(inputs[0]!)
    await backend.stop()
    const name = sessionFixtureName(0, SESSION_FORMAT_VERSION)
    const stored = readdirSync(storage, { recursive: true }).find(path => typeof path === 'string' && path.endsWith(name))
    if (typeof stored !== 'string') throw new Error('Desktop omitted durable Session')
    const raw = readFileSync(join(storage, stored), 'utf8')
    const context = { sessionIds: [sessionId], cwd: workspace }
    const normalized = normalizeSessionSnapshot(redactSessionSnapshotIds([raw])[0] ?? raw, { ...context, sessionIds: [] }, { identityMode: 'preserve' })
    if (normalized === undefined) throw new Error('missing normalized Desktop Session')
    const prompts = normalizedSystemPrompts(raw, context), schemas = normalizedToolSchemas(raw, context)
    const prompt = formatSystemPromptSnapshot(prompts[0]!, prompts.slice(1))
    const tools = formatToolSchemasSnapshot(schemas[0]!, schemas.slice(1))
    const expected = [[name, normalized], ['system-prompt.expected.md', prompt], ['tool-schemas.expected.json', tools]] as const
    for (const [file, contents] of expected) {
      if (process.env.RSH_SNAPSHOT === 'refresh') writeFileSync(join(scenario, file), contents)
      else expect(contents).toBe(readFileSync(join(scenario, file), 'utf8'))
    }
  } catch (error) {
    if (diagnostics.length === 0) throw error
    throw new Error(diagnostics.join('\n'), { cause: error })
  } finally {
    await backend?.close()
    await host?.stop()
    rmSync(home, { recursive: true, force: true })
  }
}, 240000)
