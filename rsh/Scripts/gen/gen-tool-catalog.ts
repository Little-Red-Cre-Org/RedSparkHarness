/**
 * Generate `rsh/Docs/generated/tool-catalog.md` from schemas collected by booting each tool
 * plugin. Runtime registration is the source of truth for computed schemas;
 * the manifest is checked against every on-disk `tool-*` package. `--check`
 * verifies the committed artifact. The original decision is recorded in
 * `.agents/notes/archived/process/2026-07-02-tool-schema-catalog.md`.
 */

import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import {
  NativeHost, NativeScope, resolveInstallation,
  type InstallationRequest, type NativeContext, type NativePlugin,
} from '@redspark/rsh-native-runtime'
import { plugin as nativeAgentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as nativeToolsPlugin } from '@redspark/rsh-native-tools/native'
import type { NativeToolRegistry } from '@redspark/rsh-native-tools'
import { plugin as nativeCodeRuntimePlugin } from '@redspark/rsh-native-code-runtime/native'
import { plugin as nativeCodeToolPlugin } from '@redspark/rsh-tool-code-runtime/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { plugin as nativeWebPlugin } from '@redspark/rsh-web/native'
import { plugin as nativeSearchPlugin } from '@redspark/rsh-web-search-exa/native'
import { plugin as nativeFetchPlugin } from '@redspark/rsh-web-fetch-http/native'
import { plugin as nativeWebToolsPlugin } from '@redspark/rsh-tool-web/native'
import type { ToolSchema } from '@redspark/rsh-llm/native'
import { actSchema, discoverSchema, observeSchema } from '../../Modules/Official/computer-use/computer-use/src/tools.ts'
import { SessionId } from '@redspark/rsh-session/native'
import { plugin as nativeSessionQueryPlugin } from '@redspark/rsh-session-query/native'
import { plugin as nativeSessionProjectionPlugin } from '@redspark/rsh-session-projection/native'
import { plugin as nativePromptPlugin } from '@redspark/rsh-native-prompt/native'
import { plugin as nativeGoalPlugin } from '@redspark/rsh-goal/native'
import { plugin as nativeLocalBashPlugin } from '@redspark/rsh-bash-local/native'
import { plugin as nativeShellEnvPlugin } from '@redspark/rsh-shell-env/native'
import { plugin as nativeLocalPwshPlugin } from '@redspark/rsh-pwsh-local/native'
import { plugin as nativeSubprocessPlugin } from '@redspark/rsh-subprocess-local/native'
import { AttachmentStore } from '@redspark/rsh-attachment'
import type { ImageAttachmentLimits, ImageAttachmentRef, SaveImageAttachment, StoredImageAttachment } from '@redspark/rsh-attachment'
import { plugin as nativeUserQuestionsPlugin } from '@redspark/rsh-user-questions/native'
import { plugin as nativePlanModePlugin } from '@redspark/rsh-plan-mode/native'
import { plugin as nativeAskUserToolPlugin } from '@redspark/rsh-tool-ask-user/native'
import { plugin as nativeBashToolsPlugin } from '@redspark/rsh-tool-bash/native'
import { plugin as nativePwshToolsPlugin } from '@redspark/rsh-tool-pwsh/native'
import { plugin as nativeBashPersistentPlugin } from '@redspark/rsh-tool-bash-persistent/native'
import { plugin as nativePwshPersistentPlugin } from '@redspark/rsh-tool-pwsh-persistent/native'
import { plugin as nativePresentPlugin } from '@redspark/rsh-tool-present/native'
import { plugin as nativeFileToolsPlugin } from '@redspark/rsh-tool-fs/native'
import { plugin as nativeSearchToolsPlugin } from '@redspark/rsh-tool-fs-search/native'
import { plugin as nativeEditorPlugin } from '@redspark/rsh-tool-str-replace-editor/native'
import { plugin as nativeFsObservationPolicy } from '@redspark/rsh-fs-observation-policy/native'
import { plugin as nativeTerminalPlugin } from '@redspark/rsh-terminal/native'
import { plugin as nativeTerminalToolsPlugin } from '@redspark/rsh-tool-terminal/native'
import { plugin as nativeJobsPlugin } from '@redspark/rsh-native-jobs'
import { plugin as nativeJobControlsPlugin } from '@redspark/rsh-native-tool-jobs/native'
import { plugin as nativeGoalToolsPlugin } from '@redspark/rsh-tool-goal/native'
import { scheduleToolSchemas } from '@redspark/rsh-schedule/native'
import { taskScheduleToolSchema } from '@redspark/rsh-task-scheduler/native'
import { lspToolSchema } from '@redspark/rsh-tool-lsp/native'
import { skillToolSchema } from '@redspark/rsh-tool-skill/native'
import { plugin as nativeSessionQueryToolsPlugin } from '@redspark/rsh-tool-session-query/native'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import type { NativeAgent, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import type { NativePromptRegistry } from '@redspark/rsh-native-prompt'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution'
import type { NativeTeamService } from '@redspark/rsh-experimental-agent-team/native'
import { plugin as nativeTeamToolsPlugin } from '@redspark/rsh-experimental-tool-agent-team/native'
import { plugin as nativeTodoPlugin } from '@redspark/rsh-tool-todo/native'
import { plugin as nativeSessionExecutionPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as nativeSubagentToolPlugin } from '@redspark/rsh-tool-subagent/native'
import { plugin as nativeSubagentControlsPlugin } from '@redspark/rsh-tool-subagent-control/native'
import { plugin as nativeSubagentDirectoryPlugin } from '@redspark/rsh-native-tool-subagent-list-agents/native'
import { plugin as nativeSubagentPlugin } from '@redspark/rsh-native-subagent/native'
import { plugin as nativeWorkflowPlugin } from '@redspark/rsh-workflow/native'
import { plugin as nativeWorkflowWorkerPlugin } from '@redspark/rsh-workflow-worker-thread/native'
import { plugin as nativeRalphToolPlugin } from '@redspark/rsh-tool-ralph/native'
import { plugin as nativeWorkflowToolPlugin } from '@redspark/rsh-tool-workflow/native'
import { githubSlug } from '../verify/verify-md-links.ts'
import { PACKAGE_MANIFEST_GLOBS } from '../shared/workspace-manifest-globs.ts'

/** Attachment seam marker that makes the attachments-conditional `read_image` schema harvestable. */
class CatalogAttachmentStore extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = Object.freeze({
    maxImageBytes: 1,
    maxImagesPerMessage: 1,
    maxMessageImageBytes: 1,
    maxImagePixels: 1,
    maxImageDimension: 1,
    mediaTypes: Object.freeze(['image/png'] as const),
  })

  override validateImage(_input: SaveImageAttachment): Promise<void> {
    return Promise.reject(new Error('gen-tool-catalog: attachment validation is unreachable during schema harvest'))
  }

  override saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    return Promise.reject(new Error('gen-tool-catalog: attachment writes are unreachable during schema harvest'))
  }

  override readImage(_ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    return Promise.reject(new Error('gen-tool-catalog: attachment reads are unreachable during schema harvest'))
  }
}

const root = resolve(import.meta.dirname, '..', '..', '..')
const OUT = 'rsh/Docs/generated/tool-catalog.md'

/**
 * Tool package plus its hand-maintained boot recipe. The caller mounts the
 * prompt and registry; each recipe supplies only package-specific seams and
 * config, while `dir` participates in the completeness check.
 */
interface ToolPackageFields {
  /** The npm package name, used as the catalog section heading. */
  pkg: string
  /** The physical package leaf name — matched by the completeness guard. */
  dir: string
  /**
   * Repo-relative implementation source linked per harvested tool. Packages
   * whose tools share one plugin may use a string; split plugins map each tool
   * name to its own source.
   */
  source: string | Readonly<Record<string, string>>
  /** Services or owning runtimes the package requires at execution time. */
  requires: string[]
  /** Session events or other visible state the tools write or affect. */
  writes: string[]
  /** Additional model-visible names shipped by example/app config. */
  shippedNames?: string[]
  /**
   * A deployment note rendered after the package's tools, for a fact that
   * booting the package alone cannot show. The registered tool NAME can be a
   * load-time config (`tool-subagent`'s `toolName`), so one package may appear
   * under several names across deployments — the boot yields the package
   * DEFAULT, and this note records the shipped alternatives the model sees.
   */
  note?: string
}

/** A tool schema harvested from its installed Native Consumer. */
export type ToolPackage = ToolPackageFields & { harvest: () => Promise<ToolSchema[]> }

/**
 * Boot one Native installation set and read the schemas its registry publishes.
 * @param install - requests built around the harvest's fresh scope.
 * @param read - schema projection applied to the published registry.
 * @returns detached schemas for the catalog.
 */
async function harvestNativeSchemas(
  install: (scope: NativeScope) => InstallationRequest[],
  read: (tools: NativeToolRegistry, scope: NativeScope) => ToolSchema[],
): Promise<ToolSchema[]> {
  const scope = new NativeScope()
  let tools: NativeToolRegistry | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'tool-catalog-observer', targets: ['host'], requires: ['tools'], provides: [],
    resolve: () => (context) => { tools = context.require('tools') },
  }
  const host = new NativeHost(resolveInstallation([...install(scope), { plugin: observer, scope, config: undefined }], 'host'))
  try {
    await host.start()
    if (tools === undefined) throw new Error('gen-tool-catalog: native tool registry was not published')
    return read(tools, scope)
  } finally {
    await host.stop()
  }
}

/** One seam stub a harvested consumer requires, with no runtime behavior behind it. */
function stubSeam(
  name: string,
  provides: NativePlugin['provides'],
  provide: (context: NativeContext) => void,
): NativePlugin {
  return { apiVersion: 1, name, targets: ['host'], requires: [], provides, resolve: () => provide }
}

/** Read tool schemas from a Native spawn composition. */
function harvestNativeSubagentTools(install: (scope: NativeScope) => InstallationRequest[]): Promise<ToolSchema[]> {
  return harvestNativeSchemas(
    scope => [
      { plugin: nativeAgentPlugin, scope, config: undefined },
      { plugin: nativeSessionExecutionPlugin, scope, config: undefined },
      { plugin: nativePromptPlugin, scope, config: undefined },
      { plugin: nativeToolsPlugin, scope, config: undefined },
      { plugin: nativeSubagentPlugin, scope, config: { providerName: 'spawn' } },
      ...install(scope),
    ],
    (tools, scope) => tools.schemas(scope),
  )
}

/** Read the schema from the selected workflow Consumer and worker Provider. */
function harvestNativeWorkflowTool(plugin: NativePlugin, config: unknown): Promise<ToolSchema[]> {
  return harvestNativeSubagentTools(scope => [
    { plugin: nativeWorkflowPlugin, scope, config: undefined },
    { plugin: nativeWorkflowWorkerPlugin, scope, config: { subagentProvider: 'spawn' } },
    { plugin, scope, config },
  ])
}

/** Boot the native run_code Consumer with the shipped worker and local filesystem Providers. */
function harvestNativeCodeTool(): Promise<ToolSchema[]> {
  return harvestNativeSchemas(
    scope => [
      { plugin: nativeAgentPlugin, scope, config: undefined },
      { plugin: nativeToolsPlugin, scope, config: { mode: 'both' } },
      { plugin: nativeCodeRuntimePlugin, scope, config: undefined },
      { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
      { plugin: nativeCodeToolPlugin, scope, config: { sdkPrompt: false } },
    ],
    (tools, scope) => tools.schemas(scope),
  )
}

function harvestNativeShellTool(plugin: NativePlugin, executor: NativePlugin, name: 'bash' | 'pwsh'): Promise<ToolSchema[]> {
  return harvestNativeSchemas(
    scope => [
      { plugin: nativeAgentPlugin, scope, config: undefined },
      { plugin: nativeToolsPlugin, scope, config: undefined },
      { plugin: nativeSubprocessPlugin, scope, config: undefined },
      { plugin: nativeShellEnvPlugin, scope, config: undefined },
      { plugin: executor, scope, config: undefined },
      { plugin: nativeJobsPlugin, scope, config: undefined },
      { plugin: nativeJobControlsPlugin, scope, config: undefined },
      { plugin, scope, config: undefined },
    ],
    (tools, scope) => tools.schemas(scope).filter(tool => tool.name === name),
  )
}

function harvestNativePersistentTool(plugin: NativePlugin): Promise<ToolSchema[]> {
  return harvestNativeSchemas(
    scope => [
      { plugin: nativeAgentPlugin, scope, config: undefined },
      { plugin: nativeToolsPlugin, scope, config: undefined },
      { plugin: nativeTerminalPlugin, scope, config: undefined },
      { plugin, scope, config: undefined },
    ],
    (tools, scope) => tools.schemas(scope),
  )
}

function harvestNativeTerminalTools(): Promise<ToolSchema[]> {
  return harvestNativeSchemas(
    scope => [
      { plugin: nativeAgentPlugin, scope, config: undefined },
      { plugin: nativeToolsPlugin, scope, config: undefined },
      { plugin: nativeTerminalPlugin, scope, config: undefined },
      { plugin: nativeJobsPlugin, scope, config: undefined },
      { plugin: nativeTerminalToolsPlugin, scope, config: { type: 'shell' } },
    ],
    (tools, scope) => tools.schemas(scope),
  )
}

/** Read the Native web tools from the registry without running any retrieval requests. */
function harvestNativeWebTools(): Promise<ToolSchema[]> {
  return harvestNativeSchemas(
    scope => [
      { plugin: nativeAgentPlugin, scope, config: undefined },
      { plugin: nativeToolsPlugin, scope, config: undefined },
      { plugin: launchEnvironmentProvider(createLaunchEnvironmentSnapshot([])), scope, config: undefined },
      { plugin: nativeWebPlugin, scope, config: { searchProvider: 'exa', fetchProvider: 'http' } },
      { plugin: nativeSearchPlugin, scope, config: undefined },
      { plugin: nativeFetchPlugin, scope, config: undefined },
      { plugin: nativeWebToolsPlugin, scope, config: undefined },
    ],
    (tools, scope) => tools.schemas(scope),
  )
}

/**
 * Boot the native Team tools over stub Team/Agent seams and read the real
 * registry. The tools attach to each active member scope, so the harvest
 * supplies one owner whose Agent is also the Team Lead.
 */
function harvestNativeTeamTools(): Promise<ToolSchema[]> {
  let agent: NativeAgent
  const membership = {
    get root() { return agent },
    id: SessionId('tool-catalog-team-lead'),
    role: 'lead' as const,
    name: 'lead',
  }
  return harvestNativeSchemas(
    (scope) => {
      const lead = { id: NativeAgentId('tool-catalog-team-lead'), scope } as unknown as NativeAgent
      agent = lead
      const agents = stubSeam('tool-catalog-agents', ['agents'], (context) => {
        context.provide('agents', {
          get: (id: string) => id === agent.id ? agent : undefined,
          onDispose: () => () => {},
        } as unknown as NativeAgentRegistry)
      })
      const activeSessions = stubSeam('tool-catalog-active-sessions', ['activeSessions'], (context) => {
        context.provide('activeSessions', {
          onAttached: () => () => {},
          owners: () => [{ agent }],
        } as unknown as NativeActiveSessionOperations)
      })
      const promptSections = stubSeam('tool-catalog-prompt-sections', ['promptSections'], (context) => {
        context.provide('promptSections', { register: () => () => {} } as unknown as NativePromptRegistry)
      })
      const teams = stubSeam('tool-catalog-teams', ['agentTeams'], (context) => {
        context.provide('agentTeams', {
          tryMembership: (candidate: NativeAgent) => candidate === agent ? membership : undefined,
          membership: () => membership,
        } as unknown as NativeTeamService)
      })
      return [
        { plugin: agents, scope, config: undefined },
        { plugin: activeSessions, scope, config: undefined },
        { plugin: promptSections, scope, config: undefined },
        { plugin: teams, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: { mode: 'native' } },
        { plugin: nativeTeamToolsPlugin, scope, config: undefined },
      ]
    },
    (tools, scope) => tools.modelSchemas(scope),
  )
}

/**
 * The boot manifest: every shipped tool package (a `tool-*` leaf under
 * `packages/`). Ordered by package name (the render order); the completeness
 * guard proves it is exhaustive against the on-disk glob.
 */
const TOOL_PACKAGES: ToolPackage[] = [
  {
    pkg: '@redspark/rsh-computer-use',
    dir: 'computer-use',
    source: 'rsh/Modules/Official/computer-use/computer-use/src/tools.ts',
    requires: ['tools', 'activeSessions', 'approval', 'interactive Session owner'],
    writes: ['tool/call', 'native-approval/asked', 'native-approval/decided', 'tool/result'],
    harvest: () => Promise.resolve([structuredClone(discoverSchema), structuredClone(observeSchema), structuredClone(actSchema)]),
  },
  {
    pkg: '@redspark/rsh-tool-ask-user',
    dir: 'tool-ask-user',
    source: 'rsh/Modules/Official/interaction/tool-ask-user/src/native.ts',
    requires: ['tools', 'userQuestions'],
    writes: ['tool/call', 'tool/result after a UI/provider answers the question'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: stubSeam('tool-catalog-question-owners', ['activeSessions'], (context) => {
          context.provide('activeSessions', { owners: () => [] } as unknown as NativeActiveSessionOperations)
        }), scope, config: undefined },
        { plugin: nativeUserQuestionsPlugin, scope, config: undefined },
        { plugin: nativeAskUserToolPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'ask_user_question pauses the tool call until the active UI provider returns a human answer.',
  },
  {
    pkg: '@redspark/rsh-plan-mode',
    dir: 'plan-mode',
    source: 'rsh/Modules/Official/plan/plan-mode/src/native.ts',
    requires: ['tools', 'activeSessions', 'userQuestions (when reviewing a plan)'],
    writes: ['tool/call', 'plan/mode inactive on an approved review', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: nativeSessionExecutionPlugin, scope, config: undefined },
        { plugin: nativePlanModePlugin, scope, config: { section: 'Tool catalog schema harvest.' } },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'exit_plan_mode stays in the model-facing schema while planning is inactive so transitions add no tool-catalog churn on top of the plan-policy change. Its execute path rejects calls outside plan mode; in plan mode it presents the plan over the user-questions seam (approve / keep planning with feedback), and approval logs plan mode inactive at the step boundary.',
  },
  {
    pkg: '@redspark/rsh-tool-bash',
    dir: 'tool-bash',
    source: 'rsh/Modules/Official/shell/tool-bash/src/native.ts',
    requires: ['tools', 'shell', 'shellEnv', 'jobs and jobControls for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => harvestNativeShellTool(nativeBashToolsPlugin, nativeLocalBashPlugin, 'bash'),
    note: 'The Bash tool runs fresh commands through the selected shell Provider. Background execution requires the matching Native Jobs registry and its job controls. Set `enableRunInBackground: false` to omit the background parameter.',
  },
  {
    pkg: '@redspark/rsh-tool-present',
    dir: 'tool-present',
    source: 'rsh/Modules/Official/fs/tool-present/src/native.ts',
    requires: ['tools', 'fs'],
    writes: ['tool/call', 'deliverables/presented after a successful final result', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
        { plugin: nativePresentPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note: 'Deliveries belong to the calling Session; Web ui-deliverables supplies source-file opening and cards.',
  },
  {
    pkg: '@redspark/rsh-tool-pwsh',
    dir: 'tool-pwsh',
    source: 'rsh/Modules/Official/shell/tool-pwsh/src/native.ts',
    requires: ['tools', 'shell', 'shellEnv', 'jobs and jobControls for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => harvestNativeShellTool(nativePwshToolsPlugin, nativeLocalPwshPlugin, 'pwsh'),
    note: 'The PowerShell tool runs each command in a fresh shell. It uses PowerShell syntax and the selected shell Provider. Managed background execution depends on the matching Native Jobs registry and job controls.',
  },
  {
    pkg: '@redspark/rsh-tool-code-runtime',
    dir: 'tool-code-runtime',
    source: 'rsh/Modules/Official/code-runtime/tool-code-runtime/src/native.ts',
    requires: ['tools', 'codeRuntime', 'fs'],
    writes: ['tool/call', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch', 'tool/result'],
    harvest: harvestNativeCodeTool,
    note: 'Native run_code is registered by the selected code-tool Consumer. This catalog harvest uses the TypeScript worker-thread Provider; selecting the Python Provider changes the code parameter description and SDK language.',
  },
  {
    pkg: '@redspark/rsh-tool-bash-persistent',
    dir: 'tool-bash-persistent',
    source: 'rsh/Modules/Official/shell/tool-bash-persistent/src/native.ts',
    requires: ['agents', 'tools', 'terminals'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    harvest: () => harvestNativePersistentTool(nativeBashPersistentPlugin),
    note:
      'One owner-isolated persistent bash tool; deployment composition supplies the PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: '@redspark/rsh-tool-pwsh-persistent',
    dir: 'tool-pwsh-persistent',
    source: 'rsh/Modules/Official/shell/tool-pwsh-persistent/src/native.ts',
    requires: ['agents', 'tools', 'terminals'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    harvest: () => harvestNativePersistentTool(nativePwshPersistentPlugin),
    note:
      'One owner-isolated persistent pwsh tool, the Windows counterpart of the persistent bash tool; deployment composition supplies a pwsh-dialect PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: '@redspark/rsh-tool-str-replace-editor',
    dir: 'tool-str-replace-editor',
    source: 'rsh/Modules/Official/fs/tool-str-replace-editor/src/native.ts',
    requires: ['tools', 'fs', 'fsObservationPolicy'],
    writes: ['tool/call', 'fs/observed after view presence/absence, edit absence, or successful mutation', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
        { plugin: nativeFsObservationPolicy, scope, config: undefined },
        { plugin: nativeEditorPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'Standalone view/create/unique literal replace/line insert tool over the filesystem seam; it composes with any shell or terminal API.',
  },
  {
    pkg: '@redspark/rsh-tool-fs',
    dir: 'tool-fs',
    source: 'rsh/Modules/Official/fs/tool-fs/src/native.ts',
    requires: ['tools', 'fs', 'fsObservationPolicy', 'attachments and an exact image-capable model route for read_image'],
    writes: ['tool/call', 'filesystem observations and guarded mutations', 'durable attachment (read_image)', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
        { plugin: nativeFsObservationPolicy, scope, config: undefined },
        { plugin: stubSeam('tool-catalog-attachments', ['attachments'], (context) => {
          context.provide('attachments', new CatalogAttachmentStore())
        }), scope, config: undefined },
        { plugin: nativeFileToolsPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'The observation policy requires a successful read before edits or overwrites and checks the observed version at mutation time. The Host publishes read_image when a durable attachment Provider is installed. Execution requires the exact routed model to declare image input.',
  },
  {
    pkg: '@redspark/rsh-tool-fs-search',
    dir: 'tool-fs-search',
    source: 'rsh/Modules/Official/fs/tool-fs-search/src/native.ts',
    requires: ['tools', 'subprocess'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: nativeSubprocessPlugin, scope, config: undefined },
        { plugin: nativeSearchToolsPlugin, scope, config: { sampleOverCapGlobResults: true } },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'Glob and grep spawn the packaged ripgrep executable through the selected subprocess Provider. Capped results can save the complete formatted list through the optional spill store. The catalog uses sampleOverCapGlobResults: true.',
  },
  {
    pkg: '@redspark/rsh-tool-terminal',
    dir: 'tool-terminal',
    source: 'rsh/Modules/Official/terminal/tool-terminal/src/native.ts',
    requires: ['tools', 'terminals', 'jobs when background sends are enabled'],
    writes: ['tool/call', 'tool/result'],
    harvest: harvestNativeTerminalTools,
    note:
      'These six tools operate on the calling Agent’s PTY sessions. A background send publishes output and completion through the Jobs Provider.',
  },
  {
    pkg: '@redspark/rsh-tool-goal',
    dir: 'tool-goal',
    source: 'rsh/Engine/goal/tool-goal/src/native.ts',
    requires: ['tools', 'agents', 'activeSessions', 'goals', 'promptSections', 'a calling Agent in an authorized open turn'],
    writes: ['tool/call', 'goal/change for mutations', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeSessionExecutionPlugin, scope, config: undefined },
        { plugin: nativeGoalPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: nativePromptPlugin, scope, config: undefined },
        { plugin: nativeGoalToolsPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'create, edit, pause, and resume require direct-human root authority; complete and blocked also accept the exact current goal round. The default blocked lower bound is three admitted rounds.',
  },
  {
    pkg: '@redspark/rsh-task-scheduler',
    dir: 'task-scheduler',
    source: 'rsh/Modules/Official/automation/task-scheduler/src/native.ts',
    requires: ['tools', 'owning interactive root Agent', 'task database', 'rootExecution'],
    writes: ['tool/call', 'tool/result', 'task plans and run receipts in SQLite', 'independent execution session events'],
    harvest: () => Promise.resolve([structuredClone(taskScheduleToolSchema)]),
    note: 'Persistent one-shot and recurring plans are managed from the creating Session. Agent and Goal occurrences use independent root Sessions, while reminders are appended to the creating Session.',
  },
  {
    pkg: '@redspark/rsh-schedule',
    dir: 'schedule',
    source: 'rsh/Engine/schedule/schedule/src/native.ts',
    requires: ['tools', 'activeSessions', 'Session persistence', 'an exact live root Session owner'],
    writes: ['tool/call', 'schedule/change create or delete', 'tool/result'],
    harvest: () => Promise.resolve(scheduleToolSchemas()),
    note:
      'The Native Host attaches the three reminder tools to each exact live root Session. '
      + 'Management operations use the Session writer barrier. Delivery is session-local and uses '
      + 'the requested relative delay, explicit absolute time, or bounded fixed-rate interval.',
  },
  {
    pkg: '@redspark/rsh-tool-lsp',
    dir: 'tool-lsp',
    source: 'rsh/Modules/Official/lsp/tool-lsp/src/native.ts',
    requires: ['tools', 'lsp', 'promptSections'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => Promise.resolve([structuredClone(lspToolSchema)]),
    note:
      'The schema serves the four navigation operations for every selected provider. A query with no matching provider reports LSP_UNAVAILABLE.',
  },
  {
    pkg: '@redspark/rsh-tool-ralph',
    dir: 'tool-ralph',
    source: 'rsh/Engine/workflow/tool-ralph/src/native.ts',
    requires: ['tools', 'workflow', 'subagents', 'promptSections'],
    writes: ['tool/call', 'tool/result', 'tool-workflow/* for top-level workflows'],
    harvest: () => harvestNativeWorkflowTool(nativeRalphToolPlugin, { workflowProvider: 'worker-thread', subagentProvider: 'spawn' }),
    note:
      'A fixed foreground workflow starts one fresh structured child per round; the model selects only the immutable objective and an optional round cap.',
  },
  {
    pkg: '@redspark/rsh-tool-skill',
    dir: 'tool-skill',
    source: 'rsh/Modules/Official/skill/tool-skill/src/native.ts',
    requires: ['tools', 'skills', 'requestContexts'],
    writes: ['tool/call', 'tool/result', 'user/message replacement catalogs'],
    harvest: () => Promise.resolve([structuredClone(skillToolSchema)]),
  },
  {
    pkg: '@redspark/rsh-tool-session-query',
    dir: 'tool-session-query',
    source: 'rsh/Engine/session-query/tool-session-query/src/native.ts',
    requires: ['tools', 'promptSections', 'sessionQuery', 'sessionProjections', 'a calling Agent for workspace authority'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeSessionExecutionPlugin, scope, config: undefined },
        { plugin: nativeSessionProjectionPlugin, scope, config: undefined },
        { plugin: nativeSessionQueryPlugin, scope, config: undefined },
        { plugin: nativePromptPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: nativeSessionQueryToolsPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'The five read-only tools hide provider cursors and authorize every result from the immutable calling agent session. The package is opt-in; compositions that need enforced deadlines or bounded inline output also mount the generic timeout or spill policies.',
  },
  {
    pkg: '@redspark/rsh-tool-subagent',
    dir: 'tool-subagent',
    source: 'rsh/Engine/subagent/tool-subagent/src/native.ts',
    requires: ['tools', 'subagents', 'subagentControls for continuable runs'],
    writes: ['tool/call', 'tool/result', 'child Session events through the selected Provider'],
    harvest: () => harvestNativeSubagentTools(scope => [
      { plugin: nativeSubagentControlsPlugin, scope, config: undefined },
      { plugin: nativeSubagentToolPlugin, scope, config: { toolName: 'subagent', maxDepth: 3, backgroundMode: 'continuable' } },
      { plugin: nativeSubagentToolPlugin, scope, config: { toolName: 'subagent_fork', maxDepth: 3, inheritCompletedTurns: true } },
    ]).then(schemas => schemas.filter(schema => schema.name === 'subagent' || schema.name === 'subagent_fork')),
    note: 'Set toolName for each delegation instance. The subagent_fork instance uses completed-turn inheritance and executes once. Only explicit allowedModels enables model-selected routes.',
  },
  {
    pkg: '@redspark/rsh-tool-subagent-control',
    dir: 'tool-subagent-control',
    source: 'rsh/Engine/subagent/tool-subagent-control/src/native.ts',
    requires: ['tools', 'subagents'],
    writes: ['tool/call', 'tool/result', 'child Session events through the selected Provider'],
    harvest: () => harvestNativeSubagentTools(
      scope => [{ plugin: nativeSubagentControlsPlugin, scope, config: undefined }],
    ),
  },
  {
    pkg: '@redspark/rsh-native-tool-subagent-list-agents',
    dir: 'native-tool-subagent-list-agents',
    source: 'rsh/Engine/subagent/native-tool-subagent-list-agents/src/index.ts',
    requires: ['tools', 'subagents'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => harvestNativeSubagentTools(
      scope => [{ plugin: nativeSubagentDirectoryPlugin, scope, config: undefined }],
    ),
  },
  {
    pkg: '@redspark/rsh-native-tool-jobs',
    dir: 'native-tool-jobs',
    source: 'rsh/Engine/jobs/native-tool-jobs/src/index.ts',
    requires: ['tools', 'jobs'],
    writes: ['tool/call', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: nativeJobsPlugin, scope, config: undefined },
        { plugin: nativeJobControlsPlugin, scope, config: undefined },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'Reads, lists, and requests cancellation for background jobs owned by the executing Agent. The installed controls use the same Native job registry as shell, terminal, and Subagent producers.',
  },
  {
    pkg: '@redspark/rsh-experimental-tool-agent-team',
    dir: 'tool-agent-team',
    source: 'rsh/Modules/Community/experimental/tool-agent-team/src/index.ts',
    requires: ['tools', 'agentTeams', 'agents', 'activeSessions', 'promptSections', 'an exact live Team member Agent'],
    writes: ['tool/call', 'team/member', 'team/message/queued', 'team/message/delivered', 'team/task', 'tool/result'],
    harvest: harvestNativeTeamTools,
    note:
      'All nine tools are scoped to implicit Team Leads and durable teammates. The Native installer attaches them to each active member scope, so a profile selects the package only when Agent Teams is the chosen collaboration surface.',
  },
  {
    pkg: '@redspark/rsh-tool-todo',
    dir: 'tool-todo',
    source: 'rsh/Modules/Official/todo/tool-todo/src/native.ts',
    requires: ['tools', 'activeSessions'],
    writes: ['tool/call', 'todo/write', 'tool/result'],
    harvest: () => harvestNativeSchemas(
      scope => [
        { plugin: nativeAgentPlugin, scope, config: undefined },
        { plugin: nativeToolsPlugin, scope, config: undefined },
        { plugin: nativeSessionExecutionPlugin, scope, config: undefined },
        { plugin: nativeTodoPlugin, scope, config: { allowParallelInProgress: true } },
      ],
      (tools, scope) => tools.schemas(scope),
    ),
    note:
      'todo_write is session-owned state; UIs render the latest todo/write event as a checklist. `allowParallelInProgress` is required with no default, so the catalog states its choice: `true`, whose description invites several `in_progress` items. A deployment choosing `false` receives the same tool with a description asking for exactly one active task.',
  },
  {
    pkg: '@redspark/rsh-tool-workflow',
    dir: 'tool-workflow',
    source: 'rsh/Engine/workflow/tool-workflow/src/native.ts',
    requires: ['tools', 'workflow', 'promptSections'],
    writes: ['tool/call', 'tool/result', 'tool-workflow/* for top-level workflows'],
    harvest: () => harvestNativeWorkflowTool(nativeWorkflowToolPlugin, { provider: 'worker-thread' }),
  },
  {
    pkg: '@redspark/rsh-tool-web',
    dir: 'tool-web',
    source: 'rsh/Modules/Official/web/tool-web/src/native.ts',
    requires: ['tools', 'web'],
    writes: ['tool/call', 'tool/result'],
    harvest: harvestNativeWebTools,
    note:
      'The web service selects the search and fetch providers. The model receives the same tool schemas for each backend.',
  },
]

/** One package's contribution to the catalog: its schemas plus attribution. */
interface CatalogPackage {
  pkg: string
  sources: Readonly<Record<string, string>>
  requires: string[]
  writes: string[]
  shippedNames?: string[]
  schemas: ToolSchema[]
  /** A deployment note (see {@link ToolPackage.note}), rendered after the tools. */
  note?: string
}

/** The whole catalog: one entry per booted tool package, in manifest order. */
export type ToolCatalog = CatalogPackage[]

/**
 * Require every tool package on disk to have a Native schema harvest.
 * @param packages - recipes checked against the checkout.
 * @param scanRoot - checkout root.
 * @throws when a tool package is missing from the catalog.
 */
export function assertManifestComplete(packages: ToolPackage[] = TOOL_PACKAGES, scanRoot: string = root): void {
  const onDisk = PACKAGE_MANIFEST_GLOBS
    .flatMap(pattern => globSync(pattern, { cwd: scanRoot }))
    .map(manifest => basename(dirname(manifest)))
    .filter(dir => dir.startsWith('tool-') || dir.startsWith('native-tool-'))
    .sort()
  const listed = new Set(packages.map(p => p.dir))
  const missing = onDisk.filter(dir => !listed.has(dir))
  if (missing.length > 0) {
    throw new Error(
      `gen-tool-catalog: ${missing.length} tool package(s) not in the boot manifest: ${missing.join(', ')}. `
      + 'Add each to TOOL_PACKAGES in rsh/Scripts/gen/gen-tool-catalog.ts so its schema is catalogued.',
    )
  }
}

/**
 * Require at least one schema from each installed Native Consumer.
 * @param entry - the recipe whose tools were harvested.
 * @param harvested - the registered schema count.
 * @throws when no tool was registered.
 */
export function assertToolsHarvested(entry: ToolPackage, harvested: number): void {
  if (harvested > 0) return
  throw new Error(
    `gen-tool-catalog: ${entry.pkg} booted without registering a single tool. `
    + `Check the installation's requirements: ${entry.requires.join(', ')}.`,
  )
}

/**
 * Harvest model-facing schemas from independently installed Native tools.
 * @param packages - catalog recipes.
 * @returns schemas and the package that registers each tool.
 */
export async function collectToolCatalog(packages: ToolPackage[] = TOOL_PACKAGES): Promise<ToolCatalog> {
  assertManifestComplete(packages)
  const catalog: ToolCatalog = []
  for (const entry of packages) {
    const schemas = await entry.harvest()
    schemas.sort((a, b) => a.name.localeCompare(b.name))
    assertToolsHarvested(entry, schemas.length)
    catalog.push({
      pkg: entry.pkg,
      sources: Object.fromEntries(schemas.map(schema => [schema.name, toolSource(entry, schema.name)])),
      requires: entry.requires,
      writes: entry.writes,
      schemas,
      ...entry.shippedNames !== undefined ? { shippedNames: entry.shippedNames } : {},
      ...entry.note !== undefined ? { note: entry.note } : {},
    })
  }
  return catalog
}

/** Resolve one harvested tool to the plugin source that registered it. */
function toolSource(entry: ToolPackage, toolName: string): string {
  if (typeof entry.source === 'string') return entry.source
  const source = entry.source[toolName]
  if (source === undefined) {
    throw new Error(
      `gen-tool-catalog: ${entry.pkg} has no source mapping for harvested tool ${toolName}`,
    )
  }
  return source
}

/** Render one tool's entry: name, description, JSON-Schema parameters, source. */
function renderTool(schema: ToolSchema, source: string): string[] {
  const out = [`### \`${schema.name}\``, '']
  if (schema.description) out.push(schema.description, '')
  out.push('```json', JSON.stringify(schema.parameters, null, 2), '```', '')
  const target = source.startsWith('rsh/') ? source.slice('rsh/'.length) : source
  out.push(`Source: [\`${source}\`](../../${target})`, '')
  return out
}

function codeList(values: string[] | undefined): string {
  return values?.length ? values.map(value => `\`${value}\``).join(', ') : '-'
}

function tableCell(value: string | undefined): string {
  return value ? value.replace(/\|/g, '\\|').replace(/\n/g, '<br>') : '-'
}

/** Render the full catalog (pure, deterministic given the manifest-ordered input). */
export function render(catalog: ToolCatalog): string {
  const lines: string[] = [
    '<!-- Generated by rsh/Scripts/gen/gen-tool-catalog.ts — do not edit by hand.',
    '     Run `pnpm run gen-tool-catalog` to regenerate. -->',
    '',
    '# Tool Schema Catalog',
    '',
    'Every model-facing tool a shipped plugin contributes to the selected tool registry: the `name`, `description`, and JSON-Schema `parameters` the model receives via the system-prompt assembly. It complements the [subsystem pages](../subsystems/core.md) (the types plus each page\'s generated Cordis API region) — this page is the *tools* the agent is offered.',
    '',
    'This file is GENERATED and verified fresh by `pnpm run verify-tool-catalog` (part of `doc-sync`) — do not edit it by hand. Unlike the cordis catalog (a pure source-AST pass), this generator BOOTS each tool plugin on its real Cordis Context or NativeHost and reads the selected registry schemas, because a tool schema is not statically knowable (runtime-spread enums, concatenated descriptions, config-driven names, raw-JSON-Schema MCP tools). A completeness guard scans the RSH package manifests for `tool-*` and `tools` leaves and fails if any package is missing from the generator\'s boot manifest, so a new tool cannot be silently undocumented.',
    '',
    'Scope: shipped product tools in RSH package leaves named `tool-*` or `tools`, each booted with its DEFAULT config, except where a Config field is REQUIRED with no default — there the generator must choose, and the per-package note records which branch this page shows. The registered tool NAME can be a load-time config (e.g. `tool-subagent`\'s `toolName`), so a deployment may expose a package under a different or additional name — a per-package note records those shipped aliases where they exist. The `examples/` demo tools (e.g. `echo`) are excluded, matching the cordis catalog\'s packages-only scope.',
    '',
    '## Tool Package Map',
    '',
    'This table connects model-visible tool names to the plugin package and service seams behind them. Exact JSON Schemas follow in the package sections below.',
    '',
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    ...catalog.map(entry => `| \`${entry.pkg}\` | ${codeList(entry.schemas.map(schema => schema.name))} | ${codeList(entry.requires)} | ${codeList(entry.writes)} | ${codeList(entry.shippedNames)} | ${tableCell(entry.note)} |`),
    '',
  ]
  for (const entry of catalog) {
    lines.push(`<a id="${githubSlug(entry.pkg)}"></a>`, '', `## \`${entry.pkg}\``, '')
    for (const schema of entry.schemas) {
      // Collection validated that every harvested schema has a source.
      const source = entry.sources[schema.name] as string
      lines.push(...renderTool(schema, source))
    }
    if (entry.note) lines.push(entry.note, '')
  }
  return lines.join('\n')
}

/** CLI entry: default writes the catalog, `--check` fails if the committed copy
 * is stale. Guarded behind an entry-point check so importing this module for
 * tests neither regenerates the committed file nor calls process.exit. */
async function main(): Promise<void> {
  const content = render(await collectToolCatalog())
  if (process.argv.includes('--check')) {
    let committed: string | null = null
    try {
      committed = readFileSync(resolve(root, OUT), 'utf8')
    } catch {
      // Only ENOENT (not yet generated) is expected; a present-but-unreadable
      // file is not a state this repo produces. Either way the remedy is the
      // same — regenerate — so treat a read failure as "stale".
      committed = null
    }
    if (committed === content) {
      console.log(`gen-tool-catalog: ${OUT} is up to date.`)
      process.exit(0)
    }
    console.error(`gen-tool-catalog: ${OUT} is stale. Run \`pnpm run gen-tool-catalog\` and commit ${OUT}.`)
    const committedLines = committed?.split('\n') ?? []
    const generatedLines = content.split('\n')
    const lineCount = Math.max(committedLines.length, generatedLines.length)
    for (let index = 0; index < lineCount; index += 1) {
      if (committedLines[index] === generatedLines[index]) continue
      console.error(`gen-tool-catalog: first difference at line ${index + 1}`)
      console.error(`  committed: ${JSON.stringify(committedLines[index])}`)
      console.error(`  generated: ${JSON.stringify(generatedLines[index])}`)
      break
    }
    process.exit(1)
  }

  writeFileSync(resolve(root, OUT), content)
  console.log(`gen-tool-catalog: wrote ${OUT}.`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  await main()
}
