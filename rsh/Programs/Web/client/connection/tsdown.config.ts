import { clientLibrary } from '../tsdown.client.ts'

export default clientLibrary('@redspark/rsh-client-connection', [
  'lib/types/native.js', 'lib/types/native-host.js', 'lib/types/native-http-bridge.js',
], { outputOptions: { chunkFileNames: 'shared-[hash].js' } })
