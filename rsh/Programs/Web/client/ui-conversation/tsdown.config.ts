import { staticLinked } from '../tsdown.client.ts'

export default staticLinked(
  '@redspark/rsh-client-ui-conversation',
  ['lib/types/tool-records.js', 'lib/types/conversation-copy.js'],
)
