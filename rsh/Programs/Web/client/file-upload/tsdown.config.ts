import { defineConfig } from 'tsdown'
import { clientOnly } from '../tsdown.client.ts'

export default clientOnly([defineConfig({
  name: '@redspark/rsh-client-file-upload',
  entry: ['lib/types/native.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'browser',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  sourcemap: true,
})])
