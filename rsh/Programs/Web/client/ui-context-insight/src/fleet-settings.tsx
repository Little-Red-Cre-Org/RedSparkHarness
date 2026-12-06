/** Global and root-Session Fleet limit controls. */
import { useEffect, useRef, useState } from 'react'
import { NativeSessionRpcError, type NativeFleetSettings, type NativeFleetSettingsState } from '@redspark/rsh-client-native-session/native'
import type { SessionId } from '@redspark/rsh-session/types'
import { Button, Switch } from '@redspark/rsh-client-ui-primitives'
import type { TranslateContext } from './views.tsx'
import css from './views.module.css'

/** Client operations for `fleet/settings` and `fleet/settings-update`. */
export interface FleetSettingsApi {
  read(sessionId: SessionId | undefined, signal?: AbortSignal): Promise<NativeFleetSettingsState>
  update(
    sessionId: SessionId | undefined, settings: NativeFleetSettings | null, signal?: AbortSignal,
  ): Promise<NativeFleetSettingsState>
}

const stockDefaults: NativeFleetSettings = { maxLayers: 4, maxAgents: 4, allowManagement: true }

function effectiveOf(state: NativeFleetSettingsState | undefined): NativeFleetSettings {
  return state?.override ?? state?.defaults ?? stockDefaults
}

function messageOf(error: unknown, t: TranslateContext): string {
  return error instanceof NativeSessionRpcError || error instanceof Error ? error.message : t('fleetSettingsError')
}

/**
 * Edit deployment defaults or one root Session override.
 * @param props - scope, transport and labels.
 * @returns the settings form.
 */
export function FleetSettingsForm({ scope, sessionId, settings, observed, onState, t }: {
  scope: 'global' | 'session'
  sessionId?: SessionId
  settings: FleetSettingsApi
  observed?: NativeFleetSettingsState | undefined
  onState?: (state: NativeFleetSettingsState) => void
  t: TranslateContext
}) {
  const [state, setState] = useState<NativeFleetSettingsState | undefined>(observed)
  const [layers, setLayers] = useState(() => String(effectiveOf(observed).maxLayers))
  const [agents, setAgents] = useState(() => String(effectiveOf(observed).maxAgents))
  const [allowManagement, setAllowManagement] = useState(() => effectiveOf(observed).allowManagement)
  const [notice, setNotice] = useState<{ readonly kind: 'saved' | 'error'; readonly text: string } | undefined>()
  const [busy, setBusy] = useState(false)
  const write = useRef<AbortController>()
  useEffect(() => () => { write.current?.abort() }, [settings, sessionId])
  useEffect(() => {
    if (scope === 'session') return undefined
    const controller = new AbortController()
    const load = async (): Promise<void> => {
      try {
        const next = await settings.read(sessionId, controller.signal)
        if (controller.signal.aborted) return
        setState(next)
        const effective = effectiveOf(next)
        setLayers(String(effective.maxLayers))
        setAgents(String(effective.maxAgents))
        setAllowManagement(effective.allowManagement)
      } catch (error: unknown) {
        if (!controller.signal.aborted) setNotice({ kind: 'error', text: messageOf(error, t) })
      }
    }
    void load()
    return () => { controller.abort() }
  }, [settings, sessionId, scope])
  const currentState = observed ?? state
  const effective = effectiveOf(currentState)
  const unavailable = currentState === undefined
  const apply = (next: NativeFleetSettingsState, text: string): void => {
    const current = effectiveOf(next)
    setState(next)
    onState?.(next)
    setLayers(String(current.maxLayers))
    setAgents(String(current.maxAgents))
    setAllowManagement(current.allowManagement)
    setNotice({ kind: 'saved', text })
  }
  const update = (value: NativeFleetSettings | null): void => {
    if (write.current !== undefined) return
    const controller = new AbortController()
    write.current = controller
    setBusy(true)
    setNotice(undefined)
    void settings.update(sessionId, value, controller.signal).then((next) => {
      if (!controller.signal.aborted) apply(next, t('fleetSaved'))
    }, (error: unknown) => {
      if (!controller.signal.aborted) setNotice({ kind: 'error', text: messageOf(error, t) })
    }).finally(() => {
      if (write.current !== controller) return
      write.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    })
  }
  const save = (): void => {
    const maxLayers = Number(layers)
    const maxAgents = Number(agents)
    if (unavailable || !Number.isSafeInteger(maxLayers) || maxLayers < 1 || maxLayers > 4
      || agents.trim() === '' || !Number.isSafeInteger(maxAgents) || maxAgents < 0) {
      setNotice({ kind: 'error', text: t('fleetInvalid') })
      return
    }
    update({ maxLayers, maxAgents, allowManagement })
  }
  return <form className={css.fleetSettings} data-fleet-settings={scope} onSubmit={(event) => { event.preventDefault(); save() }}>
    {scope === 'session' && currentState !== undefined ? <p data-fleet-status="usage">
      {t('fleetUsage', { used: currentState.active, max: effective.maxAgents })}
    </p> : null}
    <p className={css.fleetSettingsSummary} data-fleet-status="effective">{t('fleetEffective', {
      layers: effective.maxLayers, agents: effective.maxAgents,
      management: t(effective.allowManagement ? 'fleetOn' : 'fleetOff'),
    })}</p>
    <label className={css.fleetField}>
      <span className={css.fleetFieldCopy}><strong>{t('fleetMaxLayers')}</strong><small>{t('fleetMaxLayersHint')}</small></span>
      <input data-fleet-field="maxLayers" type="number" min={1} max={4} step={1} required value={layers} disabled={busy || unavailable}
        onChange={(event) => { setLayers(event.target.value); setNotice(undefined) }} />
    </label>
    <label className={css.fleetField}>
      <span className={css.fleetFieldCopy}><strong>{t('fleetMaxAgents')}</strong><small>{t('fleetMaxAgentsHint')}</small></span>
      <input data-fleet-field="maxAgents" type="number" min={0} step={1} required value={agents} disabled={busy || unavailable}
        onChange={(event) => { setAgents(event.target.value); setNotice(undefined) }} />
    </label>
    <div className={css.fleetField}>
      <span className={css.fleetFieldCopy}><strong>{t('fleetAllowManagement')}</strong><small>{t('fleetAllowManagementHint')}</small></span>
      <span data-fleet-field="allowManagement">
        <Switch checked={allowManagement} disabled={busy || unavailable} label={t('fleetAllowManagement')}
          onChange={(next) => { setAllowManagement(next); setNotice(undefined) }} />
      </span>
    </div>
    <div className={css.fleetSettingsActions}>
      <Button data-fleet-action="save" size="sm" variant="primary" disabled={busy || unavailable}
        type="submit">{t(busy ? 'fleetSaving' : 'fleetSave')}</Button>
      {scope === 'session' ? <Button data-fleet-action="use-global" size="sm" disabled={busy} type="button"
        onClick={() => { update(null) }}>{t('fleetUseGlobal')}</Button> : null}
    </div>
    {notice === undefined ? null : <p role={notice.kind === 'error' ? 'alert' : 'status'} data-fleet-status="message">{notice.text}</p>}
  </form>
}
