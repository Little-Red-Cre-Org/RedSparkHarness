/** Install the first-party Context Insights surfaces in the Native Web and Desktop Client. */
import { createSnapshotStore } from '@redspark/rsh-client-store'
import { IconContextInjectionOutline16, Modal } from '@redspark/rsh-client-ui-primitives'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { SessionId } from '@redspark/rsh-session/types'
import type { MainPanelId } from '@redspark/rsh-client-ui-layout/native'
import type {
  InjectFace, PropsLocale, PropsRuntime,
} from '@redspark/rsh-client-ui-slots'
import type { NativeConversationService, NativeSessionPresentation } from '@redspark/rsh-client-ui-session/native'
import type {} from '@redspark/rsh-client-locale/native'
import type {} from '@redspark/rsh-client-native-application/native'
import type { NativeSubagentContextAddress } from '@redspark/rsh-client-native-session/native'
import type {} from '@redspark/rsh-client-ui-commands/native'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import type {} from '@redspark/rsh-client-ui-sidebar/native'
import type {} from '@redspark/rsh-client-ui-sidebar-right/native'
import { en, zh, type ContextKey } from './locales.ts'
import { readPreferences, writePreferences, type ContextPreferences } from './preferences.ts'
import { FleetSettingsForm, type FleetSettingsApi } from './fleet-settings.tsx'
import { ContextSettings, Fleet, Insights, SessionContext, type ContextReads } from './views.tsx'
import css from './views.module.css'

declare module '@redspark/rsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Context HUD, analysis and preferences. */
    nativeContextInsight: ContextKey
  }
}

type SharedInjection = {
  hooks: {
    conversation: NativeConversationService
    preferences: ReturnType<typeof createSnapshotStore<ContextPreferences>>
    pricingRevision: ReturnType<typeof createSnapshotStore<number>>
  }
  reads: ContextReads
  fleetSettings: FleetSettingsApi
  displayTitle: NativeSessionPresentation['displayTitle']
  openSession: (sessionId: SessionId) => void
}
type ViewProps<K extends 'native.conversation.tab' | 'native.rightbar.section' | 'main'> =
  PropsRuntime<K> & PropsLocale<'nativeContextInsight'> & InjectFace<SharedInjection>

function ContextTab({ sessionId, reads, useConversation, usePreferences, usePricingRevision, t }: ViewProps<'native.conversation.tab'>) {
  const revision = useConversation(value => value.events?.at(-1)?.seq ?? 0)
  const preferences = usePreferences(value => value)
  const pricingRevision = usePricingRevision(value => value)
  return <SessionContext key={sessionId} sessionId={sessionId} reads={reads} revision={revision}
    pricingRevision={pricingRevision} preferences={preferences} t={t} />
}

function FleetTab({
  sessionId, reads, fleetSettings, useConversation, usePricingRevision, displayTitle, openSession, t,
}: ViewProps<'native.conversation.tab' | 'native.rightbar.section'>) {
  const sessions = useConversation(value => value.sessions)
  const pricingRevision = usePricingRevision(value => value)
  return <Fleet key={sessionId} sessionId={sessionId} sessions={sessions}
    title={displayTitle} reads={reads} fleetSettings={fleetSettings} pricingRevision={pricingRevision}
    openSession={openSession} t={t} />
}

function ContextRightbar({ sessionId, reads, useConversation, usePreferences, usePricingRevision, t }: ViewProps<'native.rightbar.section'>) {
  const revision = useConversation(value => value.events?.at(-1)?.seq ?? 0)
  const preferences = usePreferences(value => value)
  const pricingRevision = usePricingRevision(value => value)
  return <SessionContext key={sessionId} sessionId={sessionId} reads={reads}
    revision={revision} pricingRevision={pricingRevision} preferences={preferences} compact t={t} />
}


const overviewPanel = 'context-insights' as MainPanelId
const namespace = 'nativeContextInsight'

/** Official Native Client installations for Context, Fleet, Insights, and /context. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-client-ui-context-insight',
  targets: ['client'],
  requires: ['clientSlots', 'clientLocale', 'clientNativeLayout', 'clientNativeSession',
    'clientNativeSessionPresentation', 'clientNativeConversation', 'clientNativeCommands'],
  optional: ['clientNativeWorkspaceFiles'],
  provides: [],
  resolve: () => (context) => {
    const slots = context.require('clientSlots')
    const client = context.require('clientNativeSession')
    const files = context.optional('clientNativeWorkspaceFiles')
    const conversation = context.require('clientNativeConversation')
    const layout = context.require('clientNativeLayout')
    const locale = context.require('clientLocale')
    const commands = context.require('clientNativeCommands')
    const presentation = context.require('clientNativeSessionPresentation')
    const displayTitle: NativeSessionPresentation['displayTitle'] = row => presentation.displayTitle(row)
    const preferences = createSnapshotStore(readPreferences())
    const pricingRevision = createSnapshotStore(0)
    const refreshPricing = (async () => {
      try {
        for await (const event of client.settingsEvents(context.signal)) {
          if (event.type === 'llm/adapters-updated') pricingRevision.set(pricingRevision.getSnapshot() + 1)
        }
      } catch (error: unknown) {
        if (!context.signal.aborted) console.error('context insights: price refresh unavailable', error)
      }
    })()
    context.own(async () => { await refreshPricing })
    const dialog = createSnapshotStore<SessionId | undefined>(undefined)
    const changePreferences = (value: ContextPreferences): void => {
      writePreferences(value)
      preferences.set(value)
    }
    const close = (): void => { layout.selectPanel(null) }
    let openingSession = false
    const openSession = (sessionId: SessionId, fromRightbar = false): void => {
      if (openingSession) return
      const openingChild = subagentAddress(sessionId) !== undefined
      const navigation = layout.beginNavigation()
      openingSession = true
      void conversation.open(sessionId).then((opened) => {
        if (!opened || navigation.aborted || context.signal.aborted) return
        if (layout.panelInfo.getSnapshot().activePanelId !== null) close()
        if (fromRightbar && !openingChild) layout.closeRightbar()
      }, (error: unknown) => {
        if (!navigation.aborted && !context.signal.aborted) console.error('context insights: Session navigation failed', error)
      }).finally(() => { openingSession = false })
    }
    const subagentAddress = (sessionId: SessionId): NativeSubagentContextAddress | undefined => {
      const source = conversation.getSnapshot()
      const header = source.sessions.find(row => row.header.id === sessionId)?.header
        ?? (source.header?.id === sessionId ? source.header : undefined)
      if (header?.origin !== 'subagent') return undefined
      if (header.parentSession === undefined) throw new Error('Context Insights child has no parent Session')
      return { parentSessionId: header.parentSession, childSessionId: sessionId }
    }
    const reads: ContextReads = {
      contextInsights: async (sessionId, signal, page) => {
        const address = subagentAddress(sessionId)
        return address === undefined ? client.contextInsights(sessionId, signal, page) : client.subagentContext(address, signal, page)
      },
      contextDetail: async (sessionId, request, signal) => {
        const address = subagentAddress(sessionId)
        return address === undefined ? client.contextDetail(sessionId, request, signal)
          : client.subagentContextDetail(address, request, signal)
      },
      contextOverview: client.contextOverview.bind(client),
      ...(files === undefined ? {} : { fileText: (id, path, signal) => files.read(id, path, { limit: 200 }, signal) }),
      balance: async (source, signal) => {
        const balance = source === 'account' ? await client.accountsBalance('deepseek-account/default', signal)
          : await client.deepseekApiBalance(signal)
        return balance.status === 'ready' ? balance.wallets : []
      },
    }
    const fleetSettings: FleetSettingsApi = {
      read: (sessionId, signal) => client.fleetSettings(sessionId, signal),
      update: (sessionId, settings, signal) => client.fleetSettingsUpdate(sessionId, settings, signal),
    }
    const inject = (): SharedInjection => ({
      hooks: { conversation, preferences, pricingRevision }, reads, fleetSettings, displayTitle, openSession,
    })

    context.own(locale.register(namespace, { en, zh }))
    const t = locale.bind(namespace)
    const bindMain = () => slots.inject('main', () => slots.register({
      name: 'main', key: overviewPanel, locale: namespace, inject,
    }, ({
      useConversation, usePreferences, usePricingRevision, displayTitle: title, openSession: navigate, reads: read, t: translate,
    }: ViewProps<'main'>) => {
      const sessions = useConversation(value => value.sessions)
      const current = usePreferences(value => value)
      const priceRevision = usePricingRevision(value => value)
      return <Insights sessions={sessions} title={title} openSession={navigate} close={close}
        preferences={current} read={read.contextOverview} balance={read.balance} pricingRevision={priceRevision}
        setRangeDefault={(range) => { changePreferences({ ...current, range }) }} t={translate} />
    }))
    const bindShortcut = () => slots.inject('sidebar.panellist', () => slots.register({
      name: 'sidebar.panellist', id: overviewPanel, order: 20, label: () => t('insights'),
    }, ({ size }) => <IconContextInjectionOutline16 size={size} />))
    const bindContext = () => slots.inject('native.conversation.tab', () => slots.register({
      name: 'native.conversation.tab', key: 'context', label: () => t('context'), locale: namespace, inject,
    }, ContextTab))
    const bindFleet = () => slots.inject('native.conversation.tab', () => slots.register({
      name: 'native.conversation.tab', key: 'fleet', label: () => t('fleet'), locale: namespace, inject,
    }, FleetTab))
    const bindRight = () => slots.inject('native.rightbar.section', () => slots.register({
      name: 'native.rightbar.section', key: 'context', label: () => t('context'), locale: namespace, inject,
    }, ContextRightbar))
    const bindFleetRight = () => slots.inject('native.rightbar.section', () => slots.register({
      name: 'native.rightbar.section', key: 'fleet', label: () => t('fleet'), locale: namespace,
      inject: () => ({ ...inject(), openSession: (id: SessionId) => { openSession(id, true) } }),
    }, FleetTab))
    const active = new Map<() => () => void, () => void>()
    const setVisible = (bind: () => () => void, visible: boolean): void => {
      const unbind = active.get(bind)
      if (visible) {
        if (unbind === undefined) active.set(bind, bind())
      } else if (unbind !== undefined) {
        active.delete(bind)
        unbind()
      }
    }
    const syncVisibility = (): void => {
      const value = preferences.getSnapshot()
      setVisible(bindMain, value.overview)
      setVisible(bindShortcut, value.overview)
      setVisible(bindContext, value.placement === 'tabOnly' || value.placement === 'both')
      setVisible(bindFleet, value.fleet)
      const rightbar = value.placement === 'rightbarOnly' || value.placement === 'both'
      setVisible(bindRight, rightbar)
      setVisible(bindFleetRight, rightbar)
    }
    context.own(preferences.subscribe(syncVisibility))
    context.own(() => { for (const unbind of active.values()) unbind() })
    syncVisibility()
    context.effect(slots.inject('settings.section', () => slots.register({
      name: 'settings.section', id: 'context-insight', order: 85, label: () => t('settings'), locale: namespace,
      inject: () => ({ hooks: { preferences }, change: changePreferences }),
    }, ({ usePreferences, change, t: translate }) =>
      <ContextSettings value={usePreferences(value => value)} change={change} t={translate} />)))
    context.effect(slots.inject('settings.section', () => slots.register({
      name: 'settings.section', id: 'agent-fleet', order: 31, label: () => t('fleetSettings'), locale: namespace,
      inject: () => ({ fleetSettings }),
    }, ({ fleetSettings: limits, t: translate }) =>
      <section className={css.card} aria-labelledby="agent-fleet-settings">
        <h3 id="agent-fleet-settings">{translate('fleetSettings')}</h3>
        <FleetSettingsForm scope="global" settings={limits} t={translate} />
      </section>)))
    context.own(commands.decorate({ name: 'context', available: () => true,
      ui: { kind: 'action', run: (sessionId) => { dialog.set(sessionId) } } }))
    context.effect(slots.inject('shell.overlay', () => slots.register({
      name: 'shell.overlay', id: 'context-command', locale: namespace,
      inject: () => ({ hooks: { dialog, conversation, preferences, pricingRevision }, reads,
        close: () => { dialog.set(undefined) },
      }),
    }, ({ useDialog, useConversation, usePreferences, usePricingRevision, close: dismiss, reads: read, t: translate }) => {
      const sessionId = useDialog(value => value)
      const revision = useConversation(value => value.sessions.find(row => row.header.id === sessionId)?.updatedAt ?? 0)
      const current = usePreferences(value => value)
      const priceRevision = usePricingRevision(value => value)
      return <Modal open={sessionId !== undefined} onClose={dismiss} title={translate('context')} closeLabel={translate('close')}>
        {sessionId === undefined ? null : <div className={css.dialog}>
          <SessionContext key={sessionId} sessionId={sessionId} reads={read}
            revision={revision} pricingRevision={priceRevision} preferences={current} compact t={translate} />
        </div>}
      </Modal>
    })))
  },
}
