/** Accessible SVG and CSS charts for the Context Insights measurements. */
import { useMemo, useState } from 'react'
import { Pill } from '@redspark/rsh-client-ui-primitives'
import type {
  NativeContextActivity, NativeContextDetail, NativeContextCategory, NativeContextStep, NativeContextSummary,
} from '@redspark/rsh-client-native-session/list-types'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import css from './views.module.css'

type Translate = TranslateNS<'nativeContextInsight'>
type Composition = NativeContextSummary['composition']
type Part = readonly [NativeContextCategory, number]

/** Stable composition categories and the corresponding chart labels. */
export const categories = [
  'system', 'tools', 'user', 'injected', 'skills', 'reasoning', 'answers', 'toolCalls', 'toolResults',
] as const satisfies readonly NativeContextCategory[]

function categoryTotal(composition: Composition): number {
  return categories.reduce((count, category) => count + composition[category], 0)
}

function partsOf(composition: Composition): Part[] {
  return categories.map(category => [category, composition[category]])
}

/**
 * Render estimated prompt composition and its category values.
 * @param props - estimated category values and locale labels.
 * @returns donut with an accessible numeric legend.
 */
export function CompositionChart({ composition, t }: { composition: Composition; t: Translate }) {
  const total = categoryTotal(composition)
  const number = new Intl.NumberFormat()
  const share = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
  const ringLength = 2 * Math.PI * 38
  let offset = 0
  return <section className={css.card} aria-label={t('composition')}>
    <h3>{t('composition')}</h3>
    <div className={css.compositionChart}>
      <div className={css.donut}>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle className={css.donutTrack} cx="50" cy="50" r="38" />
          {total === 0 ? null : partsOf(composition).map(([category, value]) => {
            if (value === 0) return null
            const arc = value / total * ringLength
            const start = offset
            offset += arc
            return <circle key={category} data-category={category} cx="50" cy="50" r="38"
              strokeDasharray={`${arc} ${ringLength - arc}`} strokeDashoffset={-start} />
          })}
        </svg>
        <span>{number.format(total)}</span>
      </div>
      <dl className={css.composition}>
        {partsOf(composition).map(([category, value]) => <div key={category}>
          <dt><i className={css.swatch} data-category={category} aria-hidden="true" />{t(`category.${category}`)}</dt>
          <dd>{t('tokens', { count: number.format(value) })}{total === 0 ? null
            : <span className={css.compositionShare}>{share.format(value / total)}</span>}</dd>
        </div>)}
      </dl>
    </div>
  </section>
}

/**
 * Render one daily line series with axis labels and data-point values.
 * @param props - ordered dates, numeric data and locale-aware formatting.
 * @returns responsive line chart.
 */
export function DailyTrend({ label, points, formatValue, unavailable }: {
  label: string
  points: readonly { label: string; value: number | undefined }[]
  formatValue: (value: number) => string
  unavailable: string
}) {
  const maximum = Math.max(0, ...points.map(point => point.value ?? 0))
  const chartHeight = 84
  const chartWidth = 240
  type Coordinate = { label: string; value: number; x: number; y: number }
  const segments: Coordinate[][] = []
  let current: Coordinate[] | undefined
  for (const [index, point] of points.entries()) {
    if (point.value === undefined) {
      current = undefined
      continue
    }
    if (current === undefined) {
      current = []
      segments.push(current)
    }
    current.push({
      label: point.label, value: point.value,
      x: points.length < 2 ? chartWidth / 2 : index / (points.length - 1) * chartWidth,
      y: maximum === 0 ? chartHeight : chartHeight - point.value / maximum * chartHeight,
    })
  }
  const accessibility = points.map(point =>
    `${point.label}: ${point.value === undefined ? unavailable : formatValue(point.value)}`).join(', ')
  const ticks = [...new Set([0, Math.floor(points.length / 2), points.length - 1])]
  return <section className={css.card}>
    <h3>{label}</h3>
    {segments.length === 0 ? <p className={css.muted}>{unavailable}</p> : <>
      <div className={css.trendBody}>
        <div className={css.trendScale} aria-hidden="true"><span>{formatValue(maximum)}</span><span>{formatValue(0)}</span></div>
        <svg className={css.trend} viewBox={`-4 -4 ${chartWidth + 8} ${chartHeight + 8}`}
          role="img" aria-label={`${label} · ${accessibility}`}>
          <path className={css.trendGuide} d={`M0 0H${chartWidth} M0 ${chartHeight / 2}H${chartWidth} M0 ${chartHeight}H${chartWidth}`} />
          {segments.map((segment, index) => <polyline key={index} className={css.trendLine}
            points={segment.map(point => `${point.x},${point.y}`).join(' ')} />)}
          {segments.flat().map(point => <circle key={point.label} className={css.trendPoint} cx={point.x} cy={point.y} r="2">
            <title>{point.label} · {formatValue(point.value)}</title>
          </circle>)}
        </svg>
      </div>
      <div className={css.trendTicks}>{ticks.map(index => <span key={index}>{points[index]?.label}</span>)}</div>
    </>}
  </section>
}

/**
 * Render the loaded prompt items in provider order with their estimated widths.
 * @param props - ordered visible items and the item-selection callback.
 * @returns keyboard-accessible prompt bands.
 */
export function PromptBands({ items, selected, select, t }: {
  items: NativeContextDetail['items']
  selected: number | undefined
  select: (entry: number) => void
  t: Translate
}) {
  const number = new Intl.NumberFormat()
  return <div className={css.promptBands} role="group" aria-label={t('stacked')}>
    {items.map((item) => {
      const label = `${t(`category.${item.category}`)} · ${t('tokens', { count: number.format(item.tokens) })}`
      return <button type="button" key={item.entry} data-category={item.category} style={{ flexGrow: item.tokens }}
        aria-label={label} aria-pressed={selected === item.entry} title={label} onClick={() => { select(item.entry) }} />
    })}
  </div>
}

function approximate(values: readonly Part[], max: number, positive: boolean) {
  return values.filter(([, amount]) => positive ? amount > 0 : amount < 0)
    .map(([category, amount]) => <span key={category} data-category={category} style={{ height: `${Math.abs(amount) / max * 100}%` }} />)
}

/**
 * Draw provider attempt estimates as category stacks, annotated by durable events.
 * @param props - visible attempt rows, change mode, selected sequence, and labels.
 * @returns horizontally scrollable timeline with one keyboard-accessible button per attempt.
 */
export function RequestChart({ rows, events, firstEvent, delta, selected, select, t }: {
  rows: readonly NativeContextStep[]
  events: readonly NativeContextActivity[]
  firstEvent: number | undefined
  delta: boolean
  selected: number | undefined
  select: (seq: number) => void
  t: Translate
}) {
  const [zoom, setZoom] = useState(1)
  const [preview, setPreview] = useState<number>()
  const { groups, maximum } = useMemo(() => {
    const eligible = events.filter(event => event.seq >= (firstEvent ?? 0) && event.kind !== 'file' && event.kind !== 'command')
    let marker = 0
    let scale = 1
    const series = rows.map((row, index) => {
      const previous = rows[index - 1]
      const values: Part[] = delta && previous === undefined ? [] : partsOf(row.composition).map(([category, value]) =>
        [category, value - (delta && previous !== undefined ? previous.composition[category] : 0)])
      const markers: NativeContextActivity[] = []
      for (;;) {
        const event = eligible[marker]
        if (event === undefined || event.seq > row.seq) break
        markers.push(event)
        marker++
      }
      scale = Math.max(scale, values.reduce((total, [, value]) => total + Math.max(0, value), 0),
        values.reduce((total, [, value]) => total + Math.max(0, -value), 0))
      return { row, values, markers }
    })
    return { groups: series, maximum: scale }
  }, [delta, events, firstEvent, rows])
  const number = new Intl.NumberFormat()
  const hovered = groups.find(group => group.row.seq === preview)?.row
  const nameFor = (row: NativeContextStep): string => t('attempt', { turn: row.turn, step: row.step, attempt: row.attempt })
  return <>
    <div className={css.controls}>
      <Pill active={zoom === 0} aria-pressed={zoom === 0} onClick={() => { setZoom(0) }}>{t('fit')}</Pill>
      <Pill aria-label={t('zoomIn')} disabled={zoom >= 4} onClick={() => { setZoom(value => Math.min(4, value + 1)) }}>+</Pill>
      <Pill aria-label={t('zoomOut')} disabled={zoom === 0} onClick={() => { setZoom(value => Math.max(0, value - 1)) }}>−</Pill>
    </div>
    {delta ? <p className={css.muted}>{t('deltaBaseline')}</p> : null}
    {hovered === undefined ? null : <p className={css.muted}>
      {t('chartAttempt', { name: nameFor(hovered), tokens: number.format(categoryTotal(hovered.composition)) })}
    </p>}
    <ol className={css.requestChart} data-delta={delta || undefined} data-fit={zoom === 0 || undefined}>
      {groups.map(({ row, values, markers }) => {
        const name = nameFor(row)
        const summary = values.filter(([, value]) => value !== 0)
          .map(([key, value]) => `${t(`category.${key}`)}: ${number.format(value)}`).join(', ')
        const annotations = markers.map(marker => t(`kind.${marker.kind}`)).join(', ')
        return <li key={row.seq} style={zoom === 0 ? undefined : { flexBasis: 42 * zoom }}>
          <button type="button" aria-label={name} aria-pressed={selected === row.seq}
            title={[name, summary, annotations].filter(text => text !== '').join('\n')}
            onPointerEnter={() => { setPreview(row.seq) }} onPointerLeave={() => { setPreview(undefined) }}
            onFocus={() => { setPreview(row.seq) }} onBlur={() => { setPreview(undefined) }}
            onClick={() => { select(row.seq) }}>
            <span className={css.markers} aria-label={annotations || undefined}>
              {markers.length === 0 ? null : <span>{markers.length}</span>}
            </span>
            <span className={css.stacks} aria-hidden="true">
              <span className={css.positive}>{approximate(values, maximum, true)}</span>
              {delta ? <span className={css.negative}>{approximate(values, maximum, false)}</span> : null}
            </span>
            <span>{`${row.turn}.${row.step}`}</span>
          </button></li>
      })}
    </ol>
    <ul className={css.chartLegend}>{categories.map(category =>
      <li key={category}><i className={css.swatch} data-category={category} aria-hidden="true" />{t(`category.${category}`)}</li>)}</ul>
  </>
}
