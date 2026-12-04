import { defineConfig } from 'tsdown'

/** Settings definitions and the Native entry. */
export default defineConfig({
  entry: ['lib/types/{index,native,types}.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false,
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
