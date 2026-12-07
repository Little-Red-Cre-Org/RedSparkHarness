import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { TsdownBundle } from 'tsdown'
import { writeClientBuildRecord } from './build/client-build-environment.ts'
import {
  devWebBuildEnvironment,
  discoverLibraryDirs,
  discoverNativeProfileDirs,
  discoverPluginDirs,
  watchClientPlugins,
} from './dev-web.ts'

it('samples one local environment at startup without validating watcher outputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dev-web-environment-'))
  try {
    await mkdir(join(root, 'rsh/Programs/Web/application/dist'), { recursive: true })
    await mkdir(join(root, 'rsh/Programs/Web/client/example/lib'), { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }))
    await writeFile(join(root, 'rsh/Programs/Web/application/dist/index.html'), '<main></main>')
    await writeFile(join(root, 'rsh/Programs/Web/client/example/lib/client.js'), 'module.exports = {}\n')
    writeClientBuildRecord(root, {
      RSH_CLIENT_BUILD_PROFILE: 'official',
      RSH_CLIENT_COMMIT_HASH: 'fffffff',
      RSH_CLIENT_TITLE: 'RedSpark Harness',
      RSH_CLIENT_VERSION: '1.2.2',
    })
    await writeFile(join(root, 'rsh/Programs/Web/client/example/lib/client.js'), 'module.exports = { changed: true }\n')

    expect(devWebBuildEnvironment(root, {
      PATH: '/bin',
      RSH_BUILD_CLIENT_PROFILE: 'official',
      RSH_CLIENT_COMMIT_HASH: 'abc1234',
      RSH_CLIENT_EXTRA: 'launch-value',
    })).toEqual({
      PATH: '/bin',
      RSH_CLIENT_COMMIT_HASH: 'abc1234',
      RSH_CLIENT_EXTRA: 'launch-value',
      RSH_CLIENT_VERSION: '1.2.3',
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('discovers dsh.client packages with sibling roles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dev-web-discovery-'))
  try {
    const current = join(root, 'rsh', 'Programs', 'Web', 'client', 'current')
    await mkdir(current, { recursive: true })
    await writeFile(join(current, 'package.json'), JSON.stringify({
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        client: { platform: 'web' },
        profile: { bundles: [] },
      },
    }))

    expect(discoverPluginDirs(root)).toEqual(['rsh/Programs/Web/client/current'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('discovers client-preset packages the shell links, excluding loader-delivered and test infrastructure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dev-web-library-'))
  try {
    const write = async (dir: string, manifest: unknown, config: string): Promise<void> => {
      await mkdir(join(root, dir), { recursive: true })
      await writeFile(join(root, dir, 'package.json'), JSON.stringify(manifest))
      await writeFile(join(root, dir, 'tsdown.config.ts'), config)
    }
    const clientPreset = "import { clientLibrary } from '../tsdown.client.ts'\nexport default clientLibrary('x', [])\n"

    // Linked by the compile shell: client preset, no loader-delivered half.
    await write('rsh/Programs/Web/client/linked', {}, clientPreset)
    // Loader-delivered: discoverPluginDirs owns it, so it must not appear twice.
    await write('rsh/Programs/Web/client/delivered', { dsh: { client: { platform: 'web' } } }, clientPreset)
    // Test infrastructure builds through the preset but never enters the shell graph.
    await write('rsh/Tests/test-support/harness', {}, clientPreset)
    // Host package with its own config: not a client-face build at all.
    await write('rsh/Programs/Web/host/server', {}, "import { defineConfig } from 'tsdown'\nexport default defineConfig({})\n")

    expect(discoverLibraryDirs(root)).toEqual(['rsh/Programs/Web/client/linked'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps native-profile builds out of the legacy module table and static shell library roster', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dev-web-native-profile-'))
  try {
    const directory = 'rsh/Programs/Web/client/native-application'
    const packageDirectory = join(root, ...directory.split('/'))
    const staticDirectory = join(root, 'rsh/Programs/Web/client/static')
    const clientOnlyConfig = `import { clientOnly } from '../tsdown.client.ts'
export default clientOnly({ entry: ['native.ts'] })
`
    await mkdir(packageDirectory, { recursive: true })
    await mkdir(staticDirectory, { recursive: true })
    await writeFile(join(packageDirectory, 'package.json'), JSON.stringify({
      dsh: { native: { targets: ['client'] } },
    }))
    await writeFile(join(packageDirectory, 'tsdown.config.ts'), clientOnlyConfig)
    await writeFile(join(staticDirectory, 'package.json'), JSON.stringify({}))
    await writeFile(join(staticDirectory, 'tsdown.config.ts'), clientOnlyConfig)

    expect(discoverPluginDirs(root)).toEqual([])
    expect(discoverLibraryDirs(root)).toEqual(['rsh/Programs/Web/client/static'])
    expect(discoverNativeProfileDirs(root)).toEqual([directory])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rebuilds a client-plugin bundle after its source changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dev-web-watch-'))
  let bundles: TsdownBundle[] = []
  try {
    await symlink(join(import.meta.dirname, '..', '..', 'node_modules'), join(root, 'node_modules'), 'dir')
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@dsh-test/dev-web-watch', private: true, type: 'module' }))
    await writeFile(join(root, 'tsdown.config.ts'), `
import { defineConfig } from 'tsdown'
export default defineConfig({
  entry: { client: 'src.ts' }, outDir: 'lib', format: 'cjs', platform: 'browser', dts: false, clean: false,
  outputOptions: { entryFileNames: 'client.js' },
})
`)
    const sourcePath = join(root, 'src.ts')
    const bundlePath = join(root, 'lib/client.js')
    await writeFile(sourcePath, 'export const version = "watch-v1"\n')
    bundles = await watchClientPlugins(root, ['.'], 50)
    expect(await readFile(bundlePath, 'utf8')).toContain('watch-v1')

    await new Promise(resolve => setTimeout(resolve, 1_000))
    await writeFile(sourcePath, `export const version = "watch-v2-${'x'.repeat(100)}"\n`)
    await expect.poll(async () => (await readFile(bundlePath, 'utf8')).includes('watch-v2-'), {
      timeout: 10_000,
    }).toBe(true)
  } finally {
    for (const bundle of bundles) await bundle[Symbol.asyncDispose]()
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)
