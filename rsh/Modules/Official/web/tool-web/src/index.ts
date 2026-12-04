/** Model-facing web tool defaults, output formatting and presentation helpers. */
export { presentSearchCall, presentSearchResult } from './search.ts'
export { WEB_SEARCH_MAX_QUERIES, WEB_SEARCH_MAX_RESULTS } from './search-core.ts'
export { formatSearchOutput, searchMetaFromValue, searchMetaFromResult } from './search-core.ts'
export type { WebSearchMeta } from './search-core.ts'
export { presentFetchCall, presentFetchResult } from './fetch.ts'
export { formatFetchOutput, parseFetchArgs, fetchMetaFromValue, fetchMetaFromResult } from './fetch-core.ts'
export type { WebFetchMeta } from './fetch-core.ts'
export { Config, DEFAULT_FETCH_MAX_OUTPUT_CHARS, DEFAULT_WEB_TOOL_TIMEOUT_MS } from './config.ts'
