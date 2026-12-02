import { defineConfig } from 'tsdown'

export default defineConfig([{
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'neutral',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
}, {
  // Page half: an ordinary browser ES module the deployment's page imports. It
  // is not a `dsh.client` graph row — it installs the module loader the graph is
  // loaded through, so it cannot be loaded by it. Workspace peers stay external
  // so the page keeps one instance of each.
  entry: ['src/client/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'browser',
  target: 'es2022',
  fixedExtension: false,
  dts: false,
  clean: false,
  outputOptions: { entryFileNames: 'client.js' },
}])
