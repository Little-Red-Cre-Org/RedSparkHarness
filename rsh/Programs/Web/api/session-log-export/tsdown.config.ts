import { clientHostLibrary } from '../../client/tsdown.client.ts'

export default clientHostLibrary(
  '@redspark/rsh-session-log-export',
  ['lib/types/{index,native}.js'],
  { outputOptions: { chunkFileNames: 'shared-[hash].js' } },
)
