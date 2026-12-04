import { defineConfig } from 'tsdown'

/** Build the Native present entry and its public exports. */
export default defineConfig({
  entry: ['lib/types/{index,native}.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'], outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
