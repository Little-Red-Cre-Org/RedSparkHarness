import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['lib/types/index.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false,
  deps: { neverBundle: ['#cua-linux-x64', '#cua-linux-arm64'] },
  outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
