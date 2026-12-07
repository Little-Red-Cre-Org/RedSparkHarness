/**
 * Generate relationships among Native modules, events, tools, and Programs.
 * Enumerable facts come from source; hybrid graphs add manifests for policy the
 * source cannot infer, while curated graphs explain flow and ownership.
 * `--check` verifies the generated set.
 */

import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'
import {
  collectPackageGraph,
  escapeMermaidLabel as escLabel,
  graphNodeId as nodeId,
  type PackageGraphNode,
} from '../shared/package-graph.ts'
import { shippedNativeProfileComposition } from '../../Programs/CLI/src/native-profile-template.ts'

const root = resolve(import.meta.dirname, '..', '..', '..')
type Pkg = PackageGraphNode

interface GraphDoc {
  rel: string
  content: string
}

interface ServiceRole {
  key: string
  pkg: string
  title: string
  mode: 'core' | 'seam' | 'bundle'
  native?: true
  implementations?: string[]
  consumers?: string[]
  companions?: string[]
  note: string
}


const GROUP_ORDER = [
  'util',
  'attachment',
  'llm',
  'core',
  'goal',
  'experimental',
  'process',
  'bash',
  'pty',
  'sandbox',
  'e2b',
  'fs',
  'skill',
  'compact',
  'subagent',
  'tasks',
  'workflow',
  'web',
  'webhook',
  'spill',
  'todo',
  'plan',
  'hooks',
  'session-persistence',
  'session-query',
  'session-title',
  'telemetry',
  'storage',
  'workspace',
  'support',
  'acp',
  'ui',
]

const SERVICE_ROLES: ServiceRole[] = [
  {
    key: 'taskScheduler',
    native: true,
    pkg: 'task-scheduler',
    title: 'Persistent task management service',
    mode: 'core',
    note: 'Owns authenticated task creation, lifecycle changes, run history, and reminder acknowledgement.',
  },
  {
    key: 'attachments',
    native: true,
    pkg: 'attachment',
    title: 'Durable binary attachment storage',
    mode: 'seam',
    implementations: ['attachment-local'],
    consumers: ['tool-fs', 'llm-pi-ai', 'llm-deepseek'],
    note: 'The host commits accepted images before session events; provider adapters resolve authorized durable references into provider-native content.',
  },
  {
    key: 'model',
    native: true,
    pkg: 'native-model-execution',
    title: 'Selected model stream',
    mode: 'seam',
    implementations: ['llm-deepseek', 'llm-pi-ai'],
    consumers: ['native-headless', 'native-web-host', 'native-subagent'],
    note: 'Native profiles select a streaming Provider. The Native executor captures route metadata and dispatch from the same installation.',
  },
  {
    key: 'deepseekLlmApiExtensions',
    native: true,
    pkg: 'deepseek-llm-api-extensions',
    title: 'Official DeepSeek request extensions',
    mode: 'seam',
    implementations: ['session-log-deepseek', 'plugin-package-inventory-deepseek'],
    consumers: ['llm-deepseek'],
    note: 'Plugins prepare independent top-level fields; the official adapter merges them and commits their delivery state after HTTP acceptance.',
  },
  {
    key: 'tokenMeter',
    native: true,
    pkg: 'token-meter',
    title: 'Replay token measurement',
    mode: 'core',
    consumers: ['compaction-basic'],
    note: 'Owns isolated per-session replay folds; pressure consumers share immutable revisioned measurements.',
  },
  {
    key: 'toolResultPruner',
    native: true,
    pkg: 'compaction-tool-result-pruner',
    title: 'Model-free tool-result pruning',
    mode: 'core',
    consumers: ['compaction-basic'],
    note: 'Rewrites oversized current tool results through replayable single-node surface replacements before summary compaction.',
  },
  {
    key: 'settings',
    native: true,
    pkg: 'settings',
    title: 'User-settings seam',
    mode: 'seam',
    implementations: ['settings-file'],
    consumers: ['native-web-session-controller', 'llm-deepseek', 'llm-pi-ai'],
    note: 'Plugins register namespace schemas and resolve layered values; providers store the raw document. The LLM adapters register their entry config as the composition base under the user section; the Native Web Host serves redacted layered descriptors and writes the user layer.',
  },
  {
    key: 'credentials',
    native: true,
    pkg: 'credentials',
    title: 'Credential seam',
    mode: 'seam',
    implementations: ['credentials-local'],
    consumers: ['native-web-session-controller', 'llm-deepseek', 'llm-pi-ai'],
    note: 'Configuration carries references to secrets; providers own the values. Consumers resolve per operation, so a rotated credential reaches the very next request; the Native Web Host exposes value-free views and write-only storage.',
  },
  {
    key: 'authorization',
    native: true,
    pkg: 'authorization',
    title: 'Authorization flow registry',
    mode: 'seam',
    implementations: [],
    consumers: ['llm-pi-ai'],
    note: 'Flows are registered by the plugin that knows how to obtain one credential and keyed by the record they write; the seam owns the conversation and the one-attempt-per-key lifecycle, never the protocol.',
  },
  {
    key: 'sessionTelemetry',
    pkg: 'session-telemetry',
    title: 'Session telemetry seam',
    mode: 'seam',
    native: true,
    implementations: ['session-telemetry-otel'],
    consumers: [],
    note: 'The OpenTelemetry Provider accepts durable feedback prefixes and runs scoped redaction before SDK handoff.',
  },
  {
    key: 'storage',
    pkg: 'storage',
    title: 'Non-session storage hub',
    native: true,
    mode: 'seam',
    implementations: ['storage-json'],
    consumers: ['storage-domain'],
    note: 'Backends register side by side under names; data forms (domain first) mount on the hub and translate typed operations into opaque KV-unit primitives.',
  },
  {
    key: 'storageDomain',
    pkg: 'storage-domain',
    title: 'Domain data facility',
    native: true,
    mode: 'core',
    consumers: ['workspace'],
    note: 'Waits for every configured backend, then publishes the domain form as one lifecycle-bound service for typed durable state.',
  },
  {
    key: 'messageFeedback',
    native: true,
    pkg: 'message-feedback',
    title: 'Lifecycle-bound message feedback',
    mode: 'core',
    note: 'Owns per-assistant-message feedback in the canonical Session log, target validation, per-item compare-and-set, and the Native Session feedback routes. Feedback stays outside model history.',
  },
  {
    key: 'sessionFeedback',
    native: true,
    pkg: 'command-feedback',
    title: 'Session-level feedback recorder',
    mode: 'core',
    note: 'Records one Session-level remark with its category as a log-only feedback/record event on a live Session through the Native provider. The /feedback command uses the same owner and writer.',
  },
  {
    key: 'workspaceRegistry',
    pkg: 'workspace',
    title: 'Workspace entity registry',
    native: true,
    mode: 'core',
    consumers: [],
    note: 'Owns WorkspaceId-branded records over the domain facility; stable sessionIds accounts drive Host RPC and GUI projections.',
  },
  {
    key: 'sessionQuery',
    native: true,
    pkg: 'session-query',
    title: 'Session reads, traces, filters, and search',
    mode: 'seam',
    implementations: ['session-query-sqlite'],
    consumers: ['session-reference', 'tool-session-query'],
    note: 'The interface supplies exact reads, filters, and traces; its concrete backend adds full-text reconciliation, ranking, snippets, and cursor generations, while the model consumer owns workspace authority and cursor-free rendering.',
  },
  {
    key: 'fileReferences',
    native: true,
    pkg: 'file-reference',
    title: 'File reference discovery',
    mode: 'seam',
    implementations: ['native-file-reference-local'],
    consumers: [],
    note: 'The interface returns path-only completion candidates within an Agent cwd; providers own namespace access and ranking without reading file contents.',
  },
  {
    key: 'sessionReference',
    native: true,
    pkg: 'session-reference',
    title: 'Cross-session snapshot preparation',
    mode: 'core',
    note: 'Projects bounded current-surface conversation snapshots into durable untrusted message context; host adapters own mention syntax.',
  },
  {
    key: 'sessionTitles',
    native: true,
    pkg: 'session-title',
    title: 'Log-backed session titles',
    mode: 'seam',
    implementations: ['session-title-first-prompt-llm'],
    note: 'Owns the deterministic fallback, latest-title fold, and sole optional asynchronous provider registration.',
  },
  {
    key: 'userQuestions',
    native: true,
    pkg: 'user-questions',
    title: 'Human question/answer seam',
    mode: 'seam',
    consumers: ['tool-ask-user'],
    note: 'UI front ends provide the active human-answer provider; tool-ask-user pauses a tool call on the provider-neutral ask() promise.',
  },
  {
    key: 'planMode',
    native: true,
    pkg: 'plan-mode',
    title: 'Plan collaboration state',
    mode: 'core',
    note: 'Folds logged plan/mode state, flushes user selections at turn boundaries, renders deployment-owned guidance, registers /plan, and keeps the plan-exit schema stable across transitions.',
  },
  {
    key: 'agentPresets',
    native: true,
    pkg: 'agent-presets',
    title: 'Per-session agent composition',
    mode: 'core',
    note: 'Discovers trusted and writable preset folders. The selected standing composition supplies Session leases for an exact installation generation.',
  },
  {
    key: 'commands',
    native: true,
    pkg: 'commands',
    title: 'Human command registry',
    mode: 'core',
    note: 'Plugins register direct human commands without sending invocations to the model.',
  },
  {
    key: 'sessionProjectionCache',
    native: true,
    pkg: 'session-projection-cache',
    title: 'Persisted projection cache',
    mode: 'core',
    consumers: ['session-query', 'session-reference', 'subagent'],
    note: 'Durably checkpoints projection unit states per session (throttled + turn/end/detach mandatory points) and serves the cold-read ladder: cache row + persistence tail replay, so listings never load full logs.',
  },
  {
    key: 'skills',
    native: true,
    pkg: 'skill',
    title: 'Skill provider registry',
    mode: 'seam',
    implementations: ['skill-badge', 'skill-filesystem'],
    consumers: ['tool-skill'],
    note: 'Merges provider skill catalogs; tool-skill renders the session-prefix catalog and loads complete skill bodies.',
  },
  {
    key: 'goals',
    native: true,
    pkg: 'goal',
    title: 'Same-session goal domain',
    mode: 'core',
    note: 'Folds revisioned objective state from the session log and keeps live continuation activation process-local.',
  },
  {
    key: 'subprocess',
    native: true,
    pkg: 'subprocess',
    title: 'Subprocess seam',
    mode: 'seam',
    implementations: ['subprocess-local', 'subprocess-e2b'],
    consumers: ['bash-local', 'bash-sandbox', 'terminal-bash', 'lsp-stdio', 'acp-child', 'codex-app-server', 'subagent-claude-code'],
    note: 'The bash executors, the PTY shell backend, the LSP host, and the out-of-process ACP, Codex, and Claude Code subagent backends spawn through the Native subprocess Provider; the service owns process coordinates, tree/session lifetime, stdio dispositions, terminal mechanics, and kill escalation.',
  },
  {
    key: 'shell',
    native: true,
    pkg: 'shell',
    title: 'Bash executor seam',
    mode: 'seam',
    implementations: ['bash-local', 'bash-sandbox', 'pwsh-local', 'pwsh-sandbox'],
    consumers: ['tool-bash', 'tool-pwsh'],
    note: 'Sandboxed, remote, or PowerShell executors supply the shell operations consumed by the model-facing shell tools.',
  },
  {
    key: 'shellEnv',
    native: true,
    pkg: 'shell-env',
    title: 'Managed bash environment registry',
    mode: 'core',
    consumers: ['tool-bash', 'tool-pwsh'],
    note: 'Plugins declare effect-scoped RSH_* facts; each shell tool collects one trusted snapshot per execution and its executor rebuilds the namespace.',
  },
  {
    key: 'terminals',
    native: true,
    pkg: 'terminal',
    title: 'Persistent PTY session registry',
    mode: 'seam',
    implementations: ['terminal-bash'],
    consumers: ['tool-terminal', 'tool-bash-persistent', 'tool-pwsh-persistent'],
    note: 'The registry owns exact-Agent session identity and cleanup; backends own terminal mechanics, while tool-terminal exposes the owner-scoped model tools.',
  },
  {
    key: 'sandbox',
    native: true,
    pkg: 'sandbox',
    title: 'Process-sandbox seam',
    mode: 'seam',
    implementations: ['sandbox-local'],
    consumers: ['bash-sandbox', 'terminal-bash'],
    note: 'Consumers hand over the exact argv they are about to spawn; same-world backends wrap it under a per-call policy and report enforcement.',
  },
  {
    key: 'sandboxPolicy',
    native: true,
    pkg: 'native-sandbox-policy',
    title: 'Sandbox policy home',
    mode: 'core',
    implementations: [],
    consumers: ['bash-sandbox', 'fs-sandbox', 'terminal-bash'],
    note: 'The one home for the deployment default mode + workspace root; only the sandboxed executor and provider read the service (the tool layers use the pure `sandbox/mode` fold it also exports). Both enforcing families read it so bash and fs cannot confine to different roots.',
  },
  {
    key: 'approval',
    native: true,
    pkg: 'approval-definition',
    title: 'Approval seam',
    mode: 'seam',
    implementations: ['native-approval'],
    consumers: ['native-tools', 'native-headless'],
    note: 'The approval Provider dispatches ordered answerers for the exact Agent. Programs record the request and decision before dispatching the approved operation.',
  },
  {
    key: 'permissionPresets',
    native: true,
    pkg: 'permission-presets',
    title: 'Permission presets',
    mode: 'core',
    implementations: [],
    note: 'User-facing preset table (`workspace-write`/`danger-full-access`) bundling the sandbox-mode and approval-policy knobs; a switch writes one `permission/preset` event through to both knob events.',
  },
  {
    key: 'codeRuntime',
    native: true,
    pkg: 'code-runtime-definition',
    title: 'Code-execution seam',
    mode: 'seam',
    implementations: ['native-code-runtime', 'experimental-code-runtime-python'],
    consumers: ['tools'],
    note: 'Runs one model-written program against host-provided async bindings; backends differ by substrate and language (the tool registry consumes it for PTC mode).',
  },
  {
    key: 'fs',
    native: true,
    pkg: 'fs',
    title: 'Filesystem provider seam',
    mode: 'seam',
    implementations: ['fs-local', 'fs-sandbox', 'fs-e2b'],
    consumers: ['tool-fs'],
    companions: ['fs-observation-policy'],
    note: 'File tools execute scoped reads and guarded mutations through fs. The filesystem sandbox applies the Session policy. The observation policy supplies version and creation guards.',
  },
  {
    key: 'compaction',
    native: true,
    pkg: 'compaction',
    title: 'Compaction seam',
    mode: 'seam',
    implementations: ['compaction-basic'],
    consumers: ['command-compact'],
    note: 'The Provider compacts before step admission, recovers provider context overflow, and serves idle compaction requested by the human command.',
  },
  {
    key: 'subagents',
    native: true,
    pkg: 'native-subagent',
    title: 'Subagent provider and continuation service',
    mode: 'seam',
    implementations: ['acp-child', 'codex-app-server', 'subagent-claude-code', 'sdk-child'],
    consumers: ['tool-subagent', 'tool-subagent-control', 'tool-ralph'],
    note: 'Providers implement transports; the service also owns optional Activation-based continuation orchestration, tool-subagent selects one-shot or continuable delegation, tool-subagent-control delivers follow-ups, and tool-ralph requires one fresh structured-output route.',
  },
  {
    key: 'jobs',
    native: true,
    pkg: 'native-jobs',
    title: 'Background job registry',
    mode: 'seam',
    consumers: ['tool-bash', 'tool-pwsh', 'tool-terminal', 'native-subagent', 'native-tool-jobs', 'native-web-host'],
    note: 'The Native registry admits Agent-owned work and retains the output. Tools and Web read, list, wait on, or cancel the same records.',
  },
  {
    key: 'web',
    pkg: 'web',
    native: true,
    title: 'Web access provider registry',
    mode: 'seam',
    implementations: ['web-search-exa', 'web-search-perplexity', 'web-search-deepseek', 'web-fetch-http'],
    consumers: ['tool-web'],
    note: 'The Native web registry selects search and fetch providers. The tool-web package owns the model-facing schemas.',
  },
  {
    key: 'spillStore',
    native: true,
    pkg: 'spill',
    title: 'Spill storage seam',
    mode: 'seam',
    implementations: ['spill-local'],
    consumers: ['spill-policy'],
    note: 'The backend saves oversized tool text and returns a model-facing locator plus retrieval hint; spill-policy is the tools/post-execute consumer that decides when to spill.',
  },
  {
    key: 'workflow',
    native: true,
    pkg: 'workflow',
    title: 'Workflow script engine',
    mode: 'seam',
    implementations: ['workflow-worker-thread'],
    consumers: ['tool-workflow', 'tool-ralph'],
    note: 'Consumers select a visible execution Provider by name. The worker Provider delegates child work through the Native Subagent Definition.',
  },
  {
    key: 'webhookRules',
    native: true,
    pkg: 'webhook',
    title: 'Webhook rule runtime',
    mode: 'core',
    consumers: ['webhook-github'],
    note: 'Provider adapters dispatch authenticated deliveries; trusted plugins register independent process-local rules, and the runtime turns non-null results into ordinary Workspace-backed Sessions without delivery or completion state.',
  },
  {
    key: 'lsp',
    native: true,
    pkg: 'lsp',
    title: 'Language-server navigation seam',
    mode: 'seam',
    implementations: ['lsp-stdio'],
    consumers: ['tool-lsp'],
    note: 'Provider registration and selection plus normalized query execution over exactly four operations; the seam offers no protocol escape hatch, so a backend translates into the normalized request and result.',
  },
  { key: 'invariants', native: true, pkg: 'invariants', title: 'Package invariant registry', mode: 'core',
    note: 'Owns diagnostic registration and scoped subscriptions.' },
  { key: 'sessionPersistence', native: true, pkg: 'session-persistence-jsonl', title: 'Durable Session persistence', mode: 'seam',
    note: 'Owns JSONL Session handles, immutable generations, and write leases.' },
  { key: 'sessionProjections', native: true, pkg: 'session-projection', title: 'Session projections', mode: 'core',
    note: 'Folds committed events at an exact Session cut and publishes validated views.' },
  { key: 'promptSections', native: true, pkg: 'native-prompt', title: 'Prompt contributions', mode: 'core',
    note: 'Assembles model-facing prompt sections and request context.' },
  { key: 'tools', native: true, pkg: 'native-tools', title: 'Tool contributions', mode: 'core',
    note: 'Selects scoped tool declarations and applies execution policy.' },
  { key: 'agents', native: true, pkg: 'native-agent', title: 'Active Agent registry', mode: 'core',
    note: 'Owns live Agent identity and contribution lifetimes.' },
  { key: 'activeSessions', native: true, pkg: 'native-session-execution', title: 'Exact Session ownership', mode: 'core',
    note: 'Publishes the Agent and sole writer that own each active Session.' },
  { key: 'rootExecution', native: true, pkg: 'native-headless', title: 'Root Session executor', mode: 'core',
    note: 'Admits turns, idle transactions, and forks through the selected Program.' },
]

function generatedHeader(title: string): string[] {
  return [
    '<!-- Generated by rsh/Scripts/gen/gen-doc-graphs.ts - do not edit by hand.',
    '     Run `pnpm run gen-doc-graphs` to regenerate. -->',
    '',
    `# ${title}`,
    '',
  ]
}

function maintenanceFooter(source: string): string[] {
  return [`Maintenance mode: ${source}.`, '']
}

function graphIndexLink(rel: string): string {
  return linkFromDoc('rsh/Docs/graph-atlas.md', rel)
}

function linkFromDoc(docRel: string, targetRel: string): string {
  return relative(dirname(docRel), targetRel).replaceAll('\\', '/')
}

function repoLink(path: string, label: string, up = '..'): string {
  const target = path.startsWith('rsh/') ? path.slice('rsh/'.length) : path
  return `[${label}](${up}/${target})`
}

function sourceLink(source: string, up = '..'): string {
  return repoLink(source.split(':')[0] ?? source, `\`${source}\``, up)
}

function pkgLink(pkg: Pkg | undefined, fallback: string, up = '..'): string {
  return pkg ? repoLink(pkg.rel, `\`${pkg.short}\``, up) : `\`${fallback}\``
}

function pkgList(names: string[] | undefined, pkgsByShort: Map<string, Pkg>): string {
  if (!names || names.length === 0) return '-'
  return names.map(name => pkgLink(pkgsByShort.get(name), name)).join(', ')
}

function tableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, '<br>')
}

function assertServiceRolesComplete(packages: ReadonlyMap<string, Pkg>): void {
  const discovered = new Set<string>()
  for (const role of SERVICE_ROLES) {
    if (role.native !== true) continue
    const providers = [role.pkg, ...role.implementations ?? []]
    for (const name of providers) {
      const provider = packages.get(name)
      if (provider === undefined) throw new Error(`missing Native service package: ${name}`)
      const manifest = JSON.parse(readFileSync(resolve(root, provider.rel, 'package.json'), 'utf8')) as {
        dsh?: { native?: { provides?: readonly string[] } }
      }
      if (manifest.dsh?.native?.provides?.includes(role.key)) {
        discovered.add(role.key)
        break
      }
    }
  }
  const classified = new Set(SERVICE_ROLES.map(role => role.key))
  const missing = [...discovered].filter(key => !classified.has(key)).sort()
  const stale = [...classified].filter(key => !discovered.has(key)).sort()
  if (missing.length || stale.length) {
    throw new Error([
      missing.length ? `missing service role classification: ${missing.join(', ')}` : '',
      stale.length ? `stale service role classification: ${stale.join(', ')}` : '',
    ].filter(Boolean).join('; '))
  }
}

function renderCapabilitySeams(pkgs: Pkg[]): string {
  const pkgsByShort = new Map(pkgs.map(pkg => [pkg.short, pkg]))
  assertServiceRolesComplete(pkgsByShort)
  const maintenance = 'hybrid: service roles are checked against Native manifests and classified in `rsh/Scripts/gen/gen-doc-graphs.ts` with a completeness guard'
  const nodes = new Map<string, string>()
  const edges = new Set<string>()
  const companionEdges = new Set<string>()
  const addNode = (id: string, label: string): void => {
    if (!nodes.has(id)) nodes.set(id, `  ${id}["${escLabel(label)}"]`)
  }
  const addEdge = (from: string, to: string): void => { edges.add(`  ${from} --> ${to}`) }
  const lines = generatedHeader('Capability Seams And Core Services')
  lines.push(
    'A service can be a core spine service, a swappable capability seam, or a bundle/composition point. The graph shows the package that owns the service declaration, known implementation packages, and packages that consume the service directly.',
    '',
    '```mermaid',
    'flowchart LR',
  )
  for (const role of SERVICE_ROLES) {
    const svc = nodeId('svc', role.key)
    const owner = nodeId('pkg', role.pkg)
    addNode(owner, role.pkg)
    addNode(svc, `${role.native ? role.key : `ctx.${role.key}`}<br/>${role.title}`)
    addEdge(owner, svc)
    for (const impl of role.implementations ?? []) {
      addNode(nodeId('pkg', impl), impl)
      addEdge(nodeId('pkg', impl), svc)
    }
    for (const consumer of role.consumers ?? []) {
      addNode(nodeId('pkg', consumer), consumer)
      addEdge(svc, nodeId('pkg', consumer))
    }
    for (const companion of role.companions ?? []) {
      addNode(nodeId('pkg', companion), companion)
      companionEdges.add(`  ${svc} -. event gate .-> ${nodeId('pkg', companion)}`)
    }
  }
  lines.push(...nodes.values(), ...[...edges].sort(), ...[...companionEdges].sort())
  lines.push('```', '', '| Service key | Role | Owner | Implementations | Direct consumers | Companion plugins | Note |', '| --- | --- | --- | --- | --- | --- | --- |')
  for (const role of SERVICE_ROLES) {
    lines.push(`| \`${role.native ? role.key : `ctx.${role.key}`}\` | \`${role.mode}\` | ${pkgLink(pkgsByShort.get(role.pkg), role.pkg)} | ${pkgList(role.implementations, pkgsByShort)} | ${pkgList(role.consumers, pkgsByShort)} | ${pkgList(role.companions, pkgsByShort)} | ${tableCell(role.note)} |`)
  }
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

const NATIVE_WEB_EXAMPLE = {
  id: 'native_web',
  rel: 'rsh/Programs/CLI/composition.md',
  title: 'Native Web Composition',
  config: 'rsh/Programs/CLI/src/native-profile-template.ts',
  summary: 'The Host installations in the shipped native-web profile for Linux.',
}

function renderAppComposition(): string {
  const example = NATIVE_WEB_EXAMPLE
  const plugins = shippedNativeProfileComposition(root, 'native-web', 'linux').installations
  const maintenance = 'generated from the native-web Host profile template'
  const lines = generatedHeader(example.title)
  lines.push(
    example.summary,
    '',
    '```mermaid',
    'flowchart LR',
    `  cfg["${escLabel(example.config)}<br/>native-web"]`,
  )
  for (const plugin of plugins) {
    const pluginNode = nodeId(`plugin_${example.id}`, plugin.id)
    lines.push(`  ${pluginNode}["${escLabel(plugin.id)}<br/>${escLabel(plugin.plugin)}"]`)
    lines.push(`  cfg --> ${pluginNode}`)
  }
  lines.push(
    '```',
    '',
    '| Plugin id | Package / module |',
    '| --- | --- |',
    ...plugins.map(plugin => `| \`${plugin.id}\` | \`${plugin.plugin}\` |`),
    '',
    `Source config: [\`${example.config}\`](${linkFromDoc(example.rel, example.config)}).`,
  )
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

interface EventDeclaration {
  readonly name: string
  readonly mode: string
  readonly source: string
}

/**
 * Read each production Native event declaration and its literal dispatch mode.
 * @param projectRoot - checked-out repository containing Native packages.
 * @returns event declarations sorted by event name.
 */
export function collectNativeEventDeclarations(projectRoot: string): EventDeclaration[] {
  const declarations = new Map<string, EventDeclaration>()
  for (const rel of globSync('rsh/**/src/**/*.ts', { cwd: projectRoot, exclude: ['**/node_modules/**', '**/lib/**'] })) {
    const source = ts.createSourceFile(rel, readFileSync(resolve(projectRoot, rel), 'utf8'),
      ts.ScriptTarget.Latest, true)
    for (const statement of source.statements) {
      if (!ts.isModuleDeclaration(statement) || !ts.isStringLiteral(statement.name)
        || statement.name.text !== '@redspark/rsh-native-runtime' || statement.body === undefined
        || !ts.isModuleBlock(statement.body)) continue
      for (const declaration of statement.body.statements) {
        if (!ts.isInterfaceDeclaration(declaration) || declaration.name.text !== 'NativeEvents') continue
        for (const member of declaration.members) {
          if (!ts.isPropertySignature(member) || !ts.isStringLiteral(member.name)
            || member.type === undefined || !ts.isTypeLiteralNode(member.type)) continue
          const mode = member.type.members.find(property => ts.isPropertySignature(property)
            && property.name.getText(source) === 'mode')
          if (mode === undefined || !ts.isPropertySignature(mode) || mode.type === undefined
            || !ts.isLiteralTypeNode(mode.type) || !ts.isStringLiteral(mode.type.literal)) {
            throw new Error(`${rel}: Native event ${member.name.text} must declare a literal dispatch mode`)
          }
          if (declarations.has(member.name.text)) throw new Error(`${rel}: duplicate Native event ${member.name.text}`)
          const row = source.getLineAndCharacterOfPosition(member.getStart(source)).line + 1
          declarations.set(member.name.text, { name: member.name.text, mode: mode.type.literal.text, source: `${rel}:${row}` })
        }
      }
    }
  }
  return [...declarations.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function renderEventRelations(): string {
  return [
    ...generatedHeader('Native Runtime Events'),
    'Native events coordinate live Host plugins. See the [persistence catalog](persistence-catalog.md) for durable Session events.',
    '',
    '| Event | Mode | Declaration |',
    '| --- | --- | --- |',
    ...collectNativeEventDeclarations(root).map(event => `| \`${event.name}\` | \`${event.mode}\` | ${sourceLink(event.source, '../..')} |`),
    '',
    ...maintenanceFooter('generated from NativeEvents declarations'),
  ].join('\n')
}

function renderLifecycle(): string {
  return [
    ...generatedHeader('Agent Turn And Step Lifecycle'),
    'The selected [Program](architecture.md#turn-flow) owns Agent execution and the Session writer.',
    '',
    '```mermaid',
    'sequenceDiagram',
    '  participant User',
    '  participant Program',
    '  participant Session',
    '  participant Model',
    '  participant Tools',
    '  User->>Program: Submit input',
    '  Program->>Session: Admit input and open turn',
    '  loop Each admitted model step',
    '    Program->>Session: Persist request context',
    '    Program->>Model: Dispatch derived request',
    '    Model-->>Program: Stream response',
    '    Program->>Session: Record assistant message or failed attempt',
    '    opt Model requested a tool',
    '      Program->>Session: Persist tool call',
    '      Program->>Tools: Execute admitted call',
    '      Program->>Session: Persist tool result',
    '    end',
    '  end',
    '  Program->>Session: Persist turn settlement',
    '  Program-->>User: Return result',
    '```',
    '',
    ...maintenanceFooter('curated Native turn and durability sequence'),
  ].join('\n')
}

function renderToolPipeline(): string {
  return [
    ...generatedHeader('Tool Execution Pipeline'),
    'The [Native tool registry](../Engine/core/native-tools/README.md) owns contribution lookup, call admission, and scoped execution policy.',
    '',
    '```mermaid',
    'flowchart TD',
    '  call["Model requests tool"] --> logged["Program persists tool/call"]',
    '  logged --> admission["Registry validates arguments and resolves policy"]',
    '  admission -->|accepted| execute["Execute selected tool"]',
    '  admission -->|denied| result["Return tool outcome"]',
    '  execute --> result',
    '  result --> durable["Program persists tool/result"]',
    '  durable --> observers["Notify result observers"]',
    '```',
    '',
    ...maintenanceFooter('curated Native execution and result ownership'),
  ].join('\n')
}

function renderDocs(): GraphDoc[] {
  const pkgs = collectPackageGraph(root, GROUP_ORDER, 'gen-doc-graphs')
  const docs: GraphDoc[] = [
    { rel: 'rsh/Docs/capability-seams.md', content: renderCapabilitySeams(pkgs) },
    { rel: NATIVE_WEB_EXAMPLE.rel, content: renderAppComposition() },
    { rel: 'rsh/Docs/generated/event-producer-consumer.md', content: renderEventRelations() },
    { rel: 'rsh/Docs/agent-lifecycle.md', content: renderLifecycle() },
    { rel: 'rsh/Docs/tool-execution-pipeline.md', content: renderToolPipeline() },
  ]
  docs.unshift({ rel: 'rsh/Docs/graph-atlas.md', content: renderIndex(docs) })
  return docs
}

function renderIndex(docs: GraphDoc[]): string {
  const labels: Record<string, string> = {
    'rsh/Docs/capability-seams.md': 'capability seams and core services',
    'rsh/Programs/CLI/composition.md': 'Native Web composition',
    'rsh/Docs/generated/event-producer-consumer.md': 'Native runtime events',
    'rsh/Docs/agent-lifecycle.md': 'agent turn and step lifecycle',
    'rsh/Docs/tool-execution-pipeline.md': 'tool execution pipeline',
  }
  const modes: Record<string, string> = {
    'rsh/Docs/capability-seams.md': 'hybrid generated',
    'rsh/Programs/CLI/composition.md': 'generated',
    'rsh/Docs/generated/event-producer-consumer.md': 'hybrid generated',
    'rsh/Docs/agent-lifecycle.md': 'curated',
    'rsh/Docs/tool-execution-pipeline.md': 'curated',
  }
  const rows = [
    '| [module dependency graph](generated/module-graph.md) | `generated` |',
    '| [tool schema catalog and package map](generated/tool-catalog.md) | `generated` |',
    ...docs.map((doc) => {
      const link = graphIndexLink(doc.rel)
      return `| [${labels[doc.rel] ?? link}](${link}) | \`${modes[doc.rel] ?? 'generated'}\` |`
    }),
  ]
  const maintenance = 'mixed: each linked page declares generated, hybrid, or curated mode'
  return [
    ...generatedHeader('Documentation Graph Index'),
    'These diagrams show relationships that the generated catalogs do not. Use them to find package relationships, capability seams, event flow, model-facing tools, app composition, and runtime lifecycle paths. The [subsystem references](subsystems/core.md) and [tool catalog](generated/tool-catalog.md) describe the related interfaces.',
    '',
    'The process decision behind this index is recorded in [the documentation graph Agent Note](../../.agents/notes/archived/process/2026-07-03-documentation-graph-atlas.md).',
    '',
    '| Graph | Mode |',
    '| --- | --- |',
    ...rows,
    '',
    'Regenerate with `pnpm run gen-doc-graphs`; verify freshness with `pnpm run verify-doc-graphs`.',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function main(): void {
  const docs = renderDocs()
  if (process.argv.includes('--check')) {
    const stale: string[] = []
    for (const doc of docs) {
      const abs = resolve(root, doc.rel)
      const committed = existsSync(abs) ? readFileSync(abs, 'utf8') : null
      if (committed !== doc.content) stale.push(doc.rel)
    }
    if (stale.length === 0) {
      console.log(`gen-doc-graphs: ${docs.length} graph doc(s) are up to date.`)
      return
    }
    console.error(`gen-doc-graphs: stale graph doc(s): ${stale.join(', ')}. Run \`pnpm run gen-doc-graphs\` and commit the result.`)
    process.exit(1)
  }

  for (const doc of docs) {
    mkdirSync(dirname(resolve(root, doc.rel)), { recursive: true })
    writeFileSync(resolve(root, doc.rel), doc.content)
  }
  console.log(`gen-doc-graphs: wrote ${docs.length} graph doc(s).`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main()
}
