import { defineConfig } from 'tsdown'

/** Publish Native rule execution and provider-neutral definitions. */
export default defineConfig({
  entry: {
    index: 'lib/types/index.js',
    definition: 'lib/types/definition.js',
    native: 'lib/types/native.js',
  },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
  clean: false,
})
