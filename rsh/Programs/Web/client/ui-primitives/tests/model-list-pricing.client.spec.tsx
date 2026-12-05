// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelListEditor, type ModelDraft } from '../src/models-settings/ModelListEditor.tsx'
import type { ModelDiscoveryEntry } from '../src/models-settings/types.ts'

afterEach(cleanup)

it('adopts quotes for selected models without replacing other model settings', async () => {
  const previous = { input: 1, output: 3, cacheWrite: 5 }
  const tuned = { id: 'tuned', name: 'My label', contextWindow: 180_000, input: ['text'], tokenPrices: previous }
  const omitted = { id: 'unquoted', tokenPrices: previous }
  const firstQuote = { id: 'first-quote', maxTokens: 4_000 }
  const fresh = { id: 'new' }
  const replacement = { input: 2, output: 10, cacheRead: 0 }
  const discovered: ModelDiscoveryEntry[] = [
    { id: tuned.id, name: 'Server label', contextWindow: 70_000, tokenPrices: replacement },
    { id: omitted.id },
    { id: firstQuote.id, tokenPrices: replacement },
    { id: fresh.id, tokenPrices: replacement },
  ]
  const changed = vi.fn<(next: readonly ModelDraft[]) => void>()
  function Editor() {
    const [models, setModels] = useState<readonly ModelDraft[]>([tuned, omitted, firstQuote])
    return <ModelListEditor models={models} onChange={(next) => { setModels(next); changed(next) }}
      operations={{ discoverModels: async () => ({ kind: 'found', models: discovered }) }}
      probe={{ settingsNs: 'llm-pi-ai', baseURL: 'https://example.test/v1' }} t={key => key} disabled={false} />
  }

  render(<Editor />)
  fireEvent.click(screen.getByRole('button', { name: 'fetchModels' }))
  const picker = within(await screen.findByRole('dialog', { name: 'fetchTitle' }))
  const priced = picker.getByRole('checkbox', { name: 'tuned', description: 'fetchHasPrices' })
  expect(priced).toHaveProperty('checked', false)
  expect(picker.getByRole('checkbox', { name: 'first-quote' })).toHaveProperty('checked', true)
  fireEvent.click(priced)
  fireEvent.click(picker.getByRole('checkbox', { name: 'unquoted' }))
  fireEvent.click(picker.getByRole('button', { name: 'fetchApply' }))
  expect(changed).toHaveBeenLastCalledWith([
    { ...tuned, tokenPrices: replacement },
    omitted,
    { ...firstQuote, tokenPrices: replacement },
    { ...fresh, tokenPrices: replacement },
  ])

  fireEvent.change(screen.getByRole('textbox', { name: 'modelId 1' }), { target: { value: 'different-model' } })
  expect(changed.mock.lastCall?.[0][0]).toEqual({ id: 'different-model', name: 'My label', contextWindow: 180_000, input: ['text'] })
})
