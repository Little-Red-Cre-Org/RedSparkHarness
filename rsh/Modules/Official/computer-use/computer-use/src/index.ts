/** Built-in Host installation of RSH's window tools. */
import type {} from '@redspark/rsh-approval-definition'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { computerUseInstallation } from './installation.ts'
import { openCuaDriver } from './cua-driver.ts'
import { ComputerUseTools } from './tools.ts'

/** Host-owned Native installation. The application supplies this contribution through its effective Host composition. */
export const plugin: NativePlugin = {
  ...computerUseInstallation,
  resolve(input) {
    if (input !== undefined) throw new Error('Computer Use takes no profile configuration')
    return (context) => {
      const tools = context.optional('tools')
      const active = context.optional('activeSessions')
      if (tools === undefined || active === undefined || context.optional('approval') === undefined) return
      const computerUse = new ComputerUseTools(active, context.optional('attachments'), context.optional('model'), openCuaDriver)
      context.own(() => computerUse.close())
      context.effect(active.onDetached(owner => computerUse.release(owner)))
      for (const tool of computerUse.contributions()) context.effect(tools.registerValueTool(tool, context.scope))
    }
  },
}

export { computerUseInstallation } from './installation.ts'
