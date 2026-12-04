import { defineConfig } from 'tsdown'

/** Build the Native repeat-tool-reminder entry and public re-export. */
export default defineConfig({
  entry: ['lib/types/{index,native}.js'], outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'], outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
