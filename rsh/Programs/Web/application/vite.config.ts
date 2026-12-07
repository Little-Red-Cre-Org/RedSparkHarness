import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import type { Plugin, UserConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { clientBuildEnvironmentDefines } from '../../../Scripts/build/client-build-environment.ts'

const src = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url))
const STANDALONE_ERROR = 'rsh/Programs/Web/application is not a standalone application. '
  + 'Run `pnpm run build` and then `pnpm run start:desktop` from the repository root to start the Native Host and renderer.'

const CORDIS_BROWSER_PACKAGES = new Set([
  '@redspark/cordis', '@redspark/cordis-plugin-group', '@redspark/cordis-plugin-hmr',
  '@redspark/cordis-plugin-include', '@redspark/cordis-plugin-loader',
  '@redspark/cordis-plugin-logger-console', '@redspark/cordis-plugin-timer',
])
const CORDIS_VENDOR_SOURCE = /(?:^|\/)rsh\/Core\/vendor\/(?:cordis|group|hmr|include|loader|logger-console|timer)(?:\/|$)/i

/** Resolve a package name from Vite's module id, including pnpm's nested layout. */
function npmPackageOf(id: string): string | undefined {
  const normalized = id.replaceAll('\\', '/')
  const packagePath = normalized.includes('/node_modules/')
    ? normalized.split('/node_modules/').at(-1)
    : normalized.startsWith('@redspark/') ? normalized : undefined
  if (packagePath === undefined) return undefined
  const [first, second] = packagePath.split('/')
  if (first === undefined) return undefined
  if (first.startsWith('@')) return second === undefined ? undefined : `${first}/${second}`
  return first
}

/** Reject Cordis packages and vendored source from the default browser graph. */
function nativeBrowserGraphPlugin(): Plugin {
  return {
    name: 'dsh-native-browser-graph',
    buildEnd() {
      const forbidden = [...this.getModuleIds()].filter(id => {
        const normalized = id.replaceAll('\\', '/')
        return CORDIS_BROWSER_PACKAGES.has(npmPackageOf(id) ?? id) || CORDIS_VENDOR_SOURCE.test(normalized)
      })
      if (forbidden.length > 0) {
        throw new Error(`native browser graph contains Cordis modules: ${forbidden.join(', ')}`)
      }
    },
  }
}
const DEFAULT_CLIENT_TITLE = 'RedSpark Harness'

/** Escape build-time text before placing it in the HTML title element. */
function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Project the public build title into the initial HTML document. */
function clientDocumentTitle(): Plugin {
  const title = escapeHtmlText(process.env.RSH_CLIENT_TITLE ?? DEFAULT_CLIENT_TITLE)
  return {
    name: 'dsh-client-document-title',
    transformIndexHtml(html) {
      return html.replace('<title>RedSpark Harness</title>', `<title>${title}</title>`)
    },
  }
}

/** Fail before a Vite dev or preview server can expose a shell without its Host bootstrap. */
function rejectStandaloneServe(): Plugin {
  return {
    name: 'dsh-reject-standalone-web-serve',
    config(_config, env) {
      if (env.command === 'serve') {
        throw new Error(STANDALONE_ERROR)
      }
    },
  }
}

/** Exact npm package names assigned to the shared browser vendor chunk. */
const VENDOR_PACKAGES: ReadonlySet<string> = new Set([
  'katex', 'shiki', 'mdast-util-from-markdown', 'mdast-util-gfm', 'mdast-util-math',
  'micromark-core-commonmark', 'micromark-extension-gfm', 'micromark-extension-math',
  'micromark-factory-space', 'micromark-util-character', 'micromark-util-classify-character',
  'micromark-util-sanitize-uri', 'micromark-util-symbol', 'micromark-util-types',
])

/** Shiki grammars imported at startup; lazy grammars keep individual chunks. */
const BOOT_GRAMMAR_FILES = ['dist/typescript.mjs', 'dist/shellscript.mjs', 'dist/json.mjs'] as const
const FONT_EXTENSIONS = ['.woff2', '.woff', '.ttf'] as const
/** Build the Native Web browser application. @returns the Vite production configuration. */
export function createWebViteConfig(): UserConfig {
  return {
    root: src('.'),
    mode: 'native',
    base: './',
    plugins: [rejectStandaloneServe(), clientDocumentTitle(), react(), nativeBrowserGraphPlugin()],
    build: {
      outDir: src('./dist'),
      target: 'es2022',
      sourcemap: true,
      rollupOptions: {
        input: { index: src('./index.html') },
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames(chunk): string {
            if (chunk.name === 'index' || chunk.name === 'vendor') return 'assets/[name]-[hash].js'
            const isLangChunk = chunk.moduleIds.some(id => id.includes('/node_modules/@shikijs/langs/'))
            return isLangChunk ? 'assets/langs/[name]-[hash].js' : 'assets/[name]-[hash].js'
          },
          assetFileNames(asset): string {
            const fileName = asset.names[0] ?? ''
            const isFont = FONT_EXTENSIONS.some(ext => fileName.endsWith(ext))
            return isFont ? 'assets/fonts/[name]-[hash][extname]' : 'assets/[name]-[hash][extname]'
          },
          manualChunks(id: string): string | undefined {
            const pkg = npmPackageOf(id)
            if (pkg === undefined) return undefined
            if (pkg === '@shikijs/langs') {
              return BOOT_GRAMMAR_FILES.some(file => id.endsWith(`/${file}`)) ? 'vendor' : undefined
            }
            return VENDOR_PACKAGES.has(pkg) ? 'vendor' : undefined
          },
        },
      },
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
    },
    define: clientBuildEnvironmentDefines(process.env),
  }
}

export default defineConfig(createWebViteConfig)
