import { describe, expect, it } from 'vitest'
import { SessionId } from '@redspark/rsh-session/types'
import type { NativeConversationController } from '../src/controller.ts'
import { createSideChatModelActions } from '../src/side-chat.tsx'

describe('side chat model actions', () => {
  it('ignores picker callbacks after the active side Session changes', async () => {
    let selected = SessionId('side-one')
    const selections: Parameters<NativeConversationController['selectModel']>[0][] = []
    let refreshes = 0
    const controller = {
      getSnapshot: () => ({ sessions: [], events: [], state: 'ready' as const, selected }),
      selectModel: async (selection: Parameters<NativeConversationController['selectModel']>[0]) => { selections.push(selection) },
      refreshModelControls: async () => { refreshes += 1 },
    } satisfies Pick<NativeConversationController, 'getSnapshot' | 'selectModel' | 'refreshModelControls'>
    const actions = createSideChatModelActions(controller)
    const selection = { provider: 'fixture', model: 'side-model' }

    await actions.selectModel(selected, selection)
    await actions.refreshModelControls(selected)
    selected = SessionId('side-two')
    await actions.selectModel(SessionId('side-one'), selection)
    await actions.refreshModelControls(SessionId('side-one'))

    expect(selections).toEqual([selection])
    expect(refreshes).toBe(1)
  })
})
