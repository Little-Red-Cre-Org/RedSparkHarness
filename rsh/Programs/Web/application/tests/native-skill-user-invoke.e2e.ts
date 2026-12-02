/** A direct skill gesture injects the model-hidden skill into a Native turn. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const name = 'user-invoke-demo'
const gesture = `/${name} check the fixture`
const instructions = 'Use the fixture acknowledgement.'
const reply = 'USER_INVOKE_REPLY'

it('renders an explicit invocation, its instructions, and the reply after reload', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-user-skill-'))
  try {
    const script = join(directory, 'replay.json')
    await writeFile(script, JSON.stringify([{ kind: 'chunks', chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: reply },
      { type: 'block-end', index: 0, block: { type: 'text', text: reply } },
      { type: 'finish', reason: { kind: 'stop' } },
    ] }] satisfies ReplayEntry[]))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      replay: { file: script, overrideFile: script },
      workspaceFiles: {
        [`.agents/skills/${name}/SKILL.md`]: [
          '---', `name: ${name}`, 'description: Exercise explicit Native skill invocation.',
          'disable-model-invocation: true', '---', '', instructions, '',
        ].join('\n'),
      },
    })
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(gesture)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      const records = page.getByLabel('Session records')
      await records.getByText(reply, { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
      const session = page.getByRole('treeitem', { name: new RegExp(name, 'u') })
      await session.waitFor()
      await page.reload()
      await session.click()
      await records.getByText(reply, { exact: true }).waitFor()
      await records.getByText(gesture, { exact: true }).first().waitFor()
      const context = records.getByRole('button', { name: new RegExp(name, 'u') })
      await context.click()
      await records.getByText(instructions, { exact: false }).waitFor()
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
