/** Codex legal files that the Python SEA must pack beside the turn controller. */
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Staged path of the headless package's Apache-2.0 license. */
export const CODEX_SEA_LICENSE = 'node_modules/@redspark/rsh-native-headless/native/LICENSE'

/** Staged path of the headless package's upstream notice. */
export const CODEX_SEA_NOTICE = 'node_modules/@redspark/rsh-native-headless/native/NOTICE'

/** Crate file that owns the license text. */
export const CODEX_CRATE_LICENSE = 'rsh/Engine/core/native-headless/rust-turn-control/LICENSE'

/** Crate file that owns the notice text. */
export const CODEX_CRATE_NOTICE = 'rsh/Engine/core/native-headless/rust-turn-control/NOTICE'

const PAIRS = [
  [CODEX_SEA_LICENSE, CODEX_CRATE_LICENSE],
  [CODEX_SEA_NOTICE, CODEX_CRATE_NOTICE],
] as const

/**
 * Copy the crate legal files into the staged headless package and require byte equality.
 * `--skip-build` still runs this after deploy and before pkg.
 * @param staging - deployed runtime closure.
 * @param repositoryRoot - checkout that contains the crate files.
 */
export async function stageCodexLegalAssets(staging: string, repositoryRoot: string): Promise<void> {
  const packageManifest = join(staging, 'node_modules/@redspark/rsh-native-headless/package.json')
  await readFile(packageManifest).catch((error: unknown) => {
    throw new Error(`build-exe-for-python-sdk: staged headless package is missing at ${packageManifest}`, { cause: error })
  })
  for (const [asset, source] of PAIRS) {
    const sourcePath = join(repositoryRoot, source)
    const stagedPath = join(staging, asset)
    await mkdir(dirname(stagedPath), { recursive: true })
    await copyFile(sourcePath, stagedPath)
  }
  await assertStagedCodexLegalAssets(staging, repositoryRoot)
}

/**
 * Require the staged Codex legal files to match the crate bytes.
 * @param staging - deployed runtime closure.
 * @param repositoryRoot - checkout that contains the crate files.
 */
export async function assertStagedCodexLegalAssets(staging: string, repositoryRoot: string): Promise<void> {
  for (const [asset, source] of PAIRS) {
    const stagedPath = join(staging, asset)
    const sourcePath = join(repositoryRoot, source)
    const staged = await readFile(stagedPath).catch((error: unknown) => {
      throw new Error(`build-exe-for-python-sdk: missing staged Codex legal file ${stagedPath}`, { cause: error })
    })
    const expected = await readFile(sourcePath).catch((error: unknown) => {
      throw new Error(`build-exe-for-python-sdk: missing crate legal file ${sourcePath}`, { cause: error })
    })
    if (!staged.equals(expected)) {
      throw new Error(`build-exe-for-python-sdk: ${stagedPath} does not match ${sourcePath}`)
    }
  }
}
