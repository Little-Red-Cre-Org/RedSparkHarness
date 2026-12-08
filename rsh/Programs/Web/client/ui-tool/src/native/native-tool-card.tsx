/** Pure Tool cards over authoritative raw calls, results and persisted metadata. */
import { en, zh } from '@redspark/rsh-client-ui-conversation/conversation-copy'
import { en as commonEn, zh as commonZh, formatLocaleTemplate } from '@redspark/rsh-client-locale/dictionary'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import { GenericToolCard, type GenericToolCardProps } from '../client/tool/toolviews/GenericToolCard.tsx'
import { BashCard } from '../client/tool/toolviews/bash-card.tsx'
import css from '../client/tool/ToolCallTree.module.css'
export type { ToolCallBlock, ToolResultNode, RunningToolCall } from '@redspark/rsh-client-ui-conversation/tool-records'
import type { ToolCallOwnerProps } from '../tool-renderer-types.ts'

/** Detached Tool record and locale; unavailable Host actions are omitted. */
export interface NativeToolCardProps extends Omit<ToolCallOwnerProps, 'callId' | 'openFile' | 'loadImage'>, Partial<Pick<ToolCallOwnerProps, 'callId' | 'openFile' | 'loadImage'>> {
  readonly locale: 'en' | 'zh'
  /** Renders the settled result's validated image references through the owning Session. */
  readonly renderImages?: GenericToolCardProps['renderImages']
}

/**
 * Render the same card models used by compatibility views without a plugin registry.
 * @param props - raw Tool record, Session workspace and explicit locale.
 * @returns localized card with only supplied action callbacks.
 */
export function NativeToolCard({ locale, ...props }: NativeToolCardProps) {
  const dictionary = locale === 'zh' ? zh : en
  const common = locale === 'zh' ? commonZh : commonEn
  const t: TranslateNS<'conversation'> = (key, params) => {
    const template = key in dictionary ? dictionary[key as keyof typeof dictionary] : common[key as keyof typeof common]
    return formatLocaleTemplate(template, params)
  }
  const { block } = props
  // The Bash card is the sole card that keeps its compatibility `data-sample`
  // marker, so the Native face exposes the shared `data-tool` contract here.
  return <div className={css.callRow} data-chat-call-id={block.callId}
    {...props.toolName === 'bash' ? { 'data-tool': 'bash' } : {}}>
    {props.toolName === 'bash'
      ? <BashCard toolName={props.toolName} block={block} cwd={props.cwd} inspect={props.inspect} t={t} />
      : <GenericToolCard {...props} t={t} />}
    {block.subCalls.length === 0 ? null : <div className={css.subCalls} data-subcalls>
      {block.subCalls.map(child => <NativeToolCard key={child.callId} {...props} locale={locale} callId={child.callId} block={child}
        toolName={'kind' in child ? child.call?.name ?? child.callId : child.name} />)}
    </div>}
  </div>
}
