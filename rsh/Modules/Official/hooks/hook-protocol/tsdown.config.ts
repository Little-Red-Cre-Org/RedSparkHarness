import { defineConfig } from 'tsdown'

/** Publish shared hook helpers, the Native invariant installer, and its validation entry. */
export default defineConfig({
  entry: ['lib/types/{index,invariant,native}.js'], outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'], outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
