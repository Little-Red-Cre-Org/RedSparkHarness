import { staticLinked } from '../tsdown.client.ts'

export default staticLinked(
  '@redspark/rsh-client-ui-tool',
  ['lib/types/native.js', 'lib/types/tool-renderer.js'],
)
