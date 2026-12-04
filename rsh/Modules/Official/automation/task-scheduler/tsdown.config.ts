import { clientHostLibrary } from '../../../../Programs/Web/client/tsdown.client.ts'

export default clientHostLibrary(
  '@redspark/rsh-task-scheduler',
  ['lib/types/index.js', 'lib/types/native.js'],
  { outputOptions: { chunkFileNames: 'shared-[hash].js' } },
)
