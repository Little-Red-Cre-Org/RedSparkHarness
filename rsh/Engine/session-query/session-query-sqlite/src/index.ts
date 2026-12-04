/** Native SQLite query Provider and reusable search index. */
export { plugin, resolveNativeSessionQuerySqliteConfig } from './native.ts'
export {
  SESSION_QUERY_SQLITE_APPLICATION_ID, SESSION_QUERY_SQLITE_SCHEMA_VERSION,
  SESSION_QUERY_SQLITE_DEFAULT_LIMIT, SESSION_QUERY_SQLITE_MAX_LIMIT, SESSION_QUERY_SQLITE_SNIPPET_CHARS,
  resolveSessionQuerySqliteConfig, SqliteSessionQueryCore,
} from './core.ts'
export type { Config, JournalMode, OpenAt, ResolvedSessionQuerySqliteConfig, SessionQuerySqliteConfig } from './core.ts'
