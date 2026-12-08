import type { ReactNode } from 'react'
import {
  IconApiOutline14, IconBrowseOutline16, IconCodeOutline16, IconEditOutline16, IconSearchOutline16, IconSparkle16,
} from '@redspark/rsh-client-ui-primitives'
import type { ToolCallOwnerProps } from '../../../tool-renderer-types.ts'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import type { ImageAttachmentRef } from '@redspark/rsh-attachment/types'
import type {} from '@redspark/rsh-client-ui-conversation/conversation-copy'
import type {} from '@redspark/rsh-client-locale/dictionary'
import { readCardModel } from '../models/read-card-model.ts'
import { imageCardModel } from '../models/image-card-model.ts'
import { diffCardModel } from '../models/diff-card-model.ts'
import { searchCardModel } from '../models/search-card-model.ts'
import { terminalCardModel, terminalFailed } from '../models/terminal-card-model.ts'
import { webCardModel } from '../models/web-card-model.ts'
import { toolRowModel, type ToolRowVariant } from '../models/tool-call-model.ts'
import { ToolRow } from '../components/ToolRow.tsx'

/** Variant leading icons (figma table); all glyphs render at 14 inside the 16px leading box. */
const VARIANT_ICONS: Record<ToolRowVariant, ReactNode> = {
  search: <IconSearchOutline16 size={14} />,
  read: <IconBrowseOutline16 size={14} />,
  bash: <IconApiOutline14 size={14} />,
  write: <IconEditOutline16 size={14} />,
  edit: <IconEditOutline16 size={14} />,
  code: <IconCodeOutline16 size={14} />,
  others: <IconSparkle16 size={14} />,
}

/** Card props: the owner payload plus the render site's locale seat (plain prop). */
export interface GenericToolCardProps extends Omit<ToolCallOwnerProps, 'callId' | 'openFile' | 'loadImage'>, Partial<Pick<ToolCallOwnerProps, 'callId' | 'openFile' | 'loadImage'>> {
  t: TranslateNS<'conversation'>
  renderImages?: ((images: readonly { readonly attachment: ImageAttachmentRef }[]) => ReactNode) | undefined
}

export function GenericToolCard({ toolName, block, cwd, home, openFile, inspect, t, renderImages }: GenericToolCardProps) {
  const model = toolRowModel(toolName, block, cwd, home)
  const terminal = terminalCardModel(block, cwd)
  const read = readCardModel(block, cwd, home)
  const diff = diffCardModel(block)
  const search = searchCardModel(block)
  const web = webCardModel(block)
  // A failing exit status is the terminal card's own error signal (the call
  // itself settles isError:false), surfaced as the row's red state dot.
  const state = model.state === 'ok' && terminal !== null && terminalFailed(terminal)
    ? 'error'
    : model.state
  const singleFile = model.filePath !== undefined
  return (
    <ToolRow
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={VARIANT_ICONS[model.variant]}
      title={t(model.titleKey)}
      summary={model.summary}
      // Single-file tools never expose an args body — the path link is the only
      // args interaction. A card is not an args body: a read/write/edit row is
      // single-file AND carries a card, so the card expands under the path link.
      bodyRaw={singleFile ? null : model.bodyRaw}
      output={model.output}
      errorSummary={model.errorSummary}
      terminal={terminal}
      diff={diff}
      read={read}
      image={renderImages === undefined ? null : imageCardModel(block, cwd, home)}
      renderImages={renderImages}
      search={search}
      web={web}
      state={state}
      filePath={model.filePath}
      onOpenFile={singleFile ? openFile : undefined}
      inspect={inspect}
    />
  )
}
