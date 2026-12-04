import { defineConfig } from 'tsdown'

/** Build the shared Native model contracts and root entry. */
export default defineConfig({
  entry: ['lib/types/index.js', 'lib/types/native.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false,
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
