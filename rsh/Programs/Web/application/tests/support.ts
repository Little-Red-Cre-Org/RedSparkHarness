// Browser test helpers for locale, Native workspace selection, and failure evidence.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'

export const REPO_ROOT = fileURLToPath(new URL('../../../../..', import.meta.url))

/**
 * Browser language a page must advertise to boot into the product's Chinese
 * surface: with no stored preference the client derives its initial locale
 * from the browser, and Playwright's default browser asks for English.
 */
export const ZH_BROWSER_LOCALE = 'zh-CN'

/**
 * Open the standard browser-test page advertising English before client boot.
 * This keeps role locators and goldens deterministic while leaving the Host
 * settings document free to override the provisional browser-derived locale;
 * scenarios asserting the Chinese surface advertise
 * {@link ZH_BROWSER_LOCALE} instead. The context uses Asia/Shanghai to preserve
 * the recorded Web user-source timezone independently of the host timezone.
 * @param browser - Playwright browser owning the page.
 * @param height - Viewport height; width is fixed to the lane baseline.
 * @returns the initialized page.
 */
export async function newEnglishPage(browser: Browser, height = 1000): Promise<Page> {
  return await browser.newPage({ viewport: { width: 1680, height }, locale: 'en-US', timezoneId: 'Asia/Shanghai' })
}

/**
 * Expand the Turn-process group containing one possibly hidden descendant.
 * @param page - page containing the Chat view.
 * @param target - descendant whose owning Turn process should open.
 */
export async function expandOwningTurnProcess(page: Page, target: Locator): Promise<void> {
  const turn = await target.evaluate(element => element.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
  if (turn === undefined || await target.isVisible()) return
  const control = page.locator(`[data-turn-process="${turn}"]`)
  await control.waitFor({ state: 'visible', timeout: 10_000 })
  if (await control.getAttribute('aria-expanded') !== 'true') await control.click()
}

/**
 * Adopt an existing directory as the Native page's first workspace.
 * The sidebar New Session action returns without creating a session while no
 * workspace is connected; the header button opens the directory dialog, and
 * adopting the path selects the connected session. Resolves after the Message
 * composer enables.
 * @param page - the page under test.
 * @param path - existing absolute directory already admitted by the Host allowed roots.
 * @param locale - the page's Native locale; defaults to the English button names.
 */
export async function connectNativeWorkspace(page: Page, path: string, locale: 'en' | 'zh' = 'en'): Promise<void> {
  const copy = locale === 'zh'
    ? { add: '新建工作区', title: '选择工作区目录', edit: '编辑路径', open: '打开', message: '消息' }
    : { add: 'New workspace', title: 'Select Workspace Directory', edit: 'Edit path', open: 'Open', message: 'Message' }
  const add = page.locator('[data-slot="sidebar"]').getByRole('button', { name: copy.add, exact: true })
  await add.waitFor({ timeout: 15_000 })
  await page.waitForFunction((label) => {
    const button = document.querySelector<HTMLButtonElement>(`[data-slot="sidebar"] button[aria-label="${label}"]`)
    return button !== null && !button.disabled
  }, copy.add)
  await add.click()
  const dialog = page.getByRole('dialog', { name: copy.title })
  await dialog.waitFor({ timeout: 10_000 })
  await dialog.getByRole('button', { name: copy.edit, exact: true }).click()
  const pathInput = dialog.locator(`input[aria-label="${copy.edit}"]`)
  await pathInput.fill(path)
  // The dialog does not always hold focus, so the page keyboard can miss this input.
  await pathInput.press('Enter')
  await dialog.getByRole('button', { name: copy.open, exact: true }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 })
  await page.waitForFunction((label) => {
    const editor = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)
    return editor !== null && !editor.disabled
  }, copy.message)
}

/** Failure evidence goes to the gitignored .artifacts/ (repo convention). */
export async function saveFailureShot(page: Page, name: string): Promise<void> {
  const dir = join(REPO_ROOT, '.artifacts')
  mkdirSync(dir, { recursive: true })
  try {
    await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true })
  } catch {
    // Best-effort evidence: a dead page/browser at failure time must not mask the real assertion error.
  }
}
