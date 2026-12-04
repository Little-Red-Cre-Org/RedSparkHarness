import { defineConfig } from 'tsdown'

/** Build the Native exports over shared file-tool validation and text. */
export default defineConfig({
  entry: ['lib/types/{index,native,read-image-core}.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false,
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
