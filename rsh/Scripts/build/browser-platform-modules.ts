/** External module identities for historical client publication diagnostics. */

/** Exact external module specifiers accepted by the compatibility bundle build. */
export const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@redspark/rsh-client-store',
  '@redspark/rsh-client-ui-slots',
  '@redspark/rsh-client-ui-primitives',
  '@redspark/rsh-client-ui-dockkit',
] as const

/** Client-bundle specifiers whose factories the parser preloads before the shell starts. */
export const PRELOADED_CLIENT_EXTERNALS = [
] as const
