/** Client-safe command facts and submitted attachments. */
export type * from './facts.ts'

import type { EncodedImageAttachment } from '@redspark/rsh-attachment/types'

/** One browser-submitted command attachment: encoded image input or a staged file receipt. */
export type CommandSubmitAttachment =
  | ({ readonly type: 'image' } & EncodedImageAttachment)
  | { readonly type: 'file'; readonly receiptId: string }
