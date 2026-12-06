/** Native workspace tree and preview over the optional Session file client. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { NativeWorkspaceFilesClient } from '@redspark/rsh-client-native-session/native'
import {
  Button, FileTypeIcon, IconChatOutline16, IconPanelLeftOutline16, IconCloseOutline16, IconFullscreenOutline16, IconRefreshOutline16,
  IconFolderOpenOutline16, IconSearchOutline16, SidebarPathBar,
  WorkspaceCodePreview, WorkspaceFileTreeRows, WorkspaceHtmlPreview, WorkspaceImagePreview,
  WorkspaceMarkdownPreview, classifyFileType, htmlRelativePath, isCodeFileType, languageForPath,
} from '@redspark/rsh-client-ui-primitives'
import type { MarkdownLabels, ReadHtmlRelative, WorkspaceFileTreeLevel } from '@redspark/rsh-client-ui-primitives'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import type { SessionId } from '@redspark/rsh-session/types'
import { NativeWorkspaceSplit } from './native-split.tsx'
import css from './native-files.module.css'

type FilesTranslate = TranslateNS<'nativeSidebarRight'>
type PreviewFormat = 'code' | 'html' | 'image' | 'markdown' | 'pdf' | 'text'

type FileTreeState = {
  readonly expanded: readonly string[]
  readonly levels: Readonly<Record<string, WorkspaceFileTreeLevel>>
}

type FilePreviewState =
  | { readonly kind: 'loading'; readonly path: string }
  | { readonly kind: 'failed'; readonly path: string }
  | {
    readonly kind: 'text'
    readonly path: string
    readonly format: 'code' | 'markdown' | 'text'
    readonly absolutePath: string
    readonly version: string
    readonly text: string
    readonly lines: number
    readonly eof: boolean
    readonly loadingMore?: boolean
    readonly failure?: boolean
  }
  | {
    readonly kind: 'bytes'
    readonly path: string
    readonly format: 'html' | 'image' | 'pdf'
    readonly absolutePath: string
    readonly version: string
    readonly data: Uint8Array<ArrayBuffer>
  }

type PreviewRead = {
  readonly controller: AbortController
  readonly sessionId: SessionId
  readonly path: string
  readonly revision: number
  readonly files: Map<string, string | undefined>
  readonly observations: Map<string, string | undefined>
  readonly invalidate: () => void
  pending: number
  retryOnObservation: boolean
  htmlVersion?: string
}

function isUnknownPresentFile(read: PreviewRead, absolutePath: string, version: string | undefined): boolean {
  return version !== undefined && !read.files.has(absolutePath)
}

// File identity arrives with the response; retain observations only while a
// read is pending so a newer observation cannot be lost before that identity.
async function readPreviewFile<T extends { readonly absolutePath: string; readonly version: string }>(
  read: PreviewRead, signal: AbortSignal, operation: () => Promise<T>,
): Promise<T> {
  read.pending += 1
  try {
    const result = await operation()
    if (!signal.aborted) {
      read.files.set(result.absolutePath, result.version)
      if (read.observations.has(result.absolutePath) && read.observations.get(result.absolutePath) !== result.version) {
        read.files.set(result.absolutePath, read.observations.get(result.absolutePath))
        read.invalidate()
      }
    }
    return result
  } catch (error) {
    if (!signal.aborted) {
      read.retryOnObservation = true
      for (const [absolutePath, version] of read.observations) {
        if (!isUnknownPresentFile(read, absolutePath, version)) continue
        read.invalidate()
        break
      }
    }
    throw error
  } finally {
    read.pending -= 1
    read.observations.clear()
  }
}

/** Props for the Native file panel. */
export interface NativeFilesPanelProps {
  readonly sessionId: SessionId | undefined
  readonly workspaceRoot: string | undefined
  readonly section: 'overview' | 'activity' | 'files' | 'preview'
  readonly service: NativeWorkspaceFilesClient
  readonly initialPath?: string | undefined
  readonly expand?: ((path: string) => void) | undefined
  readonly ask?: ((context: string) => void) | undefined
  readonly splitRatio?: number
  readonly onSplitRatioChange?: ((ratio: number) => void) | undefined
  readonly t: FilesTranslate
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0))
}

function formatOf(path: string): PreviewFormat {
  const kind = classifyFileType(path)
  if (kind === 'html') return 'html'
  if (kind === 'image') return 'image'
  if (kind === 'pdf') return 'pdf'
  if (kind === 'markdown') return 'markdown'
  if (isCodeFileType(kind) || languageForPath(path) !== undefined) return 'code'
  return 'text'
}

/** Keep one preview Blob URL alive only while its byte result is displayed. */
function PdfPreview({ data, title }: { readonly data: Uint8Array<ArrayBuffer>; readonly title: string }): ReactNode {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }))
    setUrl(next)
    return () => { URL.revokeObjectURL(next) }
  }, [data])
  return url === undefined
    ? <p className={css.status}>{title}</p>
    : <iframe className={css.binaryFrame} src={url} title={title} data-pdf-preview />
}

/**
 * Display text, Markdown, code, HTML, image, or PDF bytes for the selected open document.
 * A Session or workspace change clears the open documents before the next read.
 * @param props - the selected Session, workspace service, section, and localized labels.
 * @returns the Session file tree and preview panes.
 */
export function NativeFilesPanel({
  sessionId, workspaceRoot, section, service, initialPath, expand, ask,
  splitRatio = 0.5, onSplitRatioChange = () => {}, t,
}: NativeFilesPanelProps): ReactNode {
  const active = section === 'files' || section === 'preview'
  const [tree, setTree] = useState<FileTreeState>({ expanded: [], levels: {} })
  const treeRef = useRef(tree)
  treeRef.current = tree
  const generations = useRef(new Map<string, number>())
  const controller = useRef<AbortController>()
  const [selectedPath, setSelectedPath] = useState(initialPath)
  const [filter, setFilter] = useState('')
  const filterInput = useRef<HTMLInputElement>(null)
  const restoreTreeFocus = useRef(false)
  const [treeVisible, setTreeVisible] = useState(true)
  const [openPaths, setOpenPaths] = useState<readonly string[]>(initialPath === undefined ? [] : [initialPath])
  const previewActive = active && openPaths.length > 0
  const [documentScope, setDocumentScope] = useState({ sessionId, workspaceRoot })
  if (documentScope.sessionId !== sessionId || documentScope.workspaceRoot !== workspaceRoot) {
    setDocumentScope({ sessionId, workspaceRoot })
    setTree({ expanded: [], levels: {} })
    setFilter('')
    setTreeVisible(true)
    setOpenPaths([])
    setSelectedPath(undefined)
  }
  const [preview, setPreview] = useState<FilePreviewState>()
  const previewVersion = useRef<string | undefined>(undefined)
  previewVersion.current = preview?.kind === 'text' ? preview.version : undefined
  const previewRead = useRef<PreviewRead>()
  const [previewRevision, setPreviewRevision] = useState(0)
  const [followFailed, setFollowFailed] = useState(false)

  useLayoutEffect(() => {
    if (!restoreTreeFocus.current) return
    restoreTreeFocus.current = false
    if (active && openPaths.length === 0) filterInput.current?.focus({ preventScroll: true })
  }, [active, openPaths.length])

  const loadDirectory = useCallback((path: string, signal: AbortSignal): (void) => {
    const activeSession = sessionId as SessionId
    const generation = (generations.current.get(path) ?? 0) + 1
    generations.current.set(path, generation)
    setTree(current => current.levels[path]?.kind === 'ready' ? current : ({
      ...current,
      levels: { ...current.levels, [path]: { kind: 'loading' } },
    }))
    void service.list(activeSession, path, signal).then(
      (listing) => {
        if (signal.aborted || generations.current.get(path) !== generation) return
        setTree(current => ({
          ...current,
          levels: {
            ...current.levels,
            [path]: { kind: 'ready', entries: listing.entries, truncated: listing.truncated },
          },
        }))
      },
      () => {
        if (signal.aborted || generations.current.get(path) !== generation) return
        setTree(current => ({
          ...current,
          levels: { ...current.levels, [path]: { kind: 'failed', message: t('filesUnavailable') } },
        }))
      },
    )
  }, [service, sessionId, t])

  useEffect(() => {
    if (!active || initialPath !== undefined || sessionId === undefined || workspaceRoot === undefined) return undefined
    const lifetime = new AbortController()
    controller.current = lifetime
    generations.current.clear()
    const expanded = treeRef.current.expanded
    if (expanded.length === 0) {
      setTree({ expanded: ['.'], levels: {} })
      loadDirectory('.', lifetime.signal)
    } else {
      for (const path of expanded) loadDirectory(path, lifetime.signal)
    }
    return () => {
      lifetime.abort()
      controller.current = undefined
    }
  }, [active, initialPath, loadDirectory, sessionId, workspaceRoot])

  useEffect(() => {
    if (!active || sessionId === undefined || workspaceRoot === undefined) return undefined
    const watch = new AbortController()
    setFollowFailed(false)
    void (async () => {
      try {
        for await (const frame of service.follow(sessionId, watch.signal)) {
          if (watch.signal.aborted) break
          if (frame.kind !== 'change') continue
          for (const path of treeRef.current.expanded) loadDirectory(path, watch.signal)
          const read = previewRead.current
          if (read === undefined || read.controller.signal.aborted || read.sessionId !== sessionId) continue
          const { absolutePath } = frame.change
          const version = 'version' in frame.change ? frame.change.version : undefined
          // Failed reads provide no resolved identity. A new present-file
          // observation can make the preview usable; matching known reads and
          // absence observations must not retry their own failed reads.
          if (read.retryOnObservation && isUnknownPresentFile(read, absolutePath, version)) {
            read.invalidate()
            continue
          }
          if (read.pending > 0) read.observations.set(absolutePath, version)
          if (read.files.has(absolutePath) && read.files.get(absolutePath) !== version) {
            read.files.set(absolutePath, version)
            read.invalidate()
          }
        }
      } catch {
        if (!watch.signal.aborted) setFollowFailed(true)
      }
    })()
    return () => { watch.abort() }
  }, [active, loadDirectory, service, sessionId, workspaceRoot])

  useEffect(() => {
    if (!previewActive || sessionId === undefined || selectedPath === undefined) return undefined
    const controller = new AbortController()
    // Keep dependency identities across retries of the same document, including
    // removed assets whose recreation can make a failed HTML pack usable again.
    const previous = previewRead.current
    const sameFile = previous?.sessionId === sessionId && previous.path === selectedPath
    const resuming = sameFile && previous.revision === previewRevision
    const read: PreviewRead = {
      controller, sessionId, path: selectedPath, revision: previewRevision,
      files: new Map(sameFile ? previous.files : undefined), observations: new Map(), pending: 0, retryOnObservation: false,
      ...sameFile && previous.htmlVersion !== undefined ? { htmlVersion: previous.htmlVersion } : {},
      invalidate: () => {
        controller.abort()
        setPreviewRevision(value => value + 1)
      },
    }
    previewRead.current = read
    setPreview(current => resuming && (current?.kind === 'text' || current?.kind === 'bytes') && current.path === selectedPath
      ? current : { kind: 'loading', path: selectedPath })
    const format = formatOf(selectedPath)
    void (async () => {
      if (format === 'html' || format === 'image' || format === 'pdf') {
        const result = await readPreviewFile(read, controller.signal, () => service.readAll(sessionId, selectedPath, controller.signal))
        if (format === 'html' && read.htmlVersion !== result.version) {
          read.files.clear()
          read.files.set(result.absolutePath, result.version)
          read.htmlVersion = result.version
        }
        return {
          kind: 'bytes' as const,
          path: selectedPath,
          format,
          absolutePath: result.absolutePath,
          version: result.version,
          data: bytesOf(result.data),
        }
      }
      const result = await readPreviewFile(read, controller.signal,
        () => service.read(sessionId, selectedPath, { offset: 1 }, controller.signal))
      return {
        kind: 'text' as const,
        path: selectedPath,
        format,
        absolutePath: result.absolutePath,
        version: result.version,
        text: result.text,
        lines: result.lines,
        eof: result.eof,
      }
    })().then(
      (result) => {
        if (controller.signal.aborted) return
        setPreview((current) => {
          if (resuming && current?.kind === result.kind && current.path === result.path
            && current.absolutePath === result.absolutePath && current.version === result.version) {
            if (current.kind === 'text') return current.loadingMore ? { ...current, loadingMore: false } : current
            if (current.format !== 'html') return current
          }
          return result
        })
      },
      () => { if (!controller.signal.aborted) setPreview({ kind: 'failed', path: selectedPath }) },
    )
    return () => {
      controller.abort()
    }
  }, [previewActive, previewRevision, selectedPath, service, sessionId])

  const toggleDirectory = (path: string): (void) => {
    const expanded = tree.expanded.includes(path)
    setTree(current => ({
      ...current,
      expanded: expanded ? current.expanded.filter(item => item !== path) : [...current.expanded, path],
    }))
    const signal = controller.current?.signal
    if (!expanded && signal !== undefined) loadDirectory(path, signal)
  }

  const reloadTree = (): (void) => {
    const signal = controller.current?.signal
    if (signal === undefined) return
    for (const path of tree.expanded) loadDirectory(path, signal)
  }

  const loadMore = (): (void) => {
    const current = preview as Extract<FilePreviewState, { kind: 'text' }>
    const activeSession = sessionId as SessionId
    const read = previewRead.current as PreviewRead
    const signal = read.controller.signal
    const version = current.version
    const path = current.path
    const revision = read.revision
    setPreview({ ...current, loadingMore: true, failure: false })
    const stillCurrent = (value: FilePreviewState | undefined): value is Extract<FilePreviewState, { kind: 'text' }> =>
      value?.kind === 'text' && value.path === path && value.version === version
      && previewRead.current?.revision === revision && !signal.aborted
    void service.read(activeSession, path, { offset: current.lines + 1 }, signal).then(
      (result) => {
        const displayed = previewVersion.current
        if (displayed !== undefined && result.version !== displayed
          && previewRead.current?.revision === revision && !signal.aborted) {
          setPreviewRevision(revisionValue => revisionValue + 1)
          return
        }
        setPreview(value => stillCurrent(value) ? {
          ...value,
          text: value.lines > 0 && result.lines > 0 ? `${value.text}\n${result.text}` : value.text + result.text,
          lines: value.lines + result.lines,
          eof: result.eof,
          absolutePath: result.absolutePath,
          loadingMore: false,
          failure: false,
        } : value)
      },
      () => {
        setPreview(value => stillCurrent(value) ? { ...value, loadingMore: false, failure: true } : value)
      },
    )
  }

  const readRelated = useCallback<ReadHtmlRelative>(async (reference, signal) => {
    const path = htmlRelativePath(reference)
    const read = previewRead.current as PreviewRead
    const activeSession = sessionId as SessionId
    const activePath = selectedPath as string
    const lifetime = AbortSignal.any([signal, read.controller.signal])
    lifetime.throwIfAborted()
    const result = await readPreviewFile(read, lifetime, () => service.readRelated(activeSession, activePath, path, lifetime))
    return bytesOf(result.data)
  }, [selectedPath, service, sessionId])

  const openDocument = (path: string): (void) => {
    setOpenPaths(current => current.includes(path) ? current : [...current, path])
    setSelectedPath(path)
    setPreviewRevision(value => value + 1)
  }

  const closeDocument = (path: string): (void) => {
    const index = openPaths.indexOf(path)
    const next = openPaths.filter(item => item !== path)
    setOpenPaths(next)
    if (next.length === 0) {
      restoreTreeFocus.current = true
      setTreeVisible(true)
    }
    if (selectedPath === path) setSelectedPath(next[Math.min(index, next.length - 1)])
  }

  const markdownLabels: MarkdownLabels = {
    code: { copyLabel: t('fileCopy'), copiedLabel: t('fileCopied') },
    footnotes: t('fileFootnotes'),
  }
  const current = preview?.path === selectedPath ? preview : undefined
  const hasOpenDocuments = openPaths.length > 0
  const showingInlinePreview = initialPath !== undefined || hasOpenDocuments
  const showTree = initialPath === undefined && (!hasOpenDocuments || treeVisible)
  const treePane = <div className={`${css.pane} ${showTree ? '' : css.hidden}`}>
    <SidebarPathBar path={workspaceRoot ?? t('noWorkspace')} className={css.pathBar} icon={<IconFolderOpenOutline16 size={14} />}>
      <button type="button" className={css.tool} aria-label={t('reloadFiles')} title={t('reloadFiles')}
        onClick={reloadTree}><IconRefreshOutline16 /></button>
    </SidebarPathBar>
    {followFailed && <p className={css.watchNote}>{t('fileFollowUnavailable')}</p>}
    <div className={css.filterControl}>
      <span className={css.filterIcon} aria-hidden="true"><IconSearchOutline16 size={14} /></span>
      <input ref={filterInput} className={css.filter} type="search" aria-label={t('filterFiles')} placeholder={t('filterFiles')}
        value={filter} onChange={(event) => { setFilter(event.currentTarget.value) }} />
    </div>
    {workspaceRoot === undefined
      ? <p className={css.status}>{t('noWorkspace')}</p>
      : <div className={css.treeBody}>
        <WorkspaceFileTreeRows
          root="."
          expanded={tree.expanded}
          levels={tree.levels}
          labels={{ loading: t('filesLoading'), empty: t('filesEmpty'), noFilterMatches: t('filesNoMatches'), truncated: t('filesTruncated'), other: t('filesOther') }}
          onToggle={toggleDirectory}
          onOpen={openDocument}
          onOpenInCenter={expand}
          deferPointerOpen={active && openPaths.length === 0 && expand !== undefined}
          activePath={selectedPath}
          filter={filter}
        />
      </div>}
  </div>
  const previewPane = <div className={`${css.pane} ${showingInlinePreview ? '' : css.hidden}`} data-workspace-file-preview>
    {initialPath !== undefined ? null : <div className={css.previewNav}>
      {hasOpenDocuments && <button type="button" className={`${css.tool} ${css.listToggle}`} onClick={() => { setTreeVisible(value => !value) }}
        aria-expanded={treeVisible} aria-label={treeVisible ? t('hideFileTree') : t('showFileTree')}
        title={treeVisible ? t('hideFileTree') : t('showFileTree')}>
        <IconPanelLeftOutline16 />
      </button>}
      {openPaths.length === 0 ? null : <div className={css.documents} role="tablist" aria-label={t('openDocuments')}>
        {openPaths.map((path) => {
          const name = path.slice(path.lastIndexOf('/') + 1)
          const selected = path === selectedPath
          return <div key={path} className={selected ? `${css.document} ${css.documentSelected}` : css.document}>
            <FileTypeIcon path={path} size={14} className={css.documentIcon} />
            <button type="button" role="tab" className={css.documentName} aria-selected={selected} title={path}
              onClick={() => { setSelectedPath(path) }}>{name}</button>
            <button type="button" className={css.documentClose} aria-label={t('closeDocument', { name })}
              onClick={() => { closeDocument(path) }}><IconCloseOutline16 size={12} /></button>
          </div>
        })}
      </div>}
    </div>}
    <SidebarPathBar path={selectedPath ?? t('filePreview')} className={css.pathBar}
      icon={selectedPath === undefined ? undefined : <FileTypeIcon path={selectedPath} size={14} />}>
      {selectedPath !== undefined && expand !== undefined && <button type="button" className={css.tool}
        aria-label={t('openInCenter')} title={t('openInCenter')} onClick={() => { expand(selectedPath) }}>
        <IconFullscreenOutline16 />
      </button>}
      {selectedPath !== undefined && <button type="button" className={css.tool} aria-label={t('reloadPreview')}
        title={t('reloadPreview')} onClick={() => { setPreviewRevision(value => value + 1) }}>
        <IconRefreshOutline16 />
      </button>}
    </SidebarPathBar>
    {followFailed && <p className={css.watchNote}>{t('fileFollowUnavailable')}</p>}
    {selectedPath === undefined
      ? <p className={css.status}>{t('chooseFile')}</p>
      : current === undefined || current.kind === 'loading'
        ? <p className={css.status}>{t('fileLoading')}</p>
        : current.kind === 'failed'
          ? <p className={css.status} role="alert">{t('fileUnavailable')}</p>
          : current.kind === 'bytes'
            ? current.format === 'html'
              ? <WorkspaceHtmlPreview data={current.data} readRelative={readRelated} labels={{
                loading: t('fileLoading'), failed: t('fileUnavailable'), frame: t('htmlPreview'),
              }} />
              : current.format === 'image'
                ? <WorkspaceImagePreview path={current.path} data={current.data} labels={{
                  loading: t('fileLoading'), failed: t('fileUnavailable'), unsupported: t('fileUnsupported'),
                  preview: name => t('imagePreview', { name }),
                }} />
                : <PdfPreview data={current.data} title={t('pdfPreview')} />
            : <div className={css.textPanel}>
              {current.format === 'markdown'
                ? <WorkspaceMarkdownPreview text={current.text} eof={current.eof} labels={markdownLabels} />
                : current.format === 'code'
                  ? <WorkspaceCodePreview path={current.path} text={current.text} eof={current.eof} wrap={false}
                    copyLabel={t('fileCopy')} copiedLabel={t('fileCopied')} />
                  : <pre className={css.plainText}>{current.text}</pre>}
              {!current.eof && <div className={css.more}>
                {current.failure && <span role="alert">{t('fileUnavailable')}</span>}
                <Button variant="ghost" size="sm" disabled={current.loadingMore} onClick={loadMore}>
                  {current.loadingMore ? t('fileLoading') : t('loadMore')}
                </Button>
              </div>}
            </div>}
    {selectedPath !== undefined && ask !== undefined && <div className={css.actions}>
      <Button icon={<IconChatOutline16 size={15} />} variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault() }}
        onClick={(event) => {
          const selection = window.getSelection()
          const pane = event.currentTarget.closest('[data-workspace-file-preview]')
          const text = pane?.contains(selection?.anchorNode ?? null) && pane.contains(selection?.focusNode ?? null)
            ? selection?.toString().slice(0, 8000).trim() : undefined
          ask(text ? `${selectedPath}\n\n${text}` : selectedPath)
        }}>{t('askSideChat')}</Button>
    </div>}
  </div>
  return <div className={`${css.panel} ${active ? '' : css.hidden}`}>
    {initialPath === undefined ? <NativeWorkspaceSplit left={previewPane} right={treePane} ratio={splitRatio}
      onRatioChange={onSplitRatioChange} label={t('resizeWorkspacePanes')} hint={t('resizeWorkspacePanesHint')}
      visible={!hasOpenDocuments ? 'right' : !treeVisible ? 'left' : 'both'} /> : previewPane}
  </div>
}
