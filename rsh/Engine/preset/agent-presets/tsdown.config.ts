import { defineConfig } from 'tsdown'

/** Publish the Native preset registry and portable selection facts. */
export default defineConfig({
  tsconfig: false, entry: ["lib/types/index.js", "lib/types/native.js", "lib/types/selection.js"],
  deps: { neverBundle: ['@redspark/rsh-agent-presets'] },
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false, outputOptions: { chunkFileNames: 'shared-[hash].js' },
})
