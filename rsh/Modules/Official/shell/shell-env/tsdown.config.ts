import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['lib/types/{index,native,definition}.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'],
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
