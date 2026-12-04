/** Framework-neutral Settings contracts shared by Host providers and consumers. */
export type {
  SettingsDescribeValue,
  SettingsNamespace,
  SettingsNamespaceInput,
  SettingsNamespaceView,
  SettingsPathOpView,
  SettingsSecretView,
} from './types.ts'

/** When a namespace's changes take effect for its owner. */
export type SettingsApplies = 'live' | 'restart'
