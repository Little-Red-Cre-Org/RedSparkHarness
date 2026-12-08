/** Resolve the exact-window Linux SDK packaged with this module. */
import { ComputerUseUnavailable } from './errors.ts'

/** @returns the package-owned native SDK loaded on the first approved call. */
export async function loadLinuxCuaSdk(): Promise<typeof import('@trycua/cua-driver')> {
  const arch = process.arch
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new ComputerUseUnavailable('Linux Computer Use requires a supported x64 or arm64 runtime.')
  }
  try { return arch === 'x64' ? await import('#cua-linux-x64') : await import('#cua-linux-arm64') }
  catch { throw new ComputerUseUnavailable('The built-in Linux Computer Use SDK could not be loaded.') }
}
