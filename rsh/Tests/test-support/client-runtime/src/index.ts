/** Shared browser test helpers for renderer subscriptions, locale, and DOM snapshots. */
export { bindSnapshotSelector, createSlotRenderer } from '@redspark/rsh-client-ui-renderer/native'
export { domSnapshotSerializer, registerDomSnapshotSerializer } from './snapshot.ts'
export { makeTranslate } from './translate.ts'
export { usePinnedBrowserLanguages } from './locale-env.ts'
