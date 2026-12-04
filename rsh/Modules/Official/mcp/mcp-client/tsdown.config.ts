import { defineConfig } from 'tsdown'

/** Bundle the Native installer, configuration and protocol bridge. */
export default defineConfig({
  entry: ['lib/types/{index,native,types,acp-config}.js'], outDir: 'lib',
  format: ['esm'], platform: 'node', target: 'es2024', fixedExtension: false,
  dts: false, clean: false, outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
