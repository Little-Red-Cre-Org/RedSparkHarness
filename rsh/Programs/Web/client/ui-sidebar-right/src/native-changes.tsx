/** Read-only source-control navigation and workspace diff preview. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionId } from '@redspark/rsh-session/types'
import type { NativeSourceControlClient } from '@redspark/rsh-client-native-session/native'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import {
  Button, FileTypeIcon, IconBranchOutline16, IconChatOutline16, IconCloseOutline16, IconFullscreenOutline16,
  IconPanelLeftOutline16, IconRefreshOutline16, SidebarPathBar,
} from '@redspark/rsh-client-ui-primitives'
import { NativeWorkspaceSplit } from './native-split.tsx'
import css from './native-changes.module.css'
import documentCss from './native-files.module.css'

type Translate = TranslateNS<'nativeSidebarRight'>
type Status = Awaited<ReturnType<NativeSourceControlClient['status']>>
type Diff = Awaited<ReturnType<NativeSourceControlClient['diff']>>
type Change = Parameters<NativeSourceControlClient['diff']>[1]
type Read<T> = { readonly value: T } | { readonly failed: true }

const groups = ['conflict', 'staged', 'working', 'untracked'] as const
const groupLabel = {
  conflict: 'conflictedChanges', staged: 'stagedChanges', working: 'workingChanges', untracked: 'untrackedChanges',
} as const

const unavailable = {
  'missing-client': 'gitMissing',
  'not-repository': 'notRepository',
  'unsupported-workspace': 'unsupportedWorkspace',
} as const

function changeKey(change: Change): string {
  return JSON.stringify([change.group, change.path])
}

type DiffLine = {
  readonly text: string
  readonly kind: 'added' | 'removed' | 'context' | 'hunk' | 'metadata'
  readonly numbers?: string
  readonly compactNumbers?: string
}

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

function diffLines(patch: string): DiffLine[] {
  let hunk: { oldLine: number; newLine: number; oldRemaining: number; newRemaining: number } | undefined
  let combined = false
  return patch.split('\n').map((text) => {
    if (text.startsWith('@@@')) {
      hunk = undefined
      combined = true
      return { text, kind: 'hunk' }
    }
    const header = hunkHeader.exec(text)
    if (header !== null) {
      hunk = { oldLine: Number(header[1]), oldRemaining: Number(header[2] ?? 1),
        newLine: Number(header[3]), newRemaining: Number(header[4] ?? 1) }
      combined = false
      return { text, kind: 'hunk' }
    }
    if (text.startsWith('diff --')) {
      hunk = undefined
      combined = false
    }
    if (hunk === undefined) {
      return { text, kind: combined && /^[ +-]/u.test(text) ? 'context' : 'metadata' }
    }
    const prefix = text[0]
    const old = (prefix === '-' || prefix === ' ') && hunk.oldRemaining > 0
    const next = (prefix === '+' || prefix === ' ') && hunk.newRemaining > 0
    if (!old && !next) return { text, kind: 'metadata' }
    const numbers = `${String(old ? hunk.oldLine : '').padStart(5)} ${String(next ? hunk.newLine : '').padStart(5)}`
    const compactNumbers = old && next ? `${hunk.oldLine} ${hunk.newLine}` : String(old ? hunk.oldLine : hunk.newLine)
    if (old) {
      hunk.oldLine += 1
      hunk.oldRemaining -= 1
    }
    if (next) {
      hunk.newLine += 1
      hunk.newRemaining -= 1
    }
    if (hunk.oldRemaining === 0 && hunk.newRemaining === 0) hunk = undefined
    return { text, kind: prefix === '+' ? 'added' : prefix === '-' ? 'removed' : 'context', numbers, compactNumbers }
  })
}

/** Show changes in one Session workspace.
 * @param props - selected Session, Host client and actions for the selected change.
 * @returns grouped changes and an inline preview.
 */
export function NativeChanges({ sessionId, service, expand, ask, ratio, onRatioChange, active, t }: {
  readonly sessionId: SessionId
  readonly service: NativeSourceControlClient
  readonly expand: (change: Change) => void
  readonly ask: (text: string) => void
  readonly ratio: number
  readonly onRatioChange: (ratio: number) => void
  readonly active: boolean
  readonly t: Translate
}) {
  const [revision, setRevision] = useState(0)
  const [status, setStatus] = useState<Read<Status>>()
  const [selected, setSelected] = useState<string>()
  const [openChanges, setOpenChanges] = useState<readonly Change[]>([])
  const [listVisible, setListVisible] = useState(true)
  const pendingClick = useRef<ReturnType<typeof setTimeout>>()
  const deferredOpenKey = useRef<string>()
  const restoreFocus = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  const tabList = useRef<HTMLDivElement>(null)
  const hasOpenChanges = openChanges.length > 0
  useLayoutEffect(() => {
    if (!restoreFocus.current) return
    restoreFocus.current = false
    if (!active) return
    if (hasOpenChanges) tabList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
    else list.current?.focus({ preventScroll: true })
  }, [active, hasOpenChanges, openChanges])
  useLayoutEffect(() => () => {
    clearTimeout(pendingClick.current)
    deferredOpenKey.current = undefined
  }, [active])
  useEffect(() => {
    if (!active) return undefined
    const refresh = () => { setRevision(value => value + 1) }
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [active])
  useEffect(() => {
    if (!active) return undefined
    const request = new AbortController()
    void service.status(sessionId, request.signal).then(
      (value) => { if (!request.signal.aborted) setStatus({ value }) },
      () => { if (!request.signal.aborted) setStatus({ failed: true }) },
    )
    return () => { request.abort() }
  }, [active, revision, service, sessionId])
  const value = status !== undefined && 'value' in status ? status.value : undefined
  const git = value?.kind === 'git' ? value : undefined
  const current = git?.changes.find(change => changeKey(change) === selected)
  const selectedTab = openChanges.find(change => changeKey(change) === selected)
  const openDiff = (change: Change): void => {
    const key = changeKey(change)
    setOpenChanges(existing => existing.some(item => changeKey(item) === key) ? existing : [...existing, change])
    setSelected(key)
  }
  const closeDiff = (key: string): void => {
    const index = openChanges.findIndex(change => changeKey(change) === key)
    const next = openChanges.filter(change => changeKey(change) !== key)
    if (selected === key) {
      const fallback = next[Math.min(index, next.length - 1)]
      setSelected(fallback === undefined ? undefined : changeKey(fallback))
    }
    if (next.length === 0) setListVisible(true)
    restoreFocus.current = true
    setOpenChanges(next)
  }
  const changeList = <div className={css.changeList} ref={list} tabIndex={-1}>
    {git === undefined ? <p className={css.empty}>{t(value?.kind === 'unavailable'
      ? unavailable[value.reason] : status === undefined ? 'loadingChanges' : 'changesUnavailable')}</p> : <>
      {git.truncated && <p className={css.empty}>{t('changesTruncated')}</p>}
      {git.changes.length === 0 ? <p className={css.empty}>{t('noChanges')}</p> : groups.map((group) => {
        const changes = git.changes.filter(change => change.group === group)
        return changes.length === 0 ? null : <section key={group} className={css.changeGroup}>
          <h3><span>{t(groupLabel[group])}</span><span className={css.groupCount}>{changes.length}</span></h3>
          {changes.map((change) => {
            const separator = change.path.lastIndexOf('/') + 1
            return <button type="button" key={changeKey(change)} className={css.changeRow}
              aria-label={change.path} aria-pressed={changeKey(change) === selected}
              title={change.originalPath === undefined ? change.path : `${change.originalPath} → ${change.path}`}
              onClick={(event) => {
                clearTimeout(pendingClick.current)
                if (event.detail < 2) deferredOpenKey.current = undefined
                if (hasOpenChanges || event.detail === 0) openDiff(change)
                else if (event.detail === 1) pendingClick.current = setTimeout(() => {
                  deferredOpenKey.current = changeKey(change)
                  openDiff(change)
                }, 450)
              }}
              onDoubleClick={() => {
                clearTimeout(pendingClick.current)
                const key = changeKey(change)
                if (openChanges.length === 1 && key === deferredOpenKey.current) closeDiff(key)
                deferredOpenKey.current = undefined
                expand(change)
              }}
            >
              <FileTypeIcon path={change.path} size={15} className={css.fileIcon} />
              <span className={css.changeName}>
                {separator === 0 ? null : <span className={css.changeDirectory}>{change.path.slice(0, separator)}</span>}
                <span className={css.changeBasename}>{change.path.slice(separator)}</span>
              </span>
              <span className={css.changeStatus} data-group={change.group} aria-hidden="true">{change.status}</span>
            </button>
          })}
        </section>
      })}
    </>}
  </div>
  const listAction = t(listVisible ? 'hideChangesList' : 'showChangesList')
  const preview = !hasOpenChanges ? null : <div className={css.diff}>
    <div className={documentCss.previewNav}>
      <button type="button" className={`${documentCss.tool} ${documentCss.listToggle}`}
        aria-expanded={listVisible} aria-label={listAction} title={listAction}
        onClick={() => { setListVisible(visible => !visible) }}><IconPanelLeftOutline16 /></button>
      <div ref={tabList} className={documentCss.documents} role="tablist" aria-label={t('openDiffs')}>
        {openChanges.map((change) => {
          const key = changeKey(change)
          const name = change.path.slice(change.path.lastIndexOf('/') + 1)
          const label = `${name} · ${t(groupLabel[change.group])}`
          const duplicatePath = openChanges.some(other => other.path === change.path && other.group !== change.group)
          return <div key={key} className={key === selected ? `${documentCss.document} ${documentCss.documentSelected}` : documentCss.document}>
            <FileTypeIcon path={change.path} size={14} className={documentCss.documentIcon} />
            <button type="button" role="tab" className={documentCss.documentName} aria-selected={key === selected}
              aria-label={label} title={`${change.path} · ${t(groupLabel[change.group])}`}
              onClick={() => { setSelected(key) }}>{duplicatePath ? label : name}</button>
            <button type="button" className={documentCss.documentClose} aria-label={t('closeDocument', { name: label })}
              onClick={() => { closeDiff(key) }}><IconCloseOutline16 size={12} /></button>
          </div>
        })}
      </div>
    </div>
    {current === undefined ? <>
      <SidebarPathBar path={selectedTab?.path ?? t('changes')} className={documentCss.pathBar} />
      <p className={css.empty}>{t('diffUnavailable')}</p>
    </> : <NativeDiff key={changeKey(current)} sessionId={sessionId} service={service} change={current} revision={revision} active={active}
      expand={() => { expand(current) }} ask={ask} t={t} />}
  </div>
  return <div className={css.changes} hidden={!active} aria-hidden={!active}>
    <SidebarPathBar path={git?.branch ?? t('changes')} className={documentCss.pathBar} icon={<IconBranchOutline16 size={14} />}>
      <Button className={css.tool} variant="ghost" size="sm" icon={<IconRefreshOutline16 />}
        aria-label={t('refreshChanges')} title={t('refreshChanges')} onClick={() => { setRevision(value => value + 1) }} />
    </SidebarPathBar>
    <NativeWorkspaceSplit left={preview} right={changeList} ratio={ratio} onRatioChange={onRatioChange}
      label={t('resizeWorkspacePanes')} hint={t('resizeWorkspacePanesHint')}
      visible={!hasOpenChanges ? 'right' : listVisible ? 'both' : 'left'} />
  </div>
}

/** Display a bounded, selectable diff.
 * @param props - selected change, read client, and destination actions.
 * @returns the diff and controls for its current presentation.
 */
export function NativeDiff({ sessionId, change, service, revision = 0, expand, ask, active = true, t }: {
  readonly sessionId: SessionId
  readonly change: Change
  readonly service: NativeSourceControlClient
  readonly revision?: number
  readonly active?: boolean
  readonly expand?: () => void
  readonly ask: (text: string) => void
  readonly t: Translate
}) {
  const [diff, setDiff] = useState<Read<Diff>>()
  const code = useRef<HTMLPreElement>(null)
  const { group, path, originalPath, status } = change
  const requestChange = useMemo(() => ({
    group,
    path,
    ...(originalPath === undefined ? {} : { originalPath }),
    status,
  }), [group, originalPath, path, status])
  useEffect(() => {
    if (!active) return undefined
    const request = new AbortController()
    void service.diff(sessionId, requestChange, request.signal).then(
      (value) => { if (!request.signal.aborted) setDiff({ value }) },
      () => { if (!request.signal.aborted) setDiff({ failed: true }) },
    )
    return () => { request.abort() }
  }, [active, requestChange, revision, service, sessionId])
  const patch = diff !== undefined && 'value' in diff ? diff.value : undefined
  const lines = useMemo(() => patch === undefined ? [] : diffLines(patch.text), [patch])
  return <section className={css.diff}>
    <SidebarPathBar path={change.path} className={documentCss.pathBar} icon={<FileTypeIcon path={change.path} size={14} />}>
      {expand === undefined ? null : <Button className={css.tool} variant="ghost" size="sm" icon={<IconFullscreenOutline16 />}
        aria-label={t('openInCenter')} title={t('openInCenter')} onClick={expand} />}
    </SidebarPathBar>
    {patch === undefined
      ? <p className={css.empty}>{t(diff === undefined ? 'loadingChanges' : 'diffUnavailable')}</p>
      : <>
        {patch.truncated && <p className={css.empty}>{t('diffTruncated')}</p>}
        <pre className={css.patch} ref={code}><code className={css.patchCode}>{lines.map((line, index) =>
          <span key={index} data-kind={line.kind} data-line-numbers={line.numbers} data-compact-line-numbers={line.compactNumbers}>
            {line.text}{'\n'}
          </span>)}</code></pre>
        <div className={css.diffActions}>
          <Button icon={<IconChatOutline16 size={15} />} variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault() }}
            onClick={() => {
              const selection = window.getSelection()
              const text = code.current?.contains(selection?.anchorNode ?? null) && code.current.contains(selection?.focusNode ?? null)
                ? selection?.toString().trim() : undefined
              ask(`${change.path}\n\n${(text || patch.text).slice(0, 8000)}`)
            }}>{t('askSideChat')}</Button>
        </div>
      </>}
  </section>
}
