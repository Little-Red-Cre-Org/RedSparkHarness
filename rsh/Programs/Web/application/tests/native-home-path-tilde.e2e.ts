/** Native sidebar shortens the displayed Workspace path and copies the complete path. */
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { relative } from 'node:path'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

it.skipIf(process.platform === 'win32')('shows a home-relative Workspace path and copies the absolute path', async () => {
  const home = realpathSync(tmpdir())
  const scaffold = await launchNativeWeb({ drop: ['pi-ai'], env: { HOME: home } })
  try {
    const { page } = scaffold
    const workspaceCwd = realpathSync(scaffold.workspaceCwd)
    await connectNativeWorkspace(page, workspaceCwd)
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (text) => {
        document.body.dataset.copiedWorkspacePath = text
      }
    })
    const tree = page.getByRole('tree', { name: 'Workspaces', exact: true })
    const project = tree.locator('[role="treeitem"][aria-expanded]').filter({ hasText: 'proj' }).first()
    await project.hover()
    await page.getByText(`~/${relative(home, workspaceCwd)}`, { exact: true }).waitFor()
    await page.getByRole('button', { name: `Copy: ${workspaceCwd}`, exact: true }).click()
    await expect.poll(() => page.locator('body').getAttribute('data-copied-workspace-path')).toBe(workspaceCwd)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
})
