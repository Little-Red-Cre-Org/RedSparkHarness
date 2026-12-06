/** Props-only rows for a lazily loaded Session workspace file tree. */
import { useEffect, useRef, type ReactNode } from 'react'
import clsx from 'clsx'
import type { WorkspaceDirectoryEntry } from '@redspark/rsh-api-workspace-files/native-types'
import { FileTypeIcon, classifyFileType } from './FileTypeIcon.tsx'
import { IconFolderClose16, IconFolderOpen16 } from './icons/index.tsx'
import css from './WorkspaceFileTreeRows.module.css'

/** One directory's display state. */
export type WorkspaceFileTreeLevel =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly code?: string; readonly message: string }
  | { readonly kind: 'ready'; readonly entries: readonly WorkspaceDirectoryEntry[]; readonly truncated: boolean }

/** Localized labels required by {@link WorkspaceFileTreeRows}. */
export interface WorkspaceFileTreeLabels {
  readonly loading: string
  readonly empty: string
  readonly truncated: string
  readonly other: string
  readonly noFilterMatches?: string
}

/** Props for the tree's Cordis-free row presentation. */
export interface WorkspaceFileTreeRowsProps {
  readonly root: string
  readonly expanded: readonly string[]
  readonly levels: Readonly<Record<string, WorkspaceFileTreeLevel | undefined>>
  readonly labels: WorkspaceFileTreeLabels
  readonly onToggle: (path: string) => void
  readonly onOpen: (path: string) => void
  readonly onOpenInCenter?: ((path: string) => void) | undefined
  readonly deferPointerOpen?: boolean
  readonly activePath?: string | undefined
  readonly filter?: string
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const FIRST_POINTER_CLICK_DELAY_MS = 450

function childPath(parent: string, name: string): string {
  return `${parent.replace(/[/\\]+$/u, '')}/${name}`
}

/**
 * Sort directories first and natural-sort names within each group.
 * @param entries - the listing in Host order.
 * @returns a sorted copy that preserves the input listing.
 */
export function orderWorkspaceFileEntries(entries: readonly WorkspaceDirectoryEntry[]): WorkspaceDirectoryEntry[] {
  return [...entries].sort((left, right) => {
    const group = Number(right.type === 'directory') - Number(left.type === 'directory')
    return group !== 0 ? group : byName.compare(left.name, right.name)
  })
}

function Entry({ parent, entry, props }: {
  readonly parent: string
  readonly entry: WorkspaceDirectoryEntry
  readonly props: WorkspaceFileTreeRowsProps
}): ReactNode {
  const pendingClick = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => {
    if (pendingClick.current !== undefined) clearTimeout(pendingClick.current)
  }, [props.deferPointerOpen])
  const path = childPath(parent, entry.name)
  if (entry.type === 'directory') {
    const expanded = props.expanded.includes(path)
    return <li className={css.item} data-files-entry="directory" data-files-path={path}>
      <button type="button" className={css.row} aria-expanded={expanded} onClick={() => { props.onToggle(path) }}>
        {expanded ? <IconFolderOpen16 className={css.icon} /> : <IconFolderClose16 className={css.icon} />}
        <span className={css.name}>{entry.name}</span>
      </button>
      {expanded && <ul className={css.level}><Level path={path} props={props} /></ul>}
    </li>
  }
  if (entry.type === 'file') {
    return <li className={css.item} data-files-entry="file" data-files-path={path}>
      <button type="button" className={clsx(css.row, props.activePath === path && css.fileActive)}
        onDoubleClick={() => {
          if (pendingClick.current !== undefined) clearTimeout(pendingClick.current)
          pendingClick.current = undefined
          props.onOpenInCenter?.(path)
        }}
        aria-current={props.activePath === path ? 'true' : undefined} onClick={(event) => {
          if (!props.deferPointerOpen || event.detail === 0) {
            props.onOpen(path)
            return
          }
          if (event.detail > 1) {
            if (pendingClick.current !== undefined) clearTimeout(pendingClick.current)
            pendingClick.current = undefined
            return
          }
          pendingClick.current = setTimeout(() => {
            pendingClick.current = undefined
            props.onOpen(path)
          }, FIRST_POINTER_CLICK_DELAY_MS)
        }}>
        <FileTypeIcon kind={classifyFileType(entry.name)} size={16} className={css.fileIcon} />
        <span className={css.name}>{entry.name}</span>
      </button>
    </li>
  }
  return <li className={css.item} data-files-entry="other" data-files-path={path}>
    <span className={clsx(css.row, css.other)} aria-disabled="true" title={props.labels.other}>
      <span className={css.name}>{entry.name}</span>
    </span>
  </li>
}

function Level({ path, props }: { readonly path: string; readonly props: WorkspaceFileTreeRowsProps }): ReactNode {
  const level = props.levels[path]
  if (level === undefined || level.kind === 'loading') {
    return <li className={css.note} data-files-row="loading">{props.labels.loading}</li>
  }
  if (level.kind === 'failed') {
    return <li className={css.note} data-files-row="failed" data-files-code={level.code}>{level.message}</li>
  }
  const entries = orderWorkspaceFileEntries(level.entries).filter((entry) => {
    const entryPath = childPath(path, entry.name)
    return entry.type === 'directory' || props.filter === undefined || props.filter === ''
      || entryPath.toLocaleLowerCase().includes(props.filter.toLocaleLowerCase())
  })
  return <>
    {entries.length === 0 && <li className={css.note} data-files-row="empty">
      {props.filter ? props.labels.noFilterMatches ?? props.labels.empty : props.labels.empty}
    </li>}
    {entries.map(entry => <Entry key={entry.name} parent={path} entry={entry} props={props} />)}
    {level.truncated && <li className={css.note} data-files-row="truncated">{props.labels.truncated}</li>}
  </>
}

function matchingAncestors(
  path: string,
  levels: WorkspaceFileTreeRowsProps['levels'],
  query: string,
  ancestors: Set<string>,
): boolean {
  const level = levels[path]
  if (level?.kind !== 'ready') return false
  let containsMatch = false
  for (const entry of level.entries) {
    const entryPath = childPath(path, entry.name)
    if (entry.type === 'directory') {
      if (matchingAncestors(entryPath, levels, query, ancestors)) {
        ancestors.add(entryPath)
        containsMatch = true
      }
    } else if (entry.type === 'file' && entryPath.toLocaleLowerCase().includes(query)) {
      containsMatch = true
    }
  }
  return containsMatch
}

/**
 * Render loaded directory rows; owners keep listing state and file actions.
 * @param props - path state, localized labels, and row actions.
 * @returns the tree rows for one directory.
 */
export function WorkspaceFileTreeRows(props: WorkspaceFileTreeRowsProps): ReactNode {
  const query = props.filter?.toLocaleLowerCase() ?? ''
  const autoExpanded = new Set<string>()
  if (query !== '') matchingAncestors(props.root, props.levels, query, autoExpanded)
  const renderProps = autoExpanded.size === 0 ? props : {
    ...props,
    expanded: [...props.expanded, ...[...autoExpanded].filter(path => !props.expanded.includes(path))],
  }
  return <ul className={css.level}><Level path={props.root} props={renderProps} /></ul>
}
