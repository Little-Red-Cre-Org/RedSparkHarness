import { defineConfig } from 'tsdown'

/** Publish the configuration type and the Native hook bridge. */
export default defineConfig({
  entry: ['lib/types/{index,native}.js'], outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: ['lib/*.js'],
})
