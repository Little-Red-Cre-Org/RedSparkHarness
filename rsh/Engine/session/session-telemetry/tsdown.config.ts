import { defineConfig } from 'tsdown'

/** Bundle the Native telemetry Definition and record projection. */
export default defineConfig({
  entry: ['lib/types/{index,records}.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'],
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
