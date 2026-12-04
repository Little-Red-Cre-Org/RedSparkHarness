import { defineConfig } from 'tsdown'

/** Publish Native Host and Client entries with shared todo normalization. */
export default defineConfig({
  entry: ['lib/types/{index,invariant,native,client-native}.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'],
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
