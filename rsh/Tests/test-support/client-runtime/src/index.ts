/** Shared browser test helpers for renderer subscriptions, locale, and DOM snapshots. */
export { bindSnapshotSelector } from '@redspark/rsh-client-ui-renderer/src/client/bind.ts'
export { createSlotRenderer } from '@redspark/rsh-client-ui-renderer/src/client/scoped-slots.tsx'
export { domSnapshotSerializer, registerDomSnapshotSerializer } from './snapshot.ts'
export { makeTranslate } from './translate.ts'
export { usePinnedBrowserLanguages } from './locale-env.ts'
