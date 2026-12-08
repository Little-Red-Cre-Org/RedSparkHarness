// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { NativeToolCard } from '../src/tool-renderer.ts'
import type { RunningToolCall, ToolResultNode } from '@redspark/rsh-client-ui-conversation/tool-records'
import { AttachmentId } from '@redspark/rsh-attachment/brand'
import { SpillLocator } from '@redspark/rsh-spill/types'
import { formatSpillNotice } from '@redspark/rsh-spill-policy/notice'

const block: RunningToolCall = {
  callId: 'read-1', name: 'read', argsRaw: '{"file_path":"tool-card.txt"}',
  turn: 1, step: 1, time: 100, subCalls: [],
}

afterEach(cleanup)

function props(locale: 'en' | 'zh'): GenericToolCardProps {
  const row = NativeToolCard({ block, toolName: 'read', locale }) as ReactElement<{ children: [ReactElement<GenericToolCardProps>, unknown] }>
  return row.props.children[0].props
}

describe('NativeToolCard', () => {
  it('supplies feature and common translations for each locale', () => {
    const en = props('en').t
    const zh = props('zh').t
    expect(en('tool.title.read')).toBe('Read')
    expect(zh('tool.title.read')).toBe('读取')
    expect(en('unknown')).toBe('Unknown')
    expect(zh('unknown')).toBe('未知')
  })

  it('renders a nested Bash sub-call with its expandable terminal', () => {
    const bash: ToolResultNode = {
      kind: 'tool-result', seq: 11, time: 1_100, callId: 'run-1:bash',
      call: { name: 'bash', argsRaw: '{"command":"echo CODE_ROUND_OK","description":"Echo the marker"}' },
      callTime: 1_050, content: [{ type: 'text', text: 'CODE_ROUND_OK\n' }], isError: false, subCalls: [],
    }
    const parent: ToolResultNode = {
      kind: 'tool-result', seq: 12, time: 1_200, callId: 'run-1',
      call: { name: 'run_code', argsRaw: '{"description":"Run the program"}' },
      callTime: 1_000, content: [{ type: 'text', text: '{"ok":true}' }], isError: false, subCalls: [bash],
    }
    const { container } = render(<NativeToolCard block={parent} toolName="run_code" locale="en" cwd="/work" />)
    const row = container.querySelector('[data-subcalls] [data-sample="bash"]')
    expect(row).not.toBeNull()
    expect(row?.getAttribute('data-state')).toBe('ok')
    expect(row?.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(row!)
    expect(row?.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-terminal]')).not.toBeNull()
    expect(container.querySelector('[data-terminal]')?.textContent).toContain('CODE_ROUND_OK')
  })

  it('keeps the exit row and file name when a shell preview includes a file block', () => {
    const preview = 'head\n[exit code: 17]'
    const file = { type: 'file' as const, attachment: { attachmentId: AttachmentId('sha256:abcdef0123456789'), name: 'bash.txt', bytes: 47076 } }
    const bash: ToolResultNode = {
      kind: 'tool-result', seq: 21, time: 2_100, callId: 'bash-1',
      call: { name: 'bash', argsRaw: '{"command":"false","description":"Show the failure"}' },
      callTime: 2_000, content: [{ type: 'text', text: preview }, file], isError: false, subCalls: [],
    }
    const { container } = render(<NativeToolCard block={bash} toolName="bash" locale="en" cwd="/work" />)
    const row = container.querySelector('[data-sample="bash"]')
    expect(row?.getAttribute('data-state')).toBe('error')
    fireEvent.click(row!)
    expect(container.querySelector('[data-terminal]')?.textContent).toContain('17')
    expect(container.querySelector('[data-shell-file="bash.txt"]')?.textContent).toContain('bash.txt')
  })

  it('keeps spill disclosure when the preview text is paired with a file block', () => {
    const notice = formatSpillNotice({ kind: 'exact', count: 12 }, { locator: SpillLocator('/tmp/dsh-spill/bash.txt'), retrievalHint: 'Use read.' })
    const file = { type: 'file' as const, attachment: { attachmentId: AttachmentId('sha256:abcdef0123456789'), name: 'bash.txt', bytes: 20 } }
    const bash: ToolResultNode = {
      kind: 'tool-result', seq: 22, time: 2_200, callId: 'bash-2',
      call: { name: 'bash', argsRaw: '{"command":"printf long","description":"Spill the output"}' },
      callTime: 2_100, content: [{ type: 'text', text: `head\n\n${notice}` }, file], isError: false, subCalls: [],
    }
    const { container } = render(<NativeToolCard block={bash} toolName="bash" locale="en" cwd="/work" />)
    const row = container.querySelector('[data-sample="bash"]')
    expect(row?.getAttribute('data-state')).toBe('ok')
    fireEvent.click(row!)
    expect(container.querySelector('[data-terminal]')).toBeNull()
    expect(container.textContent).toContain('/tmp/dsh-spill/bash.txt')
    expect(container.textContent).toContain('bash.txt')
  })

  it('leaves a shell result with an unrelated non-text block off the terminal card', () => {
    const bash: ToolResultNode = {
      kind: 'tool-result', seq: 23, time: 2_300, callId: 'bash-3',
      call: { name: 'bash', argsRaw: '{"command":"echo ok","description":"Echo"}' },
      callTime: 2_200,
      content: [{ type: 'text', text: 'ok\n[exit code: 0]' }, { type: 'image', attachment: { attachmentId: AttachmentId('sha256:bbbbbbbbbbbbbbbb'), mediaType: 'image/png', bytes: 4, width: 1, height: 1 } }],
      isError: false, subCalls: [],
    }
    const { container } = render(<NativeToolCard block={bash} toolName="bash" locale="en" cwd="/work" />)
    const row = container.querySelector('[data-sample="bash"]')
    expect(row?.getAttribute('aria-expanded')).toBeNull()
    expect(container.querySelector('[data-terminal]')).toBeNull()
  })

  it('renders a settled window screenshot with its exact label and keeps the generic fallback for unsafe metadata', () => {
    const windowTitle = 'Calculator — fixture / 1'
    const attachment = { attachmentId: AttachmentId('sha256:fixture-screenshot'), mediaType: 'image/webp' as const,
      bytes: 20, width: 40, height: 30 }
    const result: ToolResultNode = {
      kind: 'tool-result', seq: 24, time: 2_400, callId: 'observe-1', callTime: 2_300,
      call: { name: 'computer_use_observe', argsRaw: '{"window":"reference","screenshot":true}' },
      content: [{ type: 'text', text: '{"screenshot":"attached"}' }, { type: 'image', attachment }],
      meta: { windowTitle }, isError: false, subCalls: [],
    }
    const renderCard = (block: ToolResultNode) =>
      <NativeToolCard block={block} toolName="computer_use_observe" locale="en"
        renderImages={images => images.map(({ attachment: image }) =>
          <img key={image.attachmentId} alt="Fixture screenshot" src={`/session-attachment/${image.attachmentId}`} />)} />
    const view = render(renderCard(result))
    fireEvent.click(view.getByRole('button', { expanded: false }))
    expect(view.getByText(windowTitle).textContent).toBe(windowTitle)
    expect(view.getByRole('img', { name: 'Fixture screenshot' }).getAttribute('src'))
      .toBe('/session-attachment/sha256:fixture-screenshot')

    for (const fallback of [{ ...result, isError: true }, { ...result, meta: undefined }]) {
      view.rerender(renderCard(fallback))
      expect(view.queryByRole('img')).toBeNull()
      expect(view.queryByText(windowTitle)).toBeNull()
    }
  })

})
