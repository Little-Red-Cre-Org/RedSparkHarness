/** Filesystem search tools over the packaged ripgrep binary. */
export { Config, plugin } from './native.ts'
export { GLOB_MAX_RESULTS, GLOB_VCS_EXCLUDES, buildGlobCommand, formatGlobOutput, parseGlobArgs, sampleAcrossTopLevel } from './glob-core.ts'
export type { GlobInput, GlobSample, GlobToolCaps } from './glob-core.ts'
export {
  GREP_MAX_LINE_BYTES,
  GREP_MAX_MATCHES,
  buildGrepCommand,
  formatGrepMatches,
  formatGrepOutput,
  parseGrepArgs,
  parseGrepMatches,
} from './grep-core.ts'
export type { GrepInput, GrepToolCaps } from './grep-core.ts'
export {
  RAW_OUTPUT_MAX_BYTES,
  SEARCH_GRACE_MS,
  SEARCH_META_MAX_BYTES,
  SEARCH_STDERR_MAX_BYTES,
  SEARCH_TIMEOUT_MS,
  SearchError,
  previewLine,
  resolveRgPath,
  runRipgrep,
  toWorkdirRelative,
} from './ripgrep-core.ts'
export type { GrepMatch, RipgrepRun, SearchErrorCode } from './ripgrep-core.ts'
