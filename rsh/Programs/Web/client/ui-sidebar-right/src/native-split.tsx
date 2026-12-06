/** Resizable horizontal split for a workspace preview and its navigation list. */
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import css from './native-split.module.css'

const MIN_RATIO = 0.3
const MAX_RATIO = 0.7
const DEFAULT_RATIO = 0.5
const SEPARATOR_PX = 12

function clampRatio(value: number): number {
  return Math.max(MIN_RATIO, Math.min(MAX_RATIO, value))
}

/** Retain the user's preview width on this client without writing during a drag.
 * @param view - the Workspace view whose width is remembered.
 * @returns the saved preview share and its setter.
 */
export function useWorkspaceSplitPreference(view: 'files' | 'changes') {
  const key = `rsh.workspace.split.${view}`
  const [ratio, setRatio] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key))
      return saved >= MIN_RATIO && saved <= MAX_RATIO ? saved : DEFAULT_RATIO
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      return DEFAULT_RATIO
    }
  })
  useEffect(() => {
    const pending = window.setTimeout(() => {
      try {
        localStorage.setItem(key, String(ratio))
      } catch (error) {
        if (!(error instanceof DOMException)) throw error
      }
    }, 160)
    return () => { window.clearTimeout(pending) }
  }, [key, ratio])
  return [ratio, setRatio] as const
}

/** Keep the left preview and right navigation panes independently scrollable.
 * @param props.left - the preview shown beside the navigation list.
 * @param props.right - the file tree or change list.
 * @param props.ratio - the fraction of available width assigned to the preview.
 * @param props.onRatioChange - persist a new preview width fraction.
 * @param props.label - localized accessible name for the resize separator.
 * @param props.hint - localized pointer guidance for the separator.
 * @returns the two panes and their keyboard and pointer separator.
 */
export function NativeWorkspaceSplit({ left, right, ratio, onRatioChange, label, hint, visible = 'both' }: {
  readonly left: ReactNode
  readonly right: ReactNode
  readonly ratio: number
  readonly onRatioChange: (ratio: number) => void
  readonly label: string
  readonly hint: string
  readonly visible?: 'both' | 'left' | 'right'
}) {
  const container = useRef<HTMLDivElement>(null)
  const dragging = useRef<{
    readonly pointerId: number
    readonly startX: number
    readonly startRatio: number
    readonly paneWidth: number
  }>()
  const setFromPointer = (event: PointerEvent<HTMLDivElement>): void => {
    const origin = dragging.current
    if (origin?.pointerId !== event.pointerId) return
    onRatioChange(clampRatio(origin.startRatio + (event.clientX - origin.startX) / origin.paneWidth))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowLeft') onRatioChange(clampRatio(ratio - 0.04))
    else if (event.key === 'ArrowRight') onRatioChange(clampRatio(ratio + 0.04))
    else if (event.key === 'Home') onRatioChange(MIN_RATIO)
    else if (event.key === 'End') onRatioChange(MAX_RATIO)
    else return
    event.preventDefault()
  }
  const columns = visible === 'both' ? `minmax(0, ${ratio}fr) ${SEPARATOR_PX}px minmax(0, ${1 - ratio}fr)` : 'minmax(0, 1fr)'
  return <div ref={container} className={css.split} style={{ gridTemplateColumns: columns }}>
    <div className={`${css.pane} ${visible === 'right' ? css.hidden : ''}`} aria-hidden={visible === 'right'}>{left}</div>
    {visible === 'both' && <div className={css.separator} role="separator" aria-label={label} title={hint} aria-orientation="vertical" tabIndex={0}
      aria-valuemin={Math.round(MIN_RATIO * 100)} aria-valuemax={Math.round(MAX_RATIO * 100)}
      aria-valuenow={Math.round(ratio * 100)} onKeyDown={onKeyDown}
      onDoubleClick={() => { onRatioChange(DEFAULT_RATIO) }}
      onPointerDown={(event) => {
        const paneWidth = (container.current?.clientWidth ?? 0) - SEPARATOR_PX
        if (event.button !== 0 || dragging.current !== undefined || paneWidth <= 0) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        dragging.current = { pointerId: event.pointerId, startX: event.clientX, startRatio: ratio, paneWidth }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={setFromPointer}
      onPointerUp={(event) => {
        setFromPointer(event)
        if (dragging.current?.pointerId === event.pointerId) dragging.current = undefined
      }}
      onLostPointerCapture={(event) => {
        if (dragging.current?.pointerId === event.pointerId) dragging.current = undefined
      }} />}
    <div className={`${css.pane} ${visible === 'left' ? css.hidden : ''}`} aria-hidden={visible === 'left'}>{right}</div>
  </div>
}
