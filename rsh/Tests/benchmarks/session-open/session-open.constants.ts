/** Stable identity and released storage location for the Session-opening workload. */

import { tmpdir } from 'node:os'
import { realpathSync } from 'node:fs'

/** Session id encoded in the fixture and used for every measured open. */
export const SYNTHETIC_SESSION_ID = 'bench-session'
/** Stable logical working directory encoded in the fixture header. */
export const SYNTHETIC_SESSION_CWD = realpathSync(tmpdir())
/** Canonical released-v0 Zstandard generation filename. */
export const SYNTHETIC_V0_FILENAME = 'session.jsonl.zstd'
