/** Bounded Session overview loading and daily aggregation. */
import { useEffect, useRef, useState } from 'react'
import { NATIVE_CONTEXT_OVERVIEW_PAGE } from '@redspark/rsh-client-native-session/native'
import type { NativeSessionClient, NativeSessionListItem } from '@redspark/rsh-client-native-session/native'
import type { NativeContextSummary } from '@redspark/rsh-client-native-session/list-types'
import type { SessionId } from '@redspark/rsh-session/types'

type OverviewSession = Pick<NativeSessionListItem, 'header' | 'updatedAt'>
type Day = NativeContextSummary['days'][number]
type Status = 'ready' | 'loading' | 'failed'
type SummaryEntry = { readonly updatedAt: number; readonly summary?: NativeContextSummary }
type OverviewState = {
  readonly values: ReadonlyMap<SessionId, SummaryEntry>
  readonly status: Status
  readonly retry: () => void
}
type DailyPoint = { day: number; activity: number; total?: number; cost?: number; cache?: number }
type OverviewMeasurements = { activeMs: number | undefined; cacheHit: number | undefined }

/**
 * Sum observed step duration and complete successful-prompt cache counters in the same day range.
 * @param days - daily facts across the matching Sessions, after date filtering.
 * @param unreadable - at least one matching Session's history is unavailable.
 * @returns measured per-Agent duration and the weighted cache hit ratio when all successful counters are complete.
 */
export function overviewMeasurements(days: readonly Day[], unreadable: boolean): OverviewMeasurements {
  let activeMs: number | undefined
  let completeCache = !unreadable
  let reads = 0
  let prompt = 0
  for (const day of days) {
    if (day.activeMs !== undefined) activeMs = (activeMs ?? 0) + day.activeMs
    if (day.missingCacheHit !== undefined) completeCache = false
    if (day.cacheHit !== undefined) {
      reads += day.cacheHit.readTokens
      prompt += day.cacheHit.promptTokens
    }
  }
  return { activeMs, cacheHit: completeCache && prompt > 0 ? reads / prompt : undefined }
}

/**
 * Read bounded overview pages in order and coalesce Session revisions while a read is pending.
 * @param sessions - visible Session identities and durable activity revisions.
 * @param read - authorized Host overview read.
 * @param pricingRevision - provider settings generation used to invalidate saved estimates.
 * @returns the partial summary index, status and retry operation.
 */
export function useOverview(
  sessions: readonly OverviewSession[], read: NativeSessionClient['contextOverview'], pricingRevision = 0,
): OverviewState {
  const members = useRef(sessions)
  const revision = JSON.stringify(sessions.map(row => [row.header.id, row.updatedAt]).sort(([left], [right]) =>
    String(left).localeCompare(String(right))))
  useEffect(() => { members.current = sessions }, [sessions])
  const update = useRef<(rows: readonly OverviewSession[]) => void>()
  const cache = useRef(new Map<SessionId, SummaryEntry>())
  const appliedPricingRevision = useRef(pricingRevision)
  const [, publish] = useState(0)
  const [status, setStatus] = useState<Status>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let refreshingPrices = appliedPricingRevision.current !== pricingRevision
    const entries = refreshingPrices ? new Map<SessionId, SummaryEntry>() : cache.current
    let queued: readonly OverviewSession[] | undefined
    let pending = false
    const load = async (): Promise<void> => {
      if (pending) return
      pending = true
      try {
        while (queued !== undefined) {
          const snapshot = queued
          queued = undefined
          const ids = new Set(snapshot.map(row => row.header.id))
          for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id)
          const missing = snapshot.filter(row => entries.get(row.header.id)?.updatedAt !== row.updatedAt)
          if (missing.length > 0) setStatus('loading')
          for (let offset = 0; offset < missing.length; offset += NATIVE_CONTEXT_OVERVIEW_PAGE) {
            const page = missing.slice(offset, offset + NATIVE_CONTEXT_OVERVIEW_PAGE)
            const items = await read(page.map(row => row.header.id), controller.signal)
            if (controller.signal.reason !== undefined) return
            const byId = new Map(items.map(item => [item.sessionId, item.summary]))
            for (const row of page) {
              const summary = byId.get(row.header.id)
              entries.set(row.header.id, { updatedAt: row.updatedAt, ...summary === undefined ? {} : { summary } })
            }
            if (!refreshingPrices) publish(value => value + 1)
          }
        }
        if (refreshingPrices) {
          cache.current = entries
          appliedPricingRevision.current = pricingRevision
          refreshingPrices = false
          publish(value => value + 1)
        }
        setStatus('ready')
      } catch {
        // Preserve completed pages so a retry only needs the outstanding Sessions.
        if (!controller.signal.aborted) setStatus('failed')
      } finally {
        pending = false
      }
    }
    update.current = (rows) => {
      queued = rows
      void load()
    }
    return () => { controller.abort() }
  }, [read, pricingRevision])
  useEffect(() => { update.current?.(members.current) }, [attempt, read, revision, pricingRevision])
  return { values: cache.current, status, retry: () => { setAttempt(value => value + 1) } }
}

/**
 * Aggregate visible daily measurements, retaining missing token, cost and cache samples.
 * @param rows - matching Sessions and their reported daily facts.
 * @param start - first displayed UTC epoch day.
 * @param end - last displayed UTC epoch day, inclusive.
 * @returns an ordered series with one row for every day in the displayed range.
 */
export function dailySeries(rows: readonly { readonly days: readonly Day[] }[], start: number, end: number): readonly DailyPoint[] {
  const series = new Map<number, DailyPoint>()
  for (let day = start; day <= end; day++) series.set(day, { day, activity: 0 })
  for (const row of rows) for (const day of row.days) {
    const entry = series.get(day.day)
    if (entry === undefined) continue
    entry.activity += day.steps
    if (day.usage === undefined) continue
    entry.total = (entry.total ?? 0) + day.usage.total
    if (day.usage.estimatedUsd !== undefined) entry.cost = (entry.cost ?? 0) + day.usage.estimatedUsd
    if (day.usage.cacheRead !== undefined) entry.cache = (entry.cache ?? 0) + day.usage.cacheRead
  }
  return [...series.values()]
}
