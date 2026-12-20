/** Native headless Agent authority over the existing Session and filesystem interfaces. */
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { NativeModelSelectionOperations } from '@redspark/rsh-native-model-selection/native'
import { brandString } from '@redspark/rsh-brand'
import { ResourceOwner } from '@redspark/rsh-native-runtime'
import type { NativeAgentExecution, InboxTarget } from '@redspark/rsh-native-agent'
import type { NativeAgentPresetOperations, NativeAgentPresetLease } from '@redspark/rsh-agent-presets/native'
import { foldNativeAgentPresetFacts, type NativeAgentPresetSelectionRequest, type NativeAgentPresetFacts } from '@redspark/rsh-agent-presets/selection'
import type { WorkspaceRegistry } from '@redspark/rsh-workspace-definition'
import type { NativeSessionConfiguration, NativeSessionDelegation, NativeSessionExecutionOperations,
  NativeActiveSessionOperations, NativeActiveSessionOwner, NativePromptToolPreparation,
  NativeRootSessionOperations, NativeProgramInteractionOwner,
  NativeRootExecutionOperations, NativeRootRoute, NativeRootRouteId, NativeRootForkRequest,
  NativeResponsesPreparedGeneration, NativeStagedFileAdmission, NativeStagedFileBlock,
  NativeStagedFileReceipt, NativeStagedFileReceiptId } from '@redspark/rsh-native-session-execution'
import { nativeSessionExecutionPolicy } from '@redspark/rsh-native-session-execution'
import type { NativeStepAdmissionCommitCheck } from '@redspark/rsh-native-session-execution'
import type { NativeSessionOwnerApproval } from '@redspark/rsh-native-session-execution'
import type {} from '@redspark/rsh-native-session-execution/native'
import { NativeContinuationSession } from './continuation-session.ts'
import { RUST_TURN_UPSTREAM, nativeTurnExecutorRecord, openSelectedTurnController, readRustTurnCommand } from './turn-executor.ts'
import { nativeCompactionProvider } from '@redspark/rsh-compaction/native'
import { nativeTokenMeterProvider } from '@redspark/rsh-token-meter/native'
import { NativeContinuationRuntime } from './continuation-runtime.ts'
import { NativeContinuationActivation } from './continuation-activation.ts'
import { NativeProgramActiveSession } from './continuation-active-session.ts'
import { isProtectedSystemDirectory, NativeWorkspaceRoutes, resolveWorkspaceRouteConfiguration,
  type NativeWorkspaceRouteConfiguration } from './workspace-routes.ts'
import { SessionPersistenceNotFoundError, type SessionDeletionId, type SessionDeletionReceipt } from '@redspark/rsh-session-persistence/native'
import { SessionLogOffset } from '@redspark/rsh-session/native'
import type { StreamChunk, MessageId, LlmCallConfig } from '@redspark/rsh-llm/native'
import { isAbsolute, resolve } from 'node:path'
import { NativeScope, type NativeApplication, type NativeContext, type NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-fs/native'
import type {} from '@redspark/rsh-attachment/native'
import type { AttachmentOperations, FileAttachmentRef, ImageAttachmentRef, StoredImageAttachment } from '@redspark/rsh-attachment/native'
import { FsError, type FsTarget, type FsWriteIntent } from '@redspark/rsh-fs/native'
import type {} from '@redspark/rsh-session-persistence/native'
import type {} from '@redspark/rsh-native-tools/native'
import type {} from '@redspark/rsh-native-prompt/native'
import type {} from '@redspark/rsh-native-agent/native'
import type {} from '@redspark/rsh-native-time-context/native'
import type {} from '@redspark/rsh-tmux-context-definition'
import type {} from '@redspark/rsh-native-model-execution/native'
import type { NativeModelExecution, NativePreparedModelStep } from '@redspark/rsh-native-model-execution'
import type { NativeResponsesRoute } from '@redspark/rsh-native-model-execution/responses-transport'
import type { NativeExternalToolCall, NativeExternalToolInvocation, NativeExternalToolOperations,
  NativeToolApprovalRequest, NativeToolAuthorization, NativeToolDelegationContext, NativeToolExecution, NativeToolExecutionSnapshot,
  NativeToolPreCallInput, NativeToolRegistry, NativeToolResult,
  ToolSdkSchema } from '@redspark/rsh-native-tools'
import type { NativePromptRegistry, NativePromptSection } from '@redspark/rsh-native-prompt'
import { interpolatePromptText } from '@redspark/rsh-native-prompt'
import { NativeAgentId, type NativeAgent, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import type { SandboxExecutionPolicy, SessionSandboxPolicy } from '@redspark/rsh-sandbox/native'
import { writableRoots } from '@redspark/rsh-sandbox/roots'
import { eligibleWorkspaceFilePath, resolveHeadlessDelivery, undeliveredOutputs, type HeadlessDelivery } from './delivery.ts'
import { INTERMEDIATE_REVIEW_SECTION, intermediateReviewSection, prepareIntermediateReview,
  type ReviewEvidenceCheck, type ReviewFailure } from './intermediate-review.ts'
import { HeadlessRunReport } from './run-result.ts'
import { pinDeliveryDirectories, runDeliveryCheck, type DeliveryCheckResult } from './delivery-checks.ts'
import type {} from '@redspark/rsh-shell/native'
import {
  NativeApprovalRequestId,
  sessionApprovalPolicy,
  type NativeApprovalOutcome,
  type NativeApprovalServiceDefinition,
  type NativeApprovalSessionGrant,
} from '@redspark/rsh-approval-definition'
import type { NativeCodeRuntime } from '@redspark/rsh-code-runtime-definition'
import type { NativeAgentInstructions } from '@redspark/rsh-agent-instructions/native'
import type { PinnedPolicySnapshot, ResolvedSessionPolicy } from '@redspark/rsh-rsi-policy'
import type { NativeRsiPolicy } from '@redspark/rsh-rsi-policy/native'
import type { TaskEvidenceTurnEndKind, TurnEvidenceBinding } from '@redspark/rsh-task-evidence'
import { toTaskEvidenceTurnEndKind, type NativeTaskEvidence } from '@redspark/rsh-task-evidence/native'
import type { NativeSessionReferenceOperations } from '@redspark/rsh-session-reference/native'
import type { NativeRequestContexts } from '@redspark/rsh-request-context-definition'
import type { NativeTimeContext } from '@redspark/rsh-native-time-context'
import type { NativeTmuxContext } from '@redspark/rsh-tmux-context-definition'
import {
  ReasoningEffortId, HarnessError, createSystemMessage, createToolResultMessage, createUserMessage,
  callConfigEquals, fileAttachmentsIn, projectFilesToText, type ContentBlock, type ContextSnapshotSection,
  type GenerateOptions, type Message, type ToolCallBlock, type ToolSchema, type UserMessage,
} from '@redspark/rsh-llm/native'
import { interruptedTurnClosers, SESSION_FORMAT_VERSION, Session, SessionId, SessionSeq,
  TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN,
  type SessionEvent, type SessionHeader, type TurnEndCancelCause } from '@redspark/rsh-session/native'
import { assertNever, deepFreeze, type JsonValue } from '@redspark/rsh-util-values'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'

interface NativeRootForkSeed {
  readonly source: SessionId
  readonly agentPreset?: string
  readonly events: readonly SessionEvent[]
}

interface RootTurnObservation {
  allowWorkspaceFileMutations?: boolean
  intermediateReview?: ContextSnapshotSection
  evidenceTools?: ReadonlyMap<string, readonly string[]>
  checkEvidence?: (selected?: ReadonlySet<string>) => Pick<ReviewEvidenceCheck, 'reportFailure' | 'observations'>
  release?: () => void
  epoch?: NativeContinuationActivation
  bindSandbox?: (session: Session) => void
  retainForDelivery?: (epoch: NativeContinuationActivation, workspace: string, maxSteps: number) => void
  repairSteps?: number
  matchesReviewWorkspace?: (path: string) => boolean
  verifyDeliveryDirectories?: (signal: AbortSignal, resolvedWorkspace?: FsTarget) => Promise<void>
}

async function recordReviewEvidence(owner: NativeContinuationSession, data: ReviewEvidenceCheck): Promise<void> {
  for (const event of owner.session.appendBatch([{ type: 'headless/review-evidence', data, opts: { ignorable: true } }])) {
    owner.track(event)
  }
  await owner.persist()
}

interface NativeStagedFileSession {
  readonly route: NativeRootRouteId
  header: SessionHeader | undefined
  readonly generation: object
  readonly receipts: Map<NativeStagedFileReceiptId, { readonly block: NativeStagedFileBlock; reserved: boolean }>
}

interface EligibleInboxSnapshot {
  readonly nextStep: readonly UserMessage[]
  readonly nextTurn: readonly UserMessage[]
}

function eligibleInboxSnapshot(owner: NativeContinuationSession, step: number): EligibleInboxSnapshot {
  return {
    nextStep: owner.messages('next-step'),
    nextTurn: step === 1 ? owner.messages('next-turn').slice(0, 1) : [],
  }
}

function eligibleInboxMatches(owner: NativeContinuationSession, step: number, snapshot: EligibleInboxSnapshot): boolean {
  return isDeepStrictEqual(snapshot, eligibleInboxSnapshot(owner, step))
}

/** One identified user turn accepted by the native Session executor. */
export interface NativeTurnRequest {
  readonly id: ReturnType<typeof SessionId>
  readonly resume: boolean
  /** Program-selected immutable route; direct calls use their existing bound route or configured base. */
  readonly route?: NativeRootRouteId
  /** Root admission classification persisted before the active owner is published. */
  readonly rootOrigin?: 'scheduled'
  /** Explicit composition for a fresh root; resume and fork use accepted history. */
  readonly preset?: string
  readonly message?: UserMessage
  /**
   * Prepare root input instead of message while the original Agent owns execution and the Session writer.
   * @param model - next durable selection, or the selected root route's explicit model defaults.
   * @param owner - exact root owner attached to this turn.
   * @param signal - composed caller, Agent and Program cancellation.
   * @returns identified input or staged-file admission; rejection admits no input or model request.
   */
  readonly prepareMessage?: (model: Readonly<Pick<LlmCallConfig, 'provider' | 'model'>>, owner: NativeActiveSessionOwner,
    signal: AbortSignal) => Promise<UserMessage | NativeStagedFileAdmission>
  /** Observe accepted model chunks without assigning process output to the executor. */
  readonly onChunk?: (chunk: StreamChunk) => void
  /** Observe Session events after backend append; a failure interrupts the turn. */
  readonly onEvent?: (event: SessionEvent) => void
  /**
   * Issue exact-owner approval after the current root Session attaches; a durable policy never grants authority.
   * @param owner - exact active root owner for this turn.
   * @returns current approval authority, or undefined when this caller cannot authorize.
   */
  readonly issueOwnerApproval?: (owner: NativeActiveSessionOwner) => NativeSessionOwnerApproval | undefined
  /** Capture this root admission's bounded history cursor after restore and before input is appended.
   * @param owner - exact sole root Session writer.
   * @param signal - composed caller, Agent and Program cancellation.
   * @returns completion before this turn admits input; rejection refuses the input.
   */
  readonly onBaseline?: (owner: NativeActiveSessionOwner, signal: AbortSignal) => void | Promise<void>
}

/** A fresh delegated turn executed under the exact active parent Session. */
export interface NativeDelegatedTurnRequest extends Omit<NativeTurnRequest, 'resume' | 'preset' | 'route' | 'prepareMessage' | 'issueOwnerApproval' | 'onBaseline'>, Pick<NativeSessionDelegation, 'prepare' | 'initialize' | 'onReady' | 'lifetime' | 'delegationContext' | 'seed'> {
  readonly parent: Session
  /** Fully resolved child route, prompt and budgets; the workspace must match the parent. */
  readonly config: Readonly<Config>
  /** Absolute delegation-depth cap selected by the caller's policy. */
  readonly maxDepth: number
}

/** Turn result available after durable settlement; explicit residency may retain its writer. */
export interface NativeTurnResult {
  readonly exitCode: number
  readonly answer?: string
}

/** Resolve typed Program routing without parsing another Program's additional configuration fields. */
function resolveRootRoute(config: ResolvedConfig): Readonly<NativeRootRoute> {
  const { cwd, provider, model, systemPrompt, maxSteps, builtinTools, reasoningEffort, maxTokens } = config
  return Object.freeze({
    id: config.rootRouteId === undefined ? brandString<NativeRootRouteId>('root') : config.rootRouteId,
    ...config.workspaceRoutes === undefined ? {} : { workspaceSelection: true as const },
    configuration: Object.freeze({ cwd, provider, model, systemPrompt, maxSteps, builtinTools,
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
      ...maxTokens === undefined ? {} : { maxTokens } }),
  })
}
/** Explicit headless request and workspace policy. */
export interface Config extends NativeSessionConfiguration {
  /** Stable identity of this Program configuration. */
  readonly rootRouteId?: NativeRootRouteId
  /** Explicit admission limits for existing Workspace directory selection. */
  readonly workspaceRoutes?: NativeWorkspaceRouteConfiguration
  cwd: string
  provider: string
  model: string
  systemPrompt: string
  maxSteps: number
  /** Enable fixed file/code tools independently of registry tools; defaults to true. */
  builtinTools?: boolean
  /** Restrict model-visible and executable tools without installing or granting a capability. */
  allowedTools?: readonly string[]
  /** Optional narrower write boundary for native SDK children; reads remain bounded by cwd. */
  workspaceWriteRoot?: string
}

interface ResolvedConfig extends Config {
  builtinTools: boolean
}

interface NativeHeadlessAuthority {
  /** Workspace registry taking precedence over the context's. */
  readonly workspaceRegistry?: WorkspaceRegistry
  /** Attachment service selected by a caller whose context requires it. */
  readonly attachments?: AttachmentOperations
  readonly execution?: NativeSessionExecutionOperations
  readonly active: NativeActiveSessionOperations
  readonly defaultModelSelection?: () => Pick<LlmCallConfig, 'provider' | 'model' | 'reasoningEffort'> | undefined
}

interface ActiveOwnerRegistration {
  readonly owner: NativeProgramActiveSession
  readonly release: () => Promise<void>
  cleanup?: Promise<void>
}

const TOOL_SCHEMAS: ToolSchema[] = [
  { name: 'read_file', description: 'Read a UTF-8 file within the selected workspace.', parameters: {
    type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false,
  } },
  { name: 'write_file', description: 'Create or replace a UTF-8 file within the selected workspace.', parameters: {
    type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'], additionalProperties: false,
  } },
]

const CODE_TOOL_SCHEMA: ToolSchema = {
  name: 'run_code', description: 'Run one TypeScript program in an isolated worker thread.', parameters: {
    type: 'object', properties: { program: { type: 'string' } }, required: ['program'], additionalProperties: false,
  },
}

/** The system-prompt plugin that owns the runtime-context snapshot surface message. */
const RUNTIME_CONTEXT_SOURCE = '@redspark/rsh-system-prompt'
const ONE_SHOT_WRITES_SECTION = 'sandbox:one-shot-writable-roots'
const WORKSPACE_FILE_MUTATIONS_SECTION = 'approval:one-shot-workspace-file-mutations'
const EXPIRED_INTERMEDIATE_REVIEW_SECTION = 'delivery:expired-intermediate-review'

/** Opens every runtime-context snapshot; a later one supersedes the earlier text. */
const RUNTIME_CONTEXT_HEADER = 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.'

/**
 * Render the model-facing runtime-context sections for the standing policies.
 *
 * A model that predicts a denial from the policy alone refuses work it could have done, so the
 * text states what the sandbox enforces and what an approval may ask, and leaves denial handling
 * to the tools that actually hit one.
 * @param policy - resolved standing file policy.
 * @param approvalAsks - whether a configured answerer may be asked.
 * @param workspaceFileMutationRoot - effective directory of the fresh CLI turn's standing file approval.
 * @returns the policy sections in prompt order.
 */
function policySections(
  policy: SandboxExecutionPolicy, approvalAsks: boolean, workspaceFileMutationRoot: string | undefined,
): ContextSnapshotSection[] {
  const { mode, workspaceRoot, additionalWritableRoots } = policy
  const additional = additionalWritableRoots?.length
    ? { name: ONE_SHOT_WRITES_SECTION, text: `The host also grants writes under these directories: ${JSON.stringify(additionalWritableRoots)}. Use foreground shell commands. Shell background jobs, persistent terminals and sandbox escalation are unavailable for this invocation.` } : undefined
  const file = mode === 'read-only'
    ? 'Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.'
    : mode === 'workspace-write'
      ? `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify(workspaceRoot)}. Some platform temporary areas may also be writable.`
      : 'Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.'
  const approval = approvalAsks
    ? 'Approval policy: ask. Operations that require approval may ask through the configured answerers; without an available answerer, the request fails closed.'
    : 'Approval prompts are disabled in this session: actions that require approval are rejected automatically \u2014 do not request sandbox escalation (do not set `sandbox_permissions`).'
  return [{ name: 'sandbox:policy', text: file }, ...additional === undefined ? [] : [additional],
    { name: 'approval:policy', text: approval },
    ...workspaceFileMutationRoot === undefined ? [] : [{
      name: WORKSPACE_FILE_MUTATIONS_SECTION,
      text: `For this turn, ordinary file writes and edits strictly inside ${JSON.stringify(workspaceFileMutationRoot)} have standing approval. Git metadata, destinations outside this directory, and sandbox escalation still follow the regular approval policy.`,
    }]]
}

/** The model-facing text of one rendered runtime-context section list. */
function runtimeContextText(sections: readonly ContextSnapshotSection[]): string {
  return RUNTIME_CONTEXT_HEADER + String.fromCharCode(10, 10) + sections.map(section => section.text).join(String.fromCharCode(10, 10))
}

type RuntimeContextSnapshot = UserMessage & {
  source: Extract<Message['source'], { kind: 'plugin' }> & { form: 'snapshot' }
}

/** Whether one derived message is a runtime-context snapshot this application wrote. */
function isRuntimeContextSnapshot(message: Message): message is RuntimeContextSnapshot {
  return message.role === 'user' && message.source.kind === 'plugin'
    && message.source.plugin === RUNTIME_CONTEXT_SOURCE && message.source.form === 'snapshot'
}

/**
 * The runtime-context snapshot the model history still retains.
 *
 * The snapshot is a peer of the system prompt: a later one supersedes the earlier text, and a
 * replacement that consumed it retires it. Comparing against the surviving message keeps an
 * unchanged policy from appending a duplicate every step.
 * @param session - the Session whose surviving derived history is inspected.
 * @returns the retained snapshot, or `undefined` when none survives.
 */
function retainedRuntimeContext(session: Session): RuntimeContextSnapshot | undefined {
  const messages = session.deriveMessages()
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message !== undefined && isRuntimeContextSnapshot(message)) return message
  }
  return undefined
}

function recordedOneShotWritableRoots(events: readonly SessionEvent[]): boolean {
  return events.some(event => event.type === 'user/message' && event.data.source.kind === 'plugin'
    && event.data.source.plugin === RUNTIME_CONTEXT_SOURCE && event.data.source.form === 'snapshot'
    && event.data.source.sections.some(section => section.name === ONE_SHOT_WRITES_SECTION))
}

function recordedWorkspaceApproval(events: readonly SessionEvent[]): boolean {
  return events.some(event => event.type === 'user/message' && isRuntimeContextSnapshot(event.data)
    && event.data.source.sections.some(section => section.name === WORKSPACE_FILE_MUTATIONS_SECTION))
}

function recordedActiveIntermediateReview(events: readonly SessionEvent[]): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'user/message' || event.data.source.kind !== 'plugin'
      || event.data.source.plugin !== RUNTIME_CONTEXT_SOURCE || event.data.source.form !== 'snapshot') continue
    const review = event.data.source.sections.find(section =>
      section.name === INTERMEDIATE_REVIEW_SECTION || section.name === EXPIRED_INTERMEDIATE_REVIEW_SECTION)
    if (review !== undefined) return review.name === INTERMEDIATE_REVIEW_SECTION
  }
  return false
}

function nonempty(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`native-headless: ${name} must be a nonempty string`)
  return value
}

function allowedToolNames(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  const message = 'native-headless: allowedTools must be an array of unique non-empty names'
  if (!Array.isArray(value)) throw new Error(message)
  const names = value.filter((name: unknown): name is string => typeof name === 'string' && name.length > 0)
  if (names.length !== value.length || new Set(names).size !== names.length) throw new Error(message)
  return names
}

/** The three profile values a persona template may reference. */
interface PromptVariableSource {
  readonly model: string
  readonly provider: string
  readonly cwd: string
}

/**
 * Strict prompt variables for one Session's profile configuration.
 *
 * A stored system prompt from before variable interpolation existed keeps its literal
 * `{{model}}` references, so restoring it renders those references with these same values
 * before the drift check.
 * @param config - Session configuration supplying model, provider, and cwd.
 * @returns the variable map handed to prompt rendering and history comparison.
 */
function promptVariables(config: PromptVariableSource): Readonly<Record<string, string>> {
  return { model: config.model, provider: config.provider, cwd: config.cwd }
}

/**
 * Locate the first surviving `system/message` surface node.
 *
 * Surface nodes hold seqs, not message indices: {@link Session.deriveMessages} drops nodes that
 * project to `null`, so its positions cannot address a node.
 * @param session - the Session whose surface is searched.
 * @returns the node's seq, or `undefined` when no system message survives.
 */
function firstSystemNodeSeq(session: Session): SessionSeq | undefined {
  for (const seq of session.surface.nodes) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    if (session.eventAt(seq)?.type === 'system/message') return seq
  }
  return undefined
}

/**
 * Read the text of a stored system node.
 * @param session - the Session holding the node.
 * @param seq - the node's seq, from {@link firstSystemNodeSeq}.
 * @returns the message text, or `undefined` when the node is not a text system message.
 */
function systemNodeText(session: Session, seq: SessionSeq): string | undefined {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const event = session.eventAt(seq)
  if (event?.type !== 'system/message') return undefined
  return messagePlainText(event.data.message)
}

function messagePlainText(message: Pick<UserMessage, 'content'>): string | undefined {
  if (message.content.length === 0) return undefined
  const first = message.content[0]
  return first?.type === 'text' ? first.text : undefined
}

/**
 * Read a stored scheduled-root marker without appending one.
 * `session/root-origin` records only `scheduled`, and events below the fork offset stay on the source.
 * @param events - restored prefix, including not-yet-durable closers.
 * @param inheritedEventCount - first seq owned by this Session.
 * @returns whether this Session, not an inherited source, already has that marker.
 */
function storedScheduledOrigin(events: readonly SessionEvent[], inheritedEventCount: number): boolean {
  return events.some(event => event.seq >= inheritedEventCount && event.type === 'session/root-origin')
}

/**
 * Compare a stored system prompt with the one this configuration produces now.
 *
 * The stored text is interpolated first: a Session written before interpolation renders the
 * placeholders literally, and comparing raw text would reject every such Session. A stored text
 * that does not reference a variable is unaffected.
 * @param stored - the system message text read back from the Session.
 * @param current - the system prompt assembled for this execution.
 * @param variables - values to interpolate into the stored text.
 * @returns whether both texts agree once the stored one is rendered.
 */
const WORK_GUIDANCE_PARAGRAPHS = [
  'You are RedSpark Harness.',
  'Do the work in this order. Read the rules that govern the change and the real entry that runs it. Make the smallest change that is correct. Verify that path and fix what fails. After the check is green, remove duplication. Measure performance and keep a worthwhile improvement. Rerun the affected checks and report what they showed.',
  'Validate data at external boundaries. Trust typed values already checked in this process. Use an existing task tool only when the work is complex.',
]
const SHARED_WORK_GUIDANCE = WORK_GUIDANCE_PARAGRAPHS.join('\n\n')
/** The same guidance as first stored, with single newlines. Reopen keeps this exact block. */
const STORED_NEWLINE_WORK_GUIDANCE = WORK_GUIDANCE_PARAGRAPHS.join('\n')

/** Guidance written before the measured-improvement sentence. Reopen keeps this exact block. */
const STORED_ASKED_PERFORMANCE_GUIDANCE = [
  'You are RedSpark Harness.',
  'Do the work in this order. Read the rules that govern the change and the real entry that runs it. Make the smallest change that is correct. Verify that path and fix what fails. After the check is green, remove duplication. Measure performance only when the task asks for it. Rerun the affected checks and report what they showed.',
  'Validate data at external boundaries. Trust typed values already checked in this process. Use an existing task tool only when the work is complex.',
].join('\n')

const STORED_WORK_GUIDANCE = [SHARED_WORK_GUIDANCE, STORED_NEWLINE_WORK_GUIDANCE, STORED_ASKED_PERFORMANCE_GUIDANCE]

/**
 * Append shared Work guidance for a fresh built-in standard or creation Session.
 * Other presets and Sessions without that built-in mode keep the composed prompt.
 * A stored prompt that already contains one of these blocks keeps that same block.
 * A stored prompt without the block stays unchanged, including an older standard or creation Session.
 * @param prompt - prompt composed from the current profile.
 * @param stored - system text already stored for this Session, when one exists.
 * @param preset - accepted persisted preset, or the live lease id when no fact is stored yet.
 * @returns the prompt to record and send.
 */
export function withFreshWorkIdentity(prompt: string, stored: string | undefined, preset: string | null): string {
  const retained = stored === undefined ? undefined : STORED_WORK_GUIDANCE.find(block => stored.includes(block))
  if (retained !== undefined) return prompt.includes(retained) ? prompt : `${prompt}\n\n${retained}`
  if (stored !== undefined || (preset !== 'standard' && preset !== 'creation')) return prompt
  return prompt.includes(SHARED_WORK_GUIDANCE) ? prompt : `${prompt}\n\n${SHARED_WORK_GUIDANCE}`
}

function sameRenderedPrompt(
  stored: string,
  current: string,
  variables: Readonly<Record<string, string>>,
): boolean {
  if (stored === current) return true
  if (!stored.includes('{{')) return false
  try {
    return interpolatePromptText('stored system prompt', stored, variables) === current
  } catch {
    return false
  }
}

/**
 * Accept a stored system prompt when it equals the current render or one exact legacy render.
 * Any other difference still fails. Interpolation is the only rewriting applied to the stored text.
 * @param stored - system message text read from the Session.
 * @param candidates - current prompt, then the exact historical root-section prompt when it differs.
 * @param variables - profile values interpolated into a stored template.
 * @returns whether the stored text matches one candidate.
 */
export function storedSystemPromptMatches(
  stored: string,
  candidates: readonly string[],
  variables: Readonly<Record<string, string>>,
): boolean {
  return candidates.some(candidate => sameRenderedPrompt(stored, candidate, variables))
}

/** Validate native Program turn settings.
 * @param input - profile settings.
 * @returns explicit workspace, model and execution limits.
 */
export function resolveNativeHeadlessConfig(input: unknown): ResolvedConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('native-headless: configuration must be an object')
  const fields = input as Record<string, unknown>
  for (const key of Object.keys(fields)) {
    if (!['cwd', 'provider', 'model', 'systemPrompt', 'maxSteps', 'builtinTools', 'rootRouteId', 'workspaceRoutes', 'maxTokens', 'reasoningEffort', 'allowedTools', 'workspaceWriteRoot'].includes(key)) throw new Error(`native-headless: unknown configuration field ${key}`)
  }
  const cwd = nonempty(fields.cwd, 'cwd')
  if (!isAbsolute(cwd)) throw new Error('native-headless: cwd must be absolute')
  const maxSteps = fields.maxSteps === undefined ? 4 : fields.maxSteps
  if (typeof maxSteps !== 'number' || !Number.isSafeInteger(maxSteps) || maxSteps <= 0) {
    throw new Error('native-headless: maxSteps must be a positive integer')
  }
  const builtinTools = fields.builtinTools === undefined ? true : fields.builtinTools
  if (typeof builtinTools !== 'boolean') throw new Error('native-headless: builtinTools must be a boolean')
  const rootRouteId = fields.rootRouteId === undefined ? undefined : brandString<NativeRootRouteId>(nonempty(fields.rootRouteId, 'rootRouteId'))
  const workspaceRoutes = fields.workspaceRoutes === undefined ? undefined : resolveWorkspaceRouteConfiguration(fields.workspaceRoutes)
  const maxTokens = fields.maxTokens
  if (maxTokens !== undefined && (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
    throw new Error('native-headless: maxTokens must be a positive integer')
  }
  const reasoningEffort = fields.reasoningEffort === undefined ? undefined : ReasoningEffortId(nonempty(fields.reasoningEffort, 'reasoningEffort'))
  const allowedTools = allowedToolNames(fields.allowedTools)
  const workspaceWriteRoot = fields.workspaceWriteRoot === undefined ? undefined : nonempty(fields.workspaceWriteRoot, 'workspaceWriteRoot')
  if (workspaceWriteRoot !== undefined && !isAbsolute(workspaceWriteRoot)) throw new Error('native-headless: workspaceWriteRoot must be absolute')
  return {
    ...rootRouteId === undefined ? {} : { rootRouteId },
    ...workspaceRoutes === undefined ? {} : { workspaceRoutes },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...allowedTools === undefined ? {} : { allowedTools: Object.freeze([...allowedTools]) },
    ...workspaceWriteRoot === undefined ? {} : { workspaceWriteRoot: resolve(workspaceWriteRoot) },
    cwd: resolve(cwd), provider: nonempty(fields.provider, 'provider'), model: nonempty(fields.model, 'model'),
    systemPrompt: nonempty(fields.systemPrompt, 'systemPrompt'), maxSteps, builtinTools,
  }
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('tool arguments must be a JSON object')
  return value as Record<string, unknown>
}

function toolArguments(raw: string, name: string): { path: string; content?: string } {
  const value = object(JSON.parse(raw) as unknown)
  for (const key of Object.keys(value)) {
    if (key !== 'path' && (name !== 'write_file' || key !== 'content')) throw new Error(`unexpected tool argument ${key}`)
  }
  const path = nonempty(value.path, 'tool path')
  if (name === 'write_file') {
    if (typeof value.content !== 'string') throw new Error('native-headless: tool content must be a string')
    return { path, content: value.content }
  }
  return { path }
}

function approvalParameters(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(approvalParameters).join(',')}]`
  const entries = Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${approvalParameters(item)}`).join(',')}}`
}

function hasApprovalGrant(events: readonly SessionEvent[], id: SessionId, scopeKey: string): boolean {
  for (const event of events) {
    if (event.type !== 'native-approval/decided' || event.data.sessionGrant === undefined) continue
    const grant = object(event.data.sessionGrant)
    if (Object.keys(grant).some(key => key !== 'sessionId' && key !== 'scopeKey')
      || typeof grant.sessionId !== 'string' || grant.sessionId.length === 0
      || typeof grant.scopeKey !== 'string' || !/^[a-f0-9]{64}$/u.test(grant.scopeKey)
      || event.data.policy !== 'ask' || event.data.outcome !== 'allowed-once') {
      throw new Error('native-headless: invalid durable Session approval grant')
    }
    if (grant.sessionId === id && grant.scopeKey === scopeKey) return true
  }
  return false
}

/** Settlement policies observe the model's raw argument text when it is not valid JSON. */
function settlementArguments(raw: string): unknown {
  try { return JSON.parse(raw) as unknown }
  catch (_invalidJson: unknown) { return raw }
}

function codeProgram(raw: string): string {
  const value = object(JSON.parse(raw) as unknown)
  for (const key of Object.keys(value)) {
    if (key !== 'program') throw new Error(`unexpected run_code argument ${key}`)
  }
  if (typeof value.program !== 'string') throw new Error('native-headless: run_code program must be a string')
  return value.program
}

function cancellationCause(value: unknown): TurnEndCancelCause {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { kind: 'disposed' }
  const cause = value as Record<string, unknown>
  switch (cause.kind) {
    case 'user':
    case 'parent':
    case 'disposed':
      return { kind: cause.kind }
    case 'hook':
      return typeof cause.reason === 'string' ? { kind: 'hook', reason: cause.reason } : { kind: 'disposed' }
    default:
      return { kind: 'disposed' }
  }
}

function parseArgs(args: readonly string[]): { prompt: string; resume?: ReturnType<typeof SessionId>; preset?: string } {
  const rest = [...args]
  let resume: ReturnType<typeof SessionId> | undefined
  let preset: string | undefined
  while (rest[0] === '--resume' || rest[0] === '--preset') {
    const flag = rest[0]
    const value = rest[1]
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      throw new Error(flag === '--resume'
        ? 'native-headless: --resume needs a Session id'
        : 'native-headless: --preset needs a preset id')
    }
    if (flag === '--resume') resume = SessionId(value)
    else preset = value
    rest.splice(0, 2)
  }
  if (resume !== undefined && preset !== undefined) throw new Error('native-headless: --preset is fresh-only')
  return {
    prompt: rest.join(' '),
    ...resume === undefined ? {} : { resume },
    ...preset === undefined ? {} : { preset },
  }
}

function imageReferences(...contents: readonly (readonly ContentBlock[])[]): readonly ImageAttachmentRef[] {
  const references = new Map<string, ImageAttachmentRef>()
  const visit = (blocks: readonly ContentBlock[]): void => {
    for (const block of blocks) {
      switch (block.type) {
        case 'image':
          references.set(block.attachment.attachmentId, block.attachment)
          break
        case 'tool-result':
          visit(block.content)
          break
        default:
          break
      }
    }
  }
  for (const content of contents) visit(content)
  return [...references.values()]
}

/** The error result a denied or refused application builtin records. */
function builtinDenial(reason: string): NativeToolResult {
  return { content: [{ type: 'text', text: reason }], isError: true, error: { name: 'HarnessError', code: 'TOOL_INTERCEPTED' } }
}

/** The model-visible text a closed approval outcome produces for one builtin call. */
function approvalRefusalText(name: string, outcome: Exclude<NativeApprovalOutcome, 'allowed-once'>): string {
  switch (outcome) {
    case 'rejected': return `the user rejected tool "${name}"`
    case 'cancelled': return `approval for tool "${name}" was cancelled`
    case 'unavailable': return `tool "${name}" requires approval, but no approval channel is available`
    default: return assertNever(outcome, 'NativeApprovalOutcome')
  }
}

/** Failure used only to project a closed approval outcome into one tool result. */
class NativeApprovalRejection extends Error {
  constructor(readonly outcome: Exclude<NativeApprovalOutcome, 'allowed-once'>, toolName: string) {
    super(`native-headless: tool ${toolName} approval ${outcome}`)
    this.name = 'NativeApprovalRejection'
  }
}

/** Read abort after an await. The flag can change while this turn is suspended. */
function readAbortFlag(current: AbortSignal): boolean {
  return current.aborted
}

/** Throw a recorded failure without dropping a non-Error cause. */
function thrownError(value: unknown): Error {
  if (value instanceof Error) return value
  return new Error(typeof value === 'string' ? value : 'native-headless: turn failed', { cause: value })
}

/**
 * Report whether `error` is the abort reason already owned by `signal`.
 * The continuation driver treats that exact reason, and an AbortError wrapping it, as an expected interruption.
 * @param signal - turn signal.
 * @param error - failure recorded while the turn was aborting.
 * @returns true when throwing the signal preserves the reason the driver already recognizes.
 */
function isActiveAbort(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted && (error === signal.reason
    || (error instanceof Error && error.name === 'AbortError' && error.cause === signal.reason))
}

/** One profile-owned application; the host cancels admitted work before releasing its Providers. */
export class NativeHeadlessApplication implements NativeApplication {
  /** Exact Program operations over its own Agent and Session writers. */
  readonly rootExecution: NativeRootExecutionOperations
  private readonly executions = new Map<ReturnType<typeof SessionId>, {
    execution: NativeAgentExecution
    unregister: () => Promise<void>
    interactionRoot: NativeAgent
    presetLease?: NativeAgentPresetLease
    route: Readonly<NativeRootRoute>
  }>()
  private readonly rootOwnerBindings = new WeakMap<NativeActiveSessionOwner, {
    readonly agent: NativeAgent
    readonly sessionId: SessionId
    readonly route: Readonly<NativeRootRoute>
    retirement?: Promise<void>
  }>()
  private readonly idleRetirements = new Map<SessionId, {
    readonly owner: NativeActiveSessionOwner
    readonly route: Readonly<NativeRootRoute>
    readonly promise: Promise<void>
  }>()
  private readonly retiringSessions = new Map<SessionId, NativeRootRouteId>()
  private readonly workspaceRoutes: NativeWorkspaceRoutes
  private readonly routeAdmissions = new Map<SessionId, Readonly<NativeRootRoute>>()
  private readonly storageMutations = new Map<SessionId, { readonly route: Readonly<NativeRootRoute>; readonly done: Promise<unknown> }>()
  private readonly storageRequests = new Set<Promise<unknown>>()
  private readonly storageCleanupFailures: unknown[] = []
  private readonly presetSelections = new Set<SessionId>()
  private readonly rootAdmissions = new Map<SessionId, Promise<void>>()
  private readonly presetCleanups = new Set<Promise<void>>()
  private readonly presetCleanupFailures: unknown[] = []
  private disposal: Promise<void> | undefined
  private readonly restrictedDelegationTools = new WeakMap<NativeAgent, ReadonlyMap<string, readonly string[]>>()
  private readonly activeSessions = new Map<ReturnType<typeof SessionId>, Session>()
  private readonly continuationOwners = new Map<ReturnType<typeof SessionId>, NativeContinuationSession>()
  private readonly stagedFileSessions = new Map<SessionId, NativeStagedFileSession>()
  private readonly stagedFileAdmissionOutcomes = new WeakMap<NativeStagedFileAdmission,
    () => 'accepted' | 'refused' | 'uncertain' | undefined>()
  private readonly seededContinuations = new WeakSet<NativeContinuationSession>()
  private readonly continuationRuntime: NativeContinuationRuntime
  private readonly noticeWakes = new Set<Promise<NativeTurnResult>>()
  private readonly noticeFailures: unknown[] = []
  private readonly activeOwners = new WeakMap<NativeContinuationSession, ActiveOwnerRegistration>()
  private readonly rootEpochs = new Map<SessionId, { owner: NativeContinuationSession; activation: NativeContinuationActivation }>()
  private readonly rootInterruptions = new WeakMap<NativeAgentExecution, number>()
  private readonly settledRoots = new WeakMap<NativeAgentExecution, NativeTurnResult>()
  private readonly rootChunkObservers = new WeakMap<NativeContinuationSession, Set<(chunk: StreamChunk) => void>>()
  private readonly rootOperations = new Map<Promise<unknown>, NativeAgent>()
  private readonly rootForks = new Set<Promise<SessionId>>()
  private readonly operationCancellation = new AbortController()
  private readonly currentTurns = new Map<NativeContinuationSession, { preparingStep: boolean; release?: () => void }>()
  private readonly sessionPolicies = new WeakMap<Session, PinnedPolicySnapshot>()
  private readonly sessionBaselinePolicies = new WeakSet<Session>()

  constructor(
    private readonly context: NativeContext,
    private readonly fs: import('@redspark/rsh-fs/native').FileSystemOperations,
    private readonly storage: NativeSessionPersistenceOperations,
    private readonly modelExecution: NativeModelExecution,
    private readonly config: ResolvedConfig,
    private readonly agents: NativeAgentRegistry,
    private readonly tools: NativeToolRegistry | undefined,
    private readonly promptSections: NativePromptRegistry | undefined,
    private readonly sandboxPolicy: SessionSandboxPolicy | undefined,
    private readonly approval: NativeApprovalServiceDefinition | undefined,
    private readonly codeRuntime: NativeCodeRuntime | undefined,
    private readonly timeContext: NativeTimeContext | undefined,
    private readonly tmuxContext: NativeTmuxContext | undefined,
    private readonly sessionExecution?: NativeSessionExecutionOperations,
    private readonly activeSessionRegistry?: NativeActiveSessionOperations,
    private readonly modelSelection?: NativeModelSelectionOperations,
    private readonly defaultModelSelection?: () => Pick<LlmCallConfig, 'provider' | 'model' | 'reasoningEffort'> | undefined,
    private readonly agentPresets?: NativeAgentPresetOperations,
    workspaceRegistry?: WorkspaceRegistry,
    private readonly executionScope: NativeScope = context.scope,
    private readonly agentInstructions?: NativeAgentInstructions,
    private readonly attachments?: AttachmentOperations,
    private readonly requestContexts?: NativeRequestContexts,
    private readonly sessionReference?: NativeSessionReferenceOperations,
    private readonly promptToolPreparation?: NativePromptToolPreparation,
    private readonly rsiPolicy?: NativeRsiPolicy,
    private readonly taskEvidence?: NativeTaskEvidence,
  ) {
    const route = resolveRootRoute(config)
    this.workspaceRoutes = new NativeWorkspaceRoutes(route, config.workspaceRoutes, workspaceRegistry, fs, sandboxPolicy, context.signal,
      id => [...this.executions.entries()].some(([sessionId, owned]) => owned.route.id === id
        && !this.canReleaseIdleExecution(sessionId, owned))
        || [...this.routeAdmissions.values()].some(admitted => admitted.id === id)
        || [...this.storageMutations.values()].some(mutation => mutation.route.id === id))
    const resolveRoute: NativeRootExecutionOperations['resolve'] = (id) => {
      if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
      return this.workspaceRoutes.resolve(id)
    }
    const captureRoot = (owner: NativeActiveSessionOwner) => {
      const resident = this.continuationOwners.get(owner.session.id)
      const owned = this.executions.get(owner.session.id)
      if (owned?.execution.agent !== owner.agent || owner.invocation !== 'root' || !owner.writerAvailable || resident === undefined
        || this.activeOwners.get(resident)?.owner !== owner || this.agents.get(owner.agent.id) !== owner.agent) {
        throw new Error('native-headless: root route requires the exact attached root owner')
      }
      return owned
    }
    this.rootExecution = Object.freeze({
      stagedFiles: Object.freeze({
        stageStream: (request: {
          readonly route: NativeRootRouteId
          readonly id: SessionId
          readonly data: AsyncIterable<Uint8Array>
          readonly name?: string
        }, signal: AbortSignal) =>
          this.trackStorageRequest(() => this.stageFileStream(request, signal)),
        stageEncoded: (request: {
          readonly route: NativeRootRouteId
          readonly id: SessionId
          readonly data: string
          readonly name?: string
        }, signal: AbortSignal) =>
          this.trackStorageRequest(() => this.stageEncodedFile(request, signal)),
        prepare: (request: {
          readonly owner: NativeActiveSessionOwner
          readonly receiptIds: readonly NativeStagedFileReceiptId[]
          readonly signal: AbortSignal
          readonly createMessage: (files: readonly NativeStagedFileBlock[]) => UserMessage
        }) =>
          this.prepareStagedFiles(request, 'next-turn'),
        enqueue: (request: {
          readonly owner: NativeActiveSessionOwner
          readonly receiptIds: readonly NativeStagedFileReceiptId[]
          readonly target: 'next-turn' | 'next-step'
          readonly wake: boolean
          readonly signal: AbortSignal
          readonly createMessage: (files: readonly NativeStagedFileBlock[]) => UserMessage
        }) => this.enqueueStagedFiles(request),
      }),
      ...storage.deletions === undefined ? {} : { deletions: {
        list: (request: { readonly route: NativeRootRouteId; readonly limit: number }, signal: AbortSignal) =>
          this.trackStorageRequest(() => this.listStoredDeletions(request, signal)),
        delete: (request: { readonly route: NativeRootRouteId; readonly id: SessionId }, signal: AbortSignal) =>
          this.trackStorageRequest(() => this.deleteStoredSession(request, signal)),
        restore: (request: { readonly route: NativeRootRouteId; readonly id: SessionDeletionId }, signal: AbortSignal) =>
          this.trackStorageRequest(() => this.restoreStoredSession(request, signal)),
      } },
      ready: (signal: AbortSignal) => Promise.resolve().then(() => {
        signal.throwIfAborted()
        this.context.signal.throwIfAborted()
        if (this.disposal !== undefined) throw new Error('native-headless: application is disposed')
      }),
      resolve: resolveRoute,
      workspaceRoutes: () => this.workspaceRoutes.list(),
      selectWorkspace: (request, signal) => this.workspaceRoutes.select(request.baseRoute, request.workspaceId, signal, request.trusted),
      ...config.workspaceRoutes === undefined ? {} : {
        createWorkspaceRoute: (request: {
          readonly baseRoute: NativeRootRouteId
          readonly path: string
          readonly trusted?: boolean
        }, signal: AbortSignal) => {
          resolveRoute(request.baseRoute)
          return this.workspaceRoutes.createWorkspace(request.baseRoute, request.path, signal, request.trusted)
        },
      },
      releaseWorkspace: async (id, signal) => {
        signal.throwIfAborted()
        await this.workspaceRoutes.release(id, async (route) => {
          const idle = [...this.executions.entries()].filter(([, owned]) => owned.route === route)
          for (const [sessionId] of idle) this.retiringSessions.set(sessionId, route.id)
          const results = await Promise.allSettled(idle.map(async ([sessionId, owned]) => {
            try { await owned.unregister() } finally {
              if (this.executions.get(sessionId) !== owned) this.retiringSessions.delete(sessionId)
            }
          }))
          const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
          if (failures.length > 0) throw new AggregateError(failures, 'native-headless: Workspace execution cleanup failed')
        })
        for (const [sessionId, retirement] of this.idleRetirements) {
          if (retirement.route.id === id) {
            this.idleRetirements.delete(sessionId)
          }
        }
        for (const [sessionId, route] of this.retiringSessions) {
          if (route === id) this.retiringSessions.delete(sessionId)
        }
      },
      capture: (owner: NativeActiveSessionOwner) => captureRoot(owner).route,
      cancel: (owner: NativeActiveSessionOwner) => captureRoot(owner).unregister(),
      releaseIdle: (request, signal) => {
        try { return this.releaseIdleRoot(request, signal) }
        catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error('native-headless: idle retirement failed', { cause: error }))
        }
      },
      execute: (request, signal) => {
        resolveRoute(request.route)
        return this.executeRootTurn(request, signal)
      },
      settle: (request, signal) => {
        resolveRoute(request.route)
        if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
        return this.waitRootSettlement(request.id, signal)
      },
      maintenance: (request, operation, signal) => {
        resolveRoute(request.route)
        return this.executeSessionOperation(request, operation, signal)
      },
      fork: (request, signal) => {
        resolveRoute(request.route)
        const pending = this.forkRootSession(request, signal)
        this.rootForks.add(pending)
        void pending.then(() => { this.rootForks.delete(pending) }, () => { this.rootForks.delete(pending) })
        return pending
      },
      selectPreset: (request, signal) => {
        resolveRoute(request.route)
        return this.selectRootPreset(request, signal)
      },
      ...this.promptToolPreparation === undefined ? {} : { promptToolPreparation: this.promptToolPreparation },
    } satisfies NativeRootExecutionOperations)
    this.continuationRuntime = new NativeContinuationRuntime({
      storage, agents, configuration: agent => this.executionConfig(agent), lifetime: context.signal,
      observe: async (id, signal) => {
        const owner = this.continuationOwners.get(id)
        if (owner === undefined) return undefined
        if (owner.isClosing) { await owner.close(); return undefined }
        const stored = await owner.read(signal)
        return { header: owner.session.header, events: stored.events,
          inheritedEventCount: owner.writer.inheritedEventCount, defaults: { ...this.executionConfigFor(id) } }
      },
      closing: owner => this.releaseActiveOwner(owner),
      acquire: (id, scope, parent) => {
        const restricted = this.restrictedDelegationTools.get(parent)
        return this.withExecution(id, (execution) => {
          const owned = this.executions.get(id)
          if (owned === undefined) throw new Error('native-headless: acquired continuation Agent is not registered')
          if (restricted !== undefined) this.restrictedDelegationTools.set(execution.agent, restricted)
          return Promise.resolve({ execution, preset: owned.presetLease?.id ?? null, release: async () => {
            try { await owned.unregister() } finally {
              if (this.executions.get(id) === owned) this.executions.delete(id)
              this.continuationOwners.delete(id)
            }
          } })
        }, scope, parent)
      },
      run: (request, owner, agent, initial, ready, signal) => {
        const { initialize, ...turnRequest } = request
        const resolvedTurnConfig: ResolvedConfig = { ...config, ...request.config }
        const turnConfig: ResolvedConfig = request.delegationContext === undefined ? resolvedTurnConfig : {
          ...resolvedTurnConfig, allowedTools: request.delegationContext.toolNames,
          builtinTools: resolvedTurnConfig.builtinTools && request.delegationContext.builtinToolNames.length > 0,
        }
        return this.runTurn({ ...turnRequest, resume: !initial,
          ...initial && initialize !== undefined ? { initialize } : {}, onReady: () => { ready() } },
        request.id, agent, signal, turnConfig, undefined, owner, 'delegated')
      },
      maintenance: (request, owner, agent, operation, signal) => {
        const live = this.activeOwners.get(owner)?.owner
        if (live !== undefined) return this.runAttachedSessionOperation(live, operation, signal, 'delegated')
        return this.agents.execution(agent).runMaintenance(async (admitted) => {
          const maintenanceSignal = AbortSignal.any([admitted, signal])
          maintenanceSignal.throwIfAborted()
          let result: { value: Awaited<ReturnType<typeof operation>> } | undefined
          const resolvedTurnConfig: ResolvedConfig = { ...config, ...request.config }
          const turnConfig: ResolvedConfig = request.delegationContext === undefined ? resolvedTurnConfig : {
            ...resolvedTurnConfig, allowedTools: request.delegationContext.toolNames,
            builtinTools: resolvedTurnConfig.builtinTools && request.delegationContext.builtinToolNames.length > 0,
          }
          await this.runTurn({ ...request, resume: true }, request.id, agent, maintenanceSignal,
            turnConfig, undefined, owner, 'delegated', false, async (active, activeSignal) => {
              result = { value: await operation(active, activeSignal) }
            })
          if (result === undefined) throw new Error('native-headless: delegated maintenance did not run')
          return result.value
        })
      },
      deliver: (sender, session, id, message, target, wake, signal) =>
        this.deliverContinuationInput(sender, session, id, message, target, wake, signal),
    })
  }

  private async target(path: string, root: FsTarget, signal: AbortSignal, cwd: string): Promise<FsTarget> {
    const target = await this.fs.resolve(path, { cwd, signal })
    if (!this.fs.contains(root, target)) throw new FsError(`path outside workspace: ${path}`, 'FS_SANDBOX_DENIED')
    return target
  }

  private async attachedFile(session: Session, path: string, cwd: string, signal: AbortSignal): Promise<FileAttachmentRef | undefined> {
    if (this.attachments === undefined) return undefined
    const refs = fileAttachmentsIn(session.deriveMessages())
    if (refs.length === 0) return undefined
    const requested = await this.fs.resolve(path, { cwd, signal })
    for (const ref of refs) {
      const hostPath = this.attachments.fileHostPath(ref)
      const executionPath = hostPath === undefined ? undefined : this.fs.processPathFromHostPath(hostPath)
      if (executionPath === undefined) continue
      const admitted = await this.fs.resolve(executionPath, { cwd, signal })
      if (admitted.targetKey === requested.targetKey) return ref
    }
    return undefined
  }

  private async readAttachedFile(ref: FileAttachmentRef, signal: AbortSignal): Promise<string> {
    const attachments = this.attachments
    if (attachments === undefined) throw new Error('native-headless: attachment provider is unavailable')
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
    let text = ''
    for await (const chunk of attachments.readFileStream(ref, signal)) text += decoder.decode(chunk, { stream: true })
    return text + decoder.decode()
  }

  private async execute(call: ToolCallBlock, args: ReturnType<typeof toolArguments>, target: FsTarget, actor: object, session: Session,
    signal: AbortSignal, cwd: string, workspaceWriteRoot?: string, publicationRoot?: string): Promise<string> {
    if (call.name !== 'read_file' && call.name !== 'write_file') throw new Error(`unknown tool ${call.name}`)
    if (call.name === 'read_file') {
      const info = await this.fs.stat(target, signal)
      if (info === undefined) {
        this.context.events.emit(this.context.scope, 'fs/observed', target, { kind: 'absent' }, actor)
        throw new FsError(`file not found: ${args.path}`, 'FS_NOT_FOUND')
      }
      const text = await this.fs.readText(target, signal)
      this.context.events.emit(this.context.scope, 'fs/observed', target, { kind: 'present', version: info.version }, actor)
      return text
    }
    if (workspaceWriteRoot !== undefined) {
      const writeRoot = await this.fs.resolve(workspaceWriteRoot, { cwd, signal })
      if (!this.fs.contains(writeRoot, target)) throw new FsError(`write path outside authorized root: ${args.path}`, 'FS_SANDBOX_DENIED')
    }
    const intent = await this.context.events.waterfall(
      this.context.scope, 'fs/write-intent', (): FsWriteIntent => ({ kind: 'createIfAbsent' }), target, actor,
    )
    const outcome = await this.fs.writeText(target, args.content ?? '', intent, signal, this.sandboxPolicy?.resolve({ session }),
      publicationRoot)
    this.context.events.emit(this.context.scope, 'fs/observed', target, { kind: 'present', version: outcome.version }, actor)
    return `${outcome.operation}: ${args.path}`
  }

  /**
   * Ask the pre-tool interception points about one application builtin.
   * @param facts - builtin invocation facts shared with Registry calls.
   * @param requestApproval - the turn's approval channel for an `ask` answer.
   * @param signal - turn cancellation.
   * @returns the admitted arguments, or the denial to record instead of running the body.
   */
  private async admitBuiltin(
    facts: NativeToolPreCallInput,
    requestApproval: (request: NativeToolApprovalRequest) => Promise<NativeApprovalOutcome>,
    signal: AbortSignal,
  ): Promise<{ admitted: unknown; denial?: never } | { denial: NativeToolResult; admitted?: never }> {
    const tools = this.tools
    if (tools === undefined) return { admitted: facts.arguments }
    const decision = await tools.decideBeforeCall(facts, facts.arguments)
    signal.throwIfAborted()
    switch (decision.kind) {
      case 'allow':
        return { admitted: decision.arguments ?? facts.arguments }
      case 'deny':
        return { denial: builtinDenial(decision.reason) }
      case 'ask': {
        const outcome = await requestApproval({
          agent: facts.agent, session: facts.session, callId: facts.callId, toolName: facts.name, signal,
          ...decision.reason === undefined ? {} : { reason: decision.reason },
        })
        return outcome === 'allowed-once' ? { admitted: facts.arguments } : { denial: builtinDenial(approvalRefusalText(facts.name, outcome)) }
      }
      default: return assertNever(decision, 'NativeToolPreDecision')
    }
  }

  /**
   * Run one application builtin body with the arguments a pre-tool decision admitted.
   * @param call - the model's tool-call block, used for its own argument text.
   * @param admitted - parsed arguments the pre-tool point admitted, possibly rewritten.
   * @param scope - turn facts the body needs: workspace root, approval channel and policy.
   * @returns the outcome the post-tool interception point observes.
   */
  private async runBuiltin(
    call: ToolCallBlock,
    admitted: unknown,
    scope: {
      readonly agent: NativeAgent
      readonly session: Session
      readonly signal: AbortSignal
      readonly root: FsTarget
      /** Turn cwd and write root resolved for this exact invocation. */
      readonly cwd: string
      readonly workspaceWriteRoot: string | undefined
      readonly authorize: (request: NativeToolApprovalRequest) => Promise<NativeToolAuthorization>
      readonly executionPolicy: ReturnType<typeof nativeSessionExecutionPolicy>
      readonly beforeBody?: () => Promise<void>
    },
  ): Promise<NativeToolResult> {
    const { session, signal, root, executionPolicy, cwd, workspaceWriteRoot } = scope
    if (this.codeRuntime !== undefined && call.name === 'run_code') {
      if (scope.beforeBody !== undefined) await scope.beforeBody()
      const outcome = await this.executeCode(call, session, signal)
      return {
        content: [{ type: 'text', text: outcome.text }], isError: outcome.error !== undefined,
        ...outcome.error === undefined ? {} : { error: outcome.error },
      }
    }
    if (call.name === 'read_file' || call.name === 'write_file') {
      const args = toolArguments(JSON.stringify(admitted), call.name)
      const attached = call.name === 'read_file' ? await this.attachedFile(session, args.path, cwd, signal) : undefined
      if (attached !== undefined) {
        if (scope.beforeBody !== undefined) await scope.beforeBody()
        return { content: [{ type: 'text', text: await this.readAttachedFile(attached, signal) }], isError: false }
      }
      const target = await this.target(args.path, root, signal, cwd)
      let authorization: NativeToolAuthorization = undefined
      if (call.name === 'write_file' && (this.approval !== undefined || executionPolicy !== undefined)) {
        authorization = await scope.authorize({ agent: scope.agent, session, callId: call.id, toolName: call.name, signal,
          sessionGrant: { parameters: Object.freeze({ path: args.path, content: args.content ?? '' }),
            context: { kind: 'filesystem-mutation', cwdKey: root.targetKey, targetKey: target.targetKey,
              displayPath: target.displayPath } },
          reason: 'Writing a file changes the selected workspace.' })
      }
      if (scope.beforeBody !== undefined) await scope.beforeBody()
      return { content: [{ type: 'text', text: await this.execute(call, args, target, scope.agent, session, signal,
        cwd, workspaceWriteRoot, authorization?.publicationRoot) }], isError: false }
    }
    throw new HarnessError(`native-headless: builtin tool ${call.name} has no body`, 'TOOL_DENIED')
  }

  /**
   * Ask the post-tool interception points about one application builtin outcome.
   * @param facts - builtin invocation facts shared with Registry calls.
   * @param result - outcome the builtin produced or the denial that replaced it.
   * @returns the result to record, with decision contexts retained on it.
   */
  private async interceptBuiltinOutcome(
    facts: NativeToolPreCallInput, result: NativeToolResult,
  ): Promise<NativeToolResult> {
    return this.tools === undefined ? result : this.tools.decideAfterCall(facts, result)
  }

  /** Run code through the profile-selected Provider and convert a program failure into one tool failure. */
  private async executeCode(
    call: ToolCallBlock, session: Session, signal: AbortSignal,
  ): Promise<{ text: string; error?: { name: string; code: string } }> {
    const runtime = this.codeRuntime
    if (runtime === undefined) throw new Error('native-headless: run_code requires a code runtime')
    const sessionPolicy = this.sandboxPolicy?.resolve({ session })
    if (runtime.isolation !== 'process-sandbox'
      && (sessionPolicy !== undefined ? sessionPolicy.mode !== 'danger-full-access' : this.fs.sandboxMode !== undefined)) {
      throw new Error('native-headless: restricted file policy requires a process-sandbox code runtime')
    }
    const result = await runtime.run({ program: codeProgram(call.arguments), bindings: [], signal, session })
    if (result.error === undefined) return { text: JSON.stringify(result) }
    return {
      text: JSON.stringify(result),
      error: { name: 'NativeCodeRuntimeError', code: `CODE_RUNTIME_${result.error.kind.toUpperCase().replaceAll('-', '_')}` },
    }
  }

  /**
   * Install admission tools, compose the system prompt, and keep that registration only when it matches.
   * A mismatch or composition failure rolls back a registration this call created.
   * @param agent - live Agent whose prompt is sampled.
   * @param invocation - root or delegated admission.
   * @param rootOrigin - requested or stored scheduled origin; interactive admissions omit it.
   * @param messages - derived history compared with the composed prompt.
   * @param failure - exact resume or fork refusal.
   * @param config - profile prompt and render variables.
   * @param promptContext - section render variables and tool constraints.
   * @param preset - accepted persisted preset, or the lease id when admission has no stored fact.
   */
  private async retainAdmissionPrompt(
    agent: NativeAgent,
    invocation: 'root' | 'delegated',
    rootOrigin: 'scheduled' | undefined,
    messages: readonly Message[],
    failure: string,
    config: Readonly<Config>,
    promptContext: Parameters<NativePromptRegistry['render']>[1],
    preset: string | null,
  ): Promise<void> {
    const rollback = this.promptToolPreparation?.prepare(agent, rootOrigin === 'scheduled'
      ? { invocation, rootOrigin: 'scheduled' } : { invocation })
    const rollbackAfter = async (error: unknown): Promise<never> => {
      if (rollback === undefined) throw error
      try { await rollback() }
      catch (cleanup: unknown) {
        throw new AggregateError([error, cleanup], 'native-headless: prompt tool rollback failed')
      }
      throw error
    }
    const priorSystem = messages.findLast(message => message.role === 'system')
    const priorText = priorSystem?.content[0]?.type === 'text' ? priorSystem.content[0].text : undefined
    let candidates: readonly string[]
    try {
      candidates = await this.admissionPromptCandidates(
        agent.scope, config.systemPrompt, promptContext, priorText, preset, promptVariables(config))
    } catch (error: unknown) {
      return rollbackAfter(error)
    }
    if (priorSystem !== undefined && (priorSystem.content[0]?.type !== 'text'
      || !storedSystemPromptMatches(priorSystem.content[0].text, candidates, promptVariables(config)))) {
      await rollbackAfter(new Error(failure))
    }
  }

  /**
   * Assemble the model-visible system prompt.
   * A complete section replaces the application base prompt.
   * @param scope - consuming Agent scope.
   * @param base - application prompt used when no complete section is visible.
   * @param context - render variables and tool constraints.
   * @returns the prompt recorded before the request.
   */
  private async admissionPromptCandidates(
    scope: NativeScope,
    base: string,
    context: Parameters<NativePromptRegistry['render']>[1],
    stored: string | undefined,
    preset: string | null,
    variables: Readonly<Record<string, string>>,
  ): Promise<readonly string[]> {
    const current = withFreshWorkIdentity(await this.composedSystemPrompt(scope, base, context), stored, preset)
    if (stored === undefined || storedSystemPromptMatches(stored, [current], variables)) return [current]
    const extras = this.promptSections?.legacyRootAdditions(scope) ?? []
    if (extras.length === 0) return [current]
    const legacy = withFreshWorkIdentity(
      await this.composedSystemPrompt(scope, base, context, extras), stored, preset)
    return legacy === current ? [current] : [current, legacy]
  }

  private async composedSystemPrompt(
    scope: NativeScope,
    base: string,
    context: Parameters<NativePromptRegistry['render']>[1],
    additional: readonly NativePromptSection[] = [],
  ): Promise<string> {
    const sections = this.promptSections
    if (sections === undefined) return base
    const additions = await sections.render(scope, context, additional)
    if (sections.hasCompleteSection(scope)) return additions
    return additions === '' ? base : `${base}\n\n${additions}`
  }

  /** Execute one turn after its native Agent lifecycle is visible. */
  private async runTurn(
    request: NativeTurnRequest & Pick<NativeSessionDelegation, 'initialize' | 'onReady' | 'delegationContext'>,
    id: ReturnType<typeof SessionId>,
    agent: NativeAgent,
    signal: AbortSignal,
    config: Readonly<Config>,
    lineage?: { readonly parentSession: ReturnType<typeof SessionId>; readonly delegationDepth: number },
    resident?: NativeContinuationSession,
    invocation: 'root' | 'delegated' = 'root',
    rootDriven = false,
    operation?: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<void>,
    rootObservation?: RootTurnObservation,
    forkSeed?: NativeRootForkSeed,
  ): Promise<NativeTurnResult> {
    const rootExecution = invocation === 'root' && operation === undefined ? this.agents.execution(agent) : undefined
    const onRootAbort = (): void => {
      if (rootExecution !== undefined) {
        this.rootInterruptions.set(rootExecution, (this.rootInterruptions.get(rootExecution) ?? 0) + 1)
      }
    }
    if (rootExecution !== undefined) {
      if (readAbortFlag(signal)) onRootAbort()
      else signal.addEventListener('abort', onRootAbort, { once: true })
    }
    try {
      if (forkSeed !== undefined && recordedOneShotWritableRoots(forkSeed.events)) {
        throw new Error('native-headless: a fork cannot inherit expired one-shot writable roots')
      }
      const promptContext = {
        ...config.allowedTools === undefined ? {} : { allowedTools: config.allowedTools },
        variables: promptVariables(config),
      }
      const root = await this.fs.resolve(config.cwd, { signal })
      const rootInfo = await this.fs.stat(root, signal)
      if (rootInfo?.type !== 'directory') throw new Error('native-headless: cwd must be a directory')
      if (rootObservation !== undefined && (rootObservation.retainForDelivery !== undefined
        || rootObservation.matchesReviewWorkspace !== undefined)) {
        if (rootObservation.verifyDeliveryDirectories === undefined) {
          const writeRoot = rootObservation.retainForDelivery === undefined ? undefined : config.workspaceWriteRoot
          const verify = await pinDeliveryDirectories(this.fs, config.cwd, root, writeRoot, signal)
          rootObservation.verifyDeliveryDirectories = async (signal, resolvedWorkspace) => {
            await verify(signal, resolvedWorkspace)
            if (rootObservation.matchesReviewWorkspace?.(root.targetKey) === false) {
              throw new Error('native-headless: intermediateReview workspace differs from the admitted workspace')
            }
          }
        }
        await rootObservation.verifyDeliveryDirectories(signal, root)
      }
      const constructorEvents: SessionEvent[] = []
      const creationPreset = this.executions.get(id)?.presetLease?.id
      const fresh = resident === undefined && !request.resume ? Session.create(id, forkSeed?.events, {
        version: SESSION_FORMAT_VERSION, id, createdAt: Date.now(), cwd: config.cwd, isSeeded: forkSeed !== undefined,
        delegationDepth: lineage?.delegationDepth ?? 0,
        ...creationPreset === undefined ? {} : { agentPreset: creationPreset },
        ...lineage === undefined ? {} : { parentSession: lineage.parentSession, origin: 'subagent' },
        ...forkSeed === undefined ? {} : { parentSession: forkSeed.source },
      }, forkSeed === undefined ? undefined : SessionLogOffset(forkSeed.events.length),
      (event) => { constructorEvents.push(event) }) : undefined
      if (fresh !== undefined && forkSeed !== undefined && invocation !== 'delegated') {
        await this.retainAdmissionPrompt(agent, invocation,
          request.rootOrigin === 'scheduled' ? 'scheduled' : undefined,
          fresh.deriveMessages(), 'native-headless: fork source systemPrompt differs from profile configuration',
          config, promptContext, foldNativeAgentPresetFacts(fresh.header, [...forkSeed.events, ...constructorEvents]).preset)
      }
      const writer = resident?.writer ?? (fresh !== undefined
        ? await this.storage.create(fresh.header, { signal, inheritedEventCount: fresh.inheritedEventCount })
        : await this.storage.open(id, 'write', { signal }))
      let session: Session
      let releaseExecution: (() => Promise<void>) | undefined
      const pending: SessionEvent[] = []
      let restoredPrefix: SessionEvent[] = []
      let policyEvents: readonly SessionEvent[] = []
      let owner: NativeContinuationSession
      let releaseObservation: (() => void) | undefined
      let seedResident = false
      let activeOwner: NativeProgramActiveSession | undefined
      let activePreparedStep: NativePreparedModelStep | undefined
      const toolSnapshots: NativeToolExecutionSnapshot[] = []
      let turnOwnership: { preparingStep: boolean; release?: () => void } | undefined
      let acceptedPreset: string | null = null
      let closersToAppend: SessionEvent[] = []
      let turn = 1
      let settledAnswer: string | undefined
      let concludedByTool = false
      const turnConcludedByTool = (): boolean => concludedByTool
      let admissionInvalidated = false
      const isAdmissionInvalidated = (): boolean => admissionInvalidated
      let exitCode = 1
      let turnFailure: { error: unknown } | undefined
      let eventObserverFailed = false
      const notifyEvent = (event: SessionEvent): void => {
        if (eventObserverFailed || request.onEvent === undefined) return
        try {
          request.onEvent(event)
        } catch (error: unknown) {
          eventObserverFailed = true
          throw error
        }
      }
      try {
        if (resident !== undefined) {
          session = resident.session
          policyEvents = await resident.acceptedEvents(signal)
          acceptedPreset = foldNativeAgentPresetFacts(session.header, policyEvents).preset
          const lastTurn = policyEvents.findLast(event => event.type === 'turn/end')
          turn = lastTurn?.type === 'turn/end' ? lastTurn.data.turn + 1 : 1
          seedResident = !this.seededContinuations.has(resident)
          if (seedResident) {
            this.timeContext?.seed(session, policyEvents)
            this.tmuxContext?.seed(session, policyEvents)
            this.agentInstructions?.seed(session, policyEvents)
            this.seededContinuations.add(resident)
          }
        } else if (fresh !== undefined) {
          session = fresh
          restoredPrefix = forkSeed === undefined ? [] : [...forkSeed.events, ...constructorEvents]
          policyEvents = restoredPrefix
          pending.push(...restoredPrefix)
          acceptedPreset = foldNativeAgentPresetFacts(session.header, restoredPrefix).preset
          const lastTurn = restoredPrefix.findLast(event => event.type === 'turn/end')
          turn = lastTurn?.type === 'turn/end' ? lastTurn.data.turn + 1 : 1
          this.timeContext?.seed(session, restoredPrefix)
          this.tmuxContext?.seed(session, restoredPrefix)
          this.agentInstructions?.seed(session, restoredPrefix)
        } else {
          const stored = await writer.read(0, Number.MAX_SAFE_INTEGER, { signal })
          const closers = interruptedTurnClosers(stored.events)
          closersToAppend = closers
          const repaired = [...stored.events, ...closers]
          const lastTurn = repaired.findLast(event => event.type === 'turn/end')
          turn = lastTurn?.type === 'turn/end' ? lastTurn.data.turn + 1 : 1
          session = Session.fromRestore(id, repaired, writer.header, writer.inheritedEventCount, stored.eventState,
            (event) => { pending.push(event) })
          this.timeContext?.seed(session, repaired)
          this.tmuxContext?.seed(session, repaired)
          this.agentInstructions?.seed(session, stored.events)
          restoredPrefix = [...repaired, ...pending]
          policyEvents = restoredPrefix
          acceptedPreset = foldNativeAgentPresetFacts(session.header, restoredPrefix).preset
        }
        const executionPolicy = nativeSessionExecutionPolicy(policyEvents)
        const retireIntermediateReview = rootObservation?.intermediateReview === undefined && recordedActiveIntermediateReview(policyEvents)
        if (request.resume && operation === undefined && recordedOneShotWritableRoots(policyEvents)
          && !this.sandboxPolicy?.resolve({ session }).additionalWritableRoots?.length) {
          throw new Error('native-headless: a Session with expired one-shot writable roots cannot be resumed or forked')
        }
        if (session === fresh && rootObservation?.bindSandbox !== undefined) {
          if (executionPolicy !== undefined) {
            throw new Error('native-headless: additionalWritableRoots cannot extend an accepted Session execution policy')
          }
          rootObservation.bindSandbox(session)
        }
        if (executionPolicy !== undefined) {
          if (executionPolicy.maxSteps > config.maxSteps
          || executionPolicy.maxTokens !== undefined && config.maxTokens !== undefined
            && executionPolicy.maxTokens > config.maxTokens) {
            throw new Error('native-headless: current profile cannot enforce the accepted Session execution policy')
          }
          config = { ...config, maxSteps: executionPolicy.maxSteps,
            ...executionPolicy.maxTokens === undefined ? {} : { maxTokens: executionPolicy.maxTokens } }
        }
        if (this.agentPresets !== undefined) {
          if (acceptedPreset !== (this.executions.get(id)?.presetLease?.id ?? null)) {
            throw new Error('native-headless: Session preset changed after Agent admission')
          }
        } else if (acceptedPreset !== null) {
          throw new Error('native-headless: historical preset requires the Agent preset Registry')
        }
        if (request.resume) {
          const scheduled = request.rootOrigin === 'scheduled'
            || (resident !== undefined ? resident.scheduledRoot : storedScheduledOrigin(policyEvents, writer.inheritedEventCount))
          await this.retainAdmissionPrompt(agent, invocation, scheduled ? 'scheduled' : undefined,
            session.deriveMessages(), 'native-headless: resumed Session systemPrompt differs from profile configuration',
            config, promptContext, acceptedPreset)
        }
        const hasOwnPolicyEvent = policyEvents.some(
          event => event.seq >= writer.inheritedEventCount && event.type === 'policy/applied' && event.data.sessionId === id,
        )
        const resolvedPolicy = await this.resolveTurnPolicy(
          session,
          policyEvents,
          config.cwd,
          invocation,
          request.resume,
          forkSeed,
          operation !== undefined,
        )
        if (resolvedPolicy?.kind === 'applied') {
          this.sessionPolicies.set(session, resolvedPolicy.snapshot)
        } else if (resolvedPolicy?.kind === 'baseline') {
          this.sessionBaselinePolicies.add(session)
        }
        let policyContextSynced = false
        this.activeSessions.set(id, session)
        const record = (event: SessionEvent): void => {
          this.timeContext?.record(session, event)
          this.tmuxContext?.record(session, event)
        }
        const track = (event: SessionEvent): void => { owner.track(event) }
        const persist = (): Promise<void> => owner.persist()
        if (request.resume) {
          if (session.header.cwd !== config.cwd) {
            throw new Error('native-headless: resumed Session workspace differs from profile configuration')
          }
          if (closersToAppend.length > 0) {
            await writer.append(closersToAppend, { signal })
            for (const event of closersToAppend) notifyEvent(event)
          }
        }
        owner = resident ?? NativeContinuationSession.adopt(session, writer, restoredPrefix, pending)
        this.continuationOwners.set(id, owner)
        if (resident === undefined || seedResident) owner.onTrack(record)
        this.seededContinuations.add(owner)
        if (forkSeed !== undefined) await owner.discard()
        releaseObservation = owner.onEvent(notifyEvent)
        if ((operation === undefined || forkSeed !== undefined) && resolvedPolicy !== undefined
          && resolvedPolicy.kind !== 'disabled' && !hasOwnPolicyEvent && this.rsiPolicy !== undefined) {
          track(session.append('policy/applied', this.rsiPolicy.appliedEvent(id, resolvedPolicy)))
        }
        const rootOrigin = await this.admitRootOrigin(owner, request.rootOrigin, invocation,
          this.activeOwners.get(owner)?.owner)
        if (rootObservation !== undefined) {
          const releaseEvents = releaseObservation
          const observers = this.rootChunkObservers.get(owner) ?? new Set<(chunk: StreamChunk) => void>()
          this.rootChunkObservers.set(owner, observers)
          if (request.onChunk !== undefined) observers.add(request.onChunk)
          rootObservation.release = () => {
            releaseEvents()
            if (request.onChunk !== undefined) observers.delete(request.onChunk)
            if (observers.size === 0) this.rootChunkObservers.delete(owner)
          }
          releaseObservation = undefined
        }
        turnOwnership = { preparingStep: false }
        const turnControl = turnOwnership
        this.currentTurns.set(owner, turnOwnership)
        const rootEpoch = this.rootEpochs.get(id)
        if (rootEpoch !== undefined) turnOwnership.release = rootEpoch.activation.retainChild()
        if (session === fresh && rootObservation?.retainForDelivery !== undefined) {
          rootObservation.retainForDelivery(this.ensureRootEpoch(owner, agent, config).activation, root.targetKey, config.maxSteps)
        }
        if (rootObservation?.repairSteps !== undefined) {
          config = { ...config, maxSteps: Math.min(config.maxSteps, rootObservation.repairSteps) }
        }
        activeOwner = await this.ensureActiveOwner(owner, agent, invocation, config, rootOrigin)
        if (activeOwner === undefined && operation === undefined && this.requestContexts?.hasProviders(agent.scope) === true) {
          throw new Error('native-headless: request-context providers require the exact active Session owner')
        }
        const inheritedRestrictions = invocation === 'delegated' ? this.restrictedDelegationTools.get(agent) : undefined
        const allowed = (name: string): boolean => inheritedRestrictions?.has(name) !== true
        && (config.allowedTools === undefined || config.allowedTools.includes(name))
        && (request.delegationContext === undefined || request.delegationContext.toolNames.includes(name))
        // The Registry wins a name it also publishes. A profile that installs a
        // code-runtime tool registers `run_code` itself, and the builtin
        // transport offers the same name; publishing both would hand the model
        // two schemas for one call target. Step aside here, and the merge below
        // stays a last-resort guard for any remaining overlap.
        const registryNames = new Set((this.tools?.modelSchemas(agent.scope) ?? []).map(schema => schema.name))
        const builtinSchemas = config.builtinTools
          ? [...TOOL_SCHEMAS, ...(this.codeRuntime === undefined ? [] : [CODE_TOOL_SCHEMA])]
            .filter(schema => allowed(schema.name) && (this.tools?.allowsModelName(schema.name, agent.scope) ?? true)
            && !registryNames.has(schema.name)
            && (request.delegationContext === undefined || request.delegationContext.builtinToolNames.includes(schema.name)))
          : []
        const modelTools = (this.tools?.modelSchemas(agent.scope) ?? []).filter(schema => allowed(schema.name)).map(schema => schema.name)
        const toolMode = this.tools?.modelModeFor(agent.scope)
        const programToolNames = this.tools === undefined || toolMode === 'native'
        || !modelTools.includes('run_code') ? []
          : this.tools.sdkSchemas(agent.scope).filter(schema => schema.name !== 'run_code').map(schema => schema.name)
            .filter(name => allowed(name)
            && (request.delegationContext === undefined || request.delegationContext.programToolNames.includes(name)))
        const modelSnapshot = modelTools.length === 0 ? undefined : this.tools?.captureModelSnapshot(modelTools, agent.scope)
        if (modelSnapshot !== undefined) {
          toolSnapshots.push(modelSnapshot)
          if (modelSnapshot.schemas.length !== modelTools.length) {
            throw new Error('native-headless: a model Registry tool is no longer registered')
          }
        }
        const modelSchemas = modelSnapshot?.schemas ?? []
        const programSnapshot = this.tools === undefined || toolMode === 'native' || !modelTools.includes('run_code')
          ? undefined : this.tools.captureProgramSnapshot(programToolNames, agent.scope)
        if (programSnapshot !== undefined) {
          toolSnapshots.push(programSnapshot)
          if (programSnapshot.programSchemas?.length !== programToolNames.length) {
            throw new Error('native-headless: a program binding is no longer registered')
          }
        }
        const builtinTools = builtinSchemas.map(schema => schema.name)
        const resolvedSandbox = this.sandboxPolicy?.resolve({ session })
        if (resolvedSandbox?.additionalWritableRoots?.length) {
          modelSnapshot?.assertOneShotShells(session, resolvedSandbox.additionalWritableRoots)
          programSnapshot?.assertOneShotShells(session, resolvedSandbox.additionalWritableRoots)
        }
        const toolNames = [...new Set([...builtinTools, ...modelTools])]
        const delegationToolNames = resolvedSandbox?.mode === 'read-only'
          ? toolNames.filter(name => name === 'read_file') : toolNames
        if (resolvedSandbox?.mode === 'read-only') {
          const readOnlyModelTools = new Set(['read_file', ...modelTools])
          toolNames.splice(0, toolNames.length, ...toolNames.filter(name => readOnlyModelTools.has(name)))
        }
        // One schema per name. `toolNames` above already collapses duplicates,
        // so the request cannot carry the same call target twice; map by name
        // here for the same reason, keeping the first occurrence.
        const schemas = [...new Map([...builtinSchemas, ...modelSchemas]
          .filter(schema => toolNames.includes(schema.name))
          .map(schema => [schema.name, structuredClone(schema)] as const)).values()]
        const builtinToolNames = resolvedSandbox?.mode === 'read-only'
          ? builtinTools.filter(name => name === 'read_file') : [...builtinTools]
        const evidenceTools = invocation === 'root' && forkSeed === undefined
          && (session === fresh || rootObservation?.repairSteps !== undefined) ? rootObservation?.evidenceTools : undefined
        const checkEvidence = rootObservation?.checkEvidence
        const beforeBody = evidenceTools === undefined || evidenceTools.size === 0 || checkEvidence === undefined
          ? undefined : async ({ name, callId, signal }: Pick<NativeToolExecution, 'name' | 'callId' | 'signal'>): Promise<void> => {
            const checkpoints = evidenceTools.get(name)
            if (checkpoints === undefined) return
            await rootObservation?.verifyDeliveryDirectories?.(signal)
            signal.throwIfAborted()
            const facts = checkEvidence(new Set(checkpoints))
            await recordReviewEvidence(owner, { phase: 'tool', tool: name, callId, ...facts })
            signal.throwIfAborted()
            const failed = facts.observations.find(item => item.status !== 'passed')
            const reportFailure = facts.reportFailure
            if (reportFailure !== undefined || failed !== undefined) {
              const reason = reportFailure?.reason ?? failed?.reason
              const checkId = failed === undefined ? '' : ` (evidence check ${failed.id})`
              throw new HarnessError(`Tool ${name} requires review checkpoints ${checkpoints.join(', ')}: ${reason}${checkId}.`,
                'HEADLESS_EVIDENCE_REQUIRED')
            }
          }
        if (evidenceTools !== undefined && evidenceTools.size > 0) {
          if (toolNames.every(name => evidenceTools.has(name))) {
            throw new Error('native-headless: intermediateReview.beforeTools leaves no tool available before the report is written')
          }
          for (const name of evidenceTools.keys()) {
            if (!toolNames.includes(name) && !programToolNames.includes(name)) {
              throw new Error(`native-headless: intermediateReview.beforeTools names unavailable tool "${name}"`)
            }
          }
          this.restrictedDelegationTools.set(agent, evidenceTools)
        }
        const restrictedDelegation = this.restrictedDelegationTools.get(agent)
        const canDelegateTool = (name: string): boolean => restrictedDelegation?.has(name) !== true
        const ownerApproval = operation === undefined && invocation === 'root' && activeOwner !== undefined
          ? request.issueOwnerApproval?.(activeOwner) : undefined
        const exactOwnerApproval = ownerApproval !== undefined && ownerApproval.agent === agent && ownerApproval.session === session
          ? ownerApproval : undefined
        if (executionPolicy?.permission.mode === 'require-approval' && operation === undefined) {
          if (invocation !== 'root' || activeOwner === undefined || exactOwnerApproval === undefined || exactOwnerApproval.lifetime.aborted) {
            throw new Error('native-headless: accepted Session policy requires a live exact-owner approval capability')
          }
        }
        const cliWorkspaceFileMutations = rootObservation?.allowWorkspaceFileMutations === true
          && (session === fresh || rootObservation.repairSteps !== undefined) && invocation === 'root'
          && operation === undefined && forkSeed === undefined
          && request.delegationContext === undefined && executionPolicy === undefined && this.fs.sandboxMode !== undefined
          && this.approval !== undefined && eligibleWorkspaceFilePath(root.targetKey) && !isProtectedSystemDirectory(root.targetKey)
        const configuredWriteRoot = cliWorkspaceFileMutations && config.workspaceWriteRoot !== undefined
          ? await this.fs.resolve(config.workspaceWriteRoot, { signal }) : root
        const intersectedWriteRoot = !cliWorkspaceFileMutations ? undefined
          : this.fs.contains(root, configuredWriteRoot) ? configuredWriteRoot
            : this.fs.contains(configuredWriteRoot, root) ? root : undefined
        const effectiveWriteRoot = cliWorkspaceFileMutations && intersectedWriteRoot !== undefined
          && eligibleWorkspaceFilePath(intersectedWriteRoot.targetKey) && !isProtectedSystemDirectory(intersectedWriteRoot.targetKey)
          ? intersectedWriteRoot : undefined
        let mayRetainWorkspaceApproval: boolean | undefined = effectiveWriteRoot === undefined ? undefined : true
        const requestApproval = async (requested: NativeToolApprovalRequest, external = false,
          requireBoundPublication?: (root: string) => void): Promise<NativeApprovalOutcome> => {
          if (requested.agent !== agent || requested.session !== session) {
            throw new Error('native-headless: approval invocation belongs to a different Agent or Session')
          }
          const service = this.approval
          if (executionPolicy === undefined && service === undefined) throw new Error('native-headless: no approval authority')
          const ownerOnly = requested.authority === 'session-owner'
          const selectedOwner = ownerOnly || executionPolicy?.permission.mode === 'require-approval' ? exactOwnerApproval : undefined
          const approvalSignal = AbortSignal.any([signal, requested.signal,
            ...selectedOwner === undefined ? [] : [selectedOwner.lifetime]])
          const destination = requested.sessionGrant?.context
          if (invocation === 'root' && executionPolicy === undefined && !ownerOnly
            && (sessionApprovalPolicy(session) ?? service?.policy) === 'ask'
            && destination?.kind === 'filesystem-mutation' && destination.cwdKey === root.targetKey) {
            const standing = this.sandboxPolicy?.resolve({ session })
            if (!external && standing?.additionalWritableRoots?.length) {
              writableRoots(standing)
              const target = await this.fs.resolve(destination.targetKey, { signal: approvalSignal })
              for (const path of standing.additionalWritableRoots) {
                const granted = await this.fs.resolve(path, { signal: approvalSignal })
                approvalSignal.throwIfAborted()
                if (granted.targetKey === path && target.targetKey === destination.targetKey && this.fs.contains(granted, target)) {
                  return 'allowed-once'
                }
              }
            }
            if (requireBoundPublication !== undefined && effectiveWriteRoot !== undefined && standing?.mode === 'workspace-write'
              && destination.displayPath !== undefined
              && eligibleWorkspaceFilePath(destination.displayPath) && eligibleWorkspaceFilePath(destination.targetKey)
              && !isProtectedSystemDirectory(destination.targetKey)) {
              const workspace = await this.fs.resolve(standing.workspaceRoot, { signal: approvalSignal })
              const target = await this.fs.resolve(destination.displayPath, { signal: approvalSignal })
              const writeRoot = config.workspaceWriteRoot === undefined ? workspace
                : await this.fs.resolve(config.workspaceWriteRoot, { signal: approvalSignal })
              approvalSignal.throwIfAborted()
              if (workspace.targetKey === root.targetKey && target.targetKey === destination.targetKey
                && writeRoot.targetKey === configuredWriteRoot.targetKey
                && target.targetKey !== effectiveWriteRoot.targetKey && this.fs.contains(effectiveWriteRoot, target)
                && this.sandboxPolicy?.resolve({ session }).mode === 'workspace-write'
                && (sessionApprovalPolicy(session) ?? service?.policy) === 'ask') {
                requireBoundPublication(workspace.targetKey)
                return 'allowed-once'
              }
            }
          }
          const approvalId = NativeApprovalRequestId(randomUUID())
          const asked = session.append('native-approval/asked', {
            id: approvalId, toolName: requested.toolName, callId: requested.callId,
            ...requested.reason === undefined ? {} : { reason: requested.reason },
          })
          track(asked)
          await persist()
          await writer.flush()
          let decision: Awaited<ReturnType<NativeApprovalServiceDefinition['request']>>
          if (executionPolicy?.permission.mode === 'deny'
            || ownerOnly && (sessionApprovalPolicy(session) ?? service?.policy) === 'never') {
            decision = { id: approvalId, policy: 'never', outcome: 'rejected' }
          } else if (ownerOnly || executionPolicy?.permission.mode === 'require-approval') {
            if (!ownerOnly && selectedOwner === undefined) throw new Error('native-headless: Session owner approval capability was revoked')
            let outcome: NativeApprovalOutcome = 'unavailable'
            if (selectedOwner !== undefined && !approvalSignal.aborted) {
              try {
                outcome = await selectedOwner.authorize({ id: approvalId, callId: requested.callId, toolName: requested.toolName,
                  ...requested.reason === undefined ? {} : { reason: requested.reason }, signal: approvalSignal })
              } catch (error: unknown) {
                if (!ownerOnly) throw error
                outcome = 'unavailable'
              }
            }
            decision = { id: approvalId, policy: 'ask', outcome: approvalSignal.aborted ? 'cancelled' : outcome }
          } else if (invocation === 'delegated') {
            decision = { id: approvalId, policy: 'never', outcome: 'rejected' }
          } else {
            if (service === undefined) throw new Error('native-headless: no approval authority')
            const sessionPolicy = sessionApprovalPolicy(session)
            let sessionGrant: { grant: NativeApprovalSessionGrant; previouslyGranted: boolean } | undefined
            const scope = requested.sessionGrant
            if (request.delegationContext === undefined && scope !== undefined
            && scope.context.cwdKey.length > 0 && scope.context.targetKey.length > 0) {
              const scopeKey = createHash('sha256').update(JSON.stringify([
                requested.toolName, scope.context.cwdKey, scope.context.targetKey, approvalParameters(scope.parameters),
              ])).digest('hex')
              const durable = await owner.read(undefined, asked.seq + 1)
              sessionGrant = { grant: { sessionId: session.id, scopeKey },
                previouslyGranted: hasApprovalGrant(durable.events, session.id, scopeKey) }
            }
            decision = await service.request({ id: approvalId, agent,
              ...(sessionPolicy === undefined ? {} : { sessionPolicy }), toolName: requested.toolName,
              callId: requested.callId, ...requested.reason === undefined ? {} : { reason: requested.reason },
              ...sessionGrant === undefined ? {} : { sessionGrant }, signal: approvalSignal })
          }
          track(session.append('native-approval/decided', decision))
          await persist()
          await writer.flush()
          approvalSignal.throwIfAborted()
          return decision.outcome
        }
        const authorize = async (requested: NativeToolApprovalRequest, external = false): Promise<NativeToolAuthorization> => {
          let authorization: NativeToolAuthorization = undefined
          const outcome = await requestApproval(requested, external, external ? undefined : (publicationRoot) => {
            authorization = { publicationRoot }
          })
          if (outcome !== 'allowed-once') throw new NativeApprovalRejection(outcome, requested.toolName)
          return authorization
        }
        const approvalAuthority = this.approval === undefined && executionPolicy === undefined ? undefined
          : { request: requestApproval, authorize }
        const captureExternalTools = async (
          delegation: NativeToolDelegationContext, captureSignal: AbortSignal,
          responsesGeneration?: NativeResponsesPreparedGeneration,
        ): Promise<NativeExternalToolOperations> => {
          captureSignal.throwIfAborted()
          if (resolvedSandbox?.additionalWritableRoots?.length) {
            throw new Error('native-headless: delegated tool capture cannot use one-shot writable roots')
          }
          const parentTools = new Set(delegationToolNames.filter(canDelegateTool))
          const requestExternalApproval = (requested: NativeToolApprovalRequest) => requestApproval(requested, true)
          const parentBuiltins = new Set(builtinToolNames.filter(canDelegateTool))
          const parentPrograms = new Set(programToolNames.filter(canDelegateTool))
          if (delegation.cwd !== session.header.cwd
          || delegation.maxSteps > config.maxSteps
          || config.maxTokens !== undefined && (delegation.maxTokens === undefined || delegation.maxTokens > config.maxTokens)
          || request.delegationContext !== undefined && delegation.maxDepth > request.delegationContext.maxDepth
          || delegation.toolNames.some(name => !parentTools.has(name))
          || delegation.builtinToolNames.some(name => !parentBuiltins.has(name) || !delegation.toolNames.includes(name))
          || delegation.programToolNames.some(name => !parentPrograms.has(name))) {
            throw new Error('native-headless: external tools exceed the active Session authority')
          }
          const builtinCatalog = new Map([...TOOL_SCHEMAS, ...(this.codeRuntime === undefined ? [] : [CODE_TOOL_SCHEMA])]
            .map(schema => [schema.name, schema] as const))
          const builtinSchemas = delegation.builtinToolNames.map((name) => {
            const schema = builtinCatalog.get(name)
            if (schema === undefined) throw new Error(`native-headless: builtin tool ${name} is unavailable`)
            return structuredClone(schema)
          })
          const registryNames = delegation.toolNames.filter(name => !delegation.builtinToolNames.includes(name))
          const snapshots: NativeToolExecutionSnapshot[] = []
          const pendingCalls = new Set<Promise<NativeExternalToolInvocation>>()
          const pendingImageReads = new Set<Promise<readonly StoredImageAttachment[]>>()
          const closing = new AbortController()
          let externalModelSnapshot: NativeToolExecutionSnapshot | undefined
          let externalProgramSnapshot: NativeToolExecutionSnapshot | undefined
          let externalModelSchemas: readonly ToolSchema[] = []
          let externalProgramSchemas: readonly ToolSdkSchema[] = []
          let closed = false
          let disposal: Promise<void> | undefined
          const dispose = (): Promise<void> => {
            if (disposal !== undefined) return disposal
            closed = true
            closing.abort(new Error('native-headless: external tool capture is closing'))
            const calls = [...pendingCalls]
            const imageReads = [...pendingImageReads]
            const resources = snapshots.map(snapshot => Promise.resolve().then(() => snapshot.dispose()))
            disposal = Promise.allSettled([...resources, ...calls, ...imageReads]).then((outcomes) => {
              const failures = outcomes.slice(0, resources.length)
                .flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason as unknown] : [])
              if (failures.length === 1) throw failures[0]
              if (failures.length > 1) throw new AggregateError(failures, 'native-headless: external tool snapshots failed to close')
            })
            return disposal
          }
          try {
            if (registryNames.length > 0) {
              if (this.tools === undefined) throw new Error('native-headless: external Registry tools are unavailable')
              const capturedSchemas = modelSnapshot?.schemas.filter(schema => registryNames.includes(schema.name))
              if (modelSnapshot !== undefined && capturedSchemas?.length === registryNames.length) {
                externalModelSnapshot = modelSnapshot
                externalModelSchemas = capturedSchemas
              } else {
                externalModelSnapshot = this.tools.captureModelSnapshot(registryNames, agent.scope)
                snapshots.push(externalModelSnapshot)
                externalModelSchemas = externalModelSnapshot.schemas
              }
              if (externalModelSchemas.length !== registryNames.length) {
                throw new Error('native-headless: an external Registry tool is no longer registered')
              }
            }
            if (delegation.programToolNames.length > 0 || registryNames.includes('run_code')
            && this.tools !== undefined && toolMode !== 'native') {
              if (this.tools === undefined || toolMode === 'native') {
                throw new Error('native-headless: external program bindings are unavailable')
              }
              const capturedSchemas = programSnapshot?.programSchemas?.filter(schema => delegation.programToolNames.includes(schema.name))
              if (programSnapshot !== undefined
              && programSnapshot.programSchemas?.length === delegation.programToolNames.length
              && capturedSchemas?.length === delegation.programToolNames.length) {
                externalProgramSnapshot = programSnapshot
                externalProgramSchemas = capturedSchemas
              } else {
                externalProgramSnapshot = this.tools.captureProgramSnapshot(delegation.programToolNames, agent.scope)
                snapshots.push(externalProgramSnapshot)
                externalProgramSchemas = externalProgramSnapshot.programSchemas ?? []
              }
              if (externalProgramSchemas.length !== delegation.programToolNames.length) {
                throw new Error('native-headless: an external program binding is no longer registered')
              }
            }
            const programSchemas = externalProgramSchemas
            const promptText = await this.composedSystemPrompt(agent.scope, config.systemPrompt, {
              allowedTools: delegation.toolNames, programSchemas,
              variables: { ...promptVariables(config), cwd: delegation.cwd },
            })
            captureSignal.throwIfAborted()
            const capturedRoot = await this.fs.resolve(delegation.cwd, { signal: captureSignal })
            if (!this.fs.contains(root, capturedRoot) || (await this.fs.stat(capturedRoot, captureSignal))?.type !== 'directory') {
              throw new FsError('external tool workspace is outside the active Session', 'FS_SANDBOX_DENIED')
            }
            const allowedBuiltins = new Set(delegation.builtinToolNames)
            // An external call starts outside this application's turn loop, so it inherits the
            // turn whose request captured it.
            const delegationTurn: { readonly turn?: number } = { turn }
            return {
              schemas: Object.freeze([...builtinSchemas, ...externalModelSchemas]),
              programSchemas,
              promptText,
              execute: async (call: NativeExternalToolCall, toolSignal: AbortSignal) => {
                if (closed) throw new Error('native-headless: external tool capture is closed')
                const effectiveSignal = AbortSignal.any([captureSignal, toolSignal, closing.signal])
                effectiveSignal.throwIfAborted()
                const operation = (async (): Promise<NativeExternalToolInvocation> => {
                  let execution: NativeToolExecution | undefined
                  let result: NativeToolResult
                  const block: ToolCallBlock = { type: 'tool-call', id: call.callId, name: call.name, arguments: JSON.stringify(call.arguments) }
                  try {
                    if (allowedBuiltins.has(call.name) && this.tools !== undefined) {
                      const facts: NativeToolPreCallInput = {
                        agent, session, callId: call.callId, name: call.name, signal: effectiveSignal,
                        arguments: structuredClone(call.arguments), ...delegationTurn,
                      }
                      const admit = await this.admitBuiltin(facts, requestExternalApproval, effectiveSignal)
                      const outcome = admit.denial ?? await this.runBuiltin(block, admit.admitted, {
                        agent, session, signal: effectiveSignal, root, cwd: delegation.cwd,
                        workspaceWriteRoot: config.workspaceWriteRoot, authorize: requested => authorize(requested, true), executionPolicy,
                      })
                      result = await this.interceptBuiltinOutcome(facts, outcome)
                    } else if (allowedBuiltins.has(call.name) && (call.name === 'read_file' || call.name === 'write_file')) {
                      const args = toolArguments(block.arguments, block.name)
                      const attached = call.name === 'read_file'
                        ? await this.attachedFile(session, args.path, delegation.cwd, effectiveSignal) : undefined
                      if (attached !== undefined) {
                        result = { content: [{ type: 'text', text: await this.readAttachedFile(attached, effectiveSignal) }], isError: false }
                      } else {
                        const target = await this.target(args.path, capturedRoot, effectiveSignal, delegation.cwd)
                        if (call.name === 'write_file' && (this.approval !== undefined || executionPolicy !== undefined)) {
                          const outcome = await requestExternalApproval({ agent, session, callId: call.callId, toolName: call.name,
                            reason: 'Writing a file changes the selected workspace.', signal: effectiveSignal })
                          if (outcome !== 'allowed-once') throw new NativeApprovalRejection(outcome, call.name)
                        }
                        const text = await this.execute(block, args, target, agent, session, effectiveSignal,
                          delegation.cwd, config.workspaceWriteRoot)
                        result = { content: [{ type: 'text', text }], isError: false }
                      }
                    } else if (allowedBuiltins.has(call.name) && call.name === 'run_code' && this.codeRuntime !== undefined) {
                      const outcome = await this.executeCode(block, session, effectiveSignal)
                      result = { content: [{ type: 'text', text: outcome.text }], isError: outcome.error !== undefined,
                        ...outcome.error === undefined ? {} : { error: outcome.error } }
                    } else {
                      if (externalModelSnapshot === undefined || !registryNames.includes(call.name)) {
                        throw new HarnessError(`unknown external tool ${call.name}`, 'TOOL_DENIED')
                      }
                      execution = {
                        agent, callId: call.callId, name: call.name, arguments: call.arguments, session,
                        signal: effectiveSignal, turn,
                        ...call.name === 'run_code' && externalProgramSnapshot !== undefined
                          ? { programSnapshot: externalProgramSnapshot } : {},
                        delegationContext: delegation,
                        ...responsesGeneration === undefined ? {} : { responsesGeneration },
                        appendEvent: async (type, data, ...opts) => {
                        // A started PTC dispatch still owes its durable terminal fact after parent cancellation.
                          if (type !== 'tool/ptc-dispatch') effectiveSignal.throwIfAborted()
                          const event = session.append(type, data, ...opts)
                          track(event as SessionEvent)
                          await persist()
                          return event
                        },
                        ...(approvalAuthority === undefined ? {} : { approvalAuthority }),
                      }
                      const prepared = await externalModelSnapshot.execute(execution)
                      execution = prepared.call
                      result = prepared.result
                    }
                  } catch (error: unknown) {
                    effectiveSignal.throwIfAborted()
                    result = { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
                      isError: true, error: { name: error instanceof Error ? error.name : 'Error', code: error instanceof FsError
                        ? error.code : error instanceof NativeApprovalRejection ? `APPROVAL_${error.outcome.toUpperCase()}`
                          : error instanceof HarnessError ? error.code : 'UNKNOWN' } }
                  }
                  effectiveSignal.throwIfAborted()
                  let accepted: { readonly settlementContexts: readonly UserMessage[]; readonly concludesTurn: boolean } | undefined
                  let accepting = false
                  let imageRead: Promise<readonly StoredImageAttachment[]> | undefined
                  return { result, acceptRecordedResult: async () => {
                    if (accepting) throw new Error('native-headless: external tool result was already accepted')
                    accepting = true
                    if (execution !== undefined) await this.tools?.acceptResult(execution, result)
                    const settlementContexts = this.tools?.settlementContexts({ agent, session, callId: call.callId,
                      name: call.name, arguments: execution?.arguments ?? call.arguments, result }) ?? []
                    const concludesTurn = !result.isError && result.concludesTurn === true
                    accepted = { settlementContexts, concludesTurn }
                    return accepted
                  }, readAcceptedImages: () => {
                    if (accepted === undefined) throw new Error('native-headless: external tool result must be accepted before reading images')
                    if (closed) throw new Error('native-headless: external tool capture is closed')
                    effectiveSignal.throwIfAborted()
                    if (imageRead !== undefined) return imageRead
                    const contexts = [...(result.additionalContexts ?? []), ...accepted.settlementContexts]
                    const references = imageReferences(result.content, ...contexts.map(message => message.content))
                    if (references.length === 0) return Promise.resolve([])
                    const attachments = this.attachments
                    if (attachments === undefined) {
                      throw new Error('native-headless: image attachments are referenced but the attachments service is unavailable')
                    }
                    const reads = references.map(ref => Promise.resolve().then(() => attachments.readImage(ref, effectiveSignal)))
                    const operation = Promise.allSettled(reads).then((outcomes) => {
                      effectiveSignal.throwIfAborted()
                      if (closed) throw new Error('native-headless: external tool capture is closed')
                      const failed = outcomes.find(outcome => outcome.status === 'rejected')
                      if (failed?.status === 'rejected') throw failed.reason
                      const images = outcomes.map((outcome) => {
                        if (outcome.status === 'rejected') throw outcome.reason
                        return outcome.value
                      })
                      return Object.freeze(images.map(({ ref, data }) => Object.freeze({ ref: structuredClone(ref), data: data.slice() })))
                    })
                    imageRead = operation
                    pendingImageReads.add(operation)
                    void operation.then(() => pendingImageReads.delete(operation), () => pendingImageReads.delete(operation))
                    return operation
                  } }
                })()
                pendingCalls.add(operation)
                void operation.then(() => pendingCalls.delete(operation), () => pendingCalls.delete(operation))
                return operation
              },
              dispose,
            }
          } catch (error: unknown) {
            try { await dispose() }
            catch (cleanup: unknown) { throw new AggregateError([error, cleanup], 'native-headless: external tool capture failed to close') }
            throw error
          }
        }
        releaseExecution = this.sessionExecution?.register({ agent, session, config,
          delegationAuthority: {
            toolNames: Object.freeze(delegationToolNames.filter(canDelegateTool)),
            programToolNames: Object.freeze(programToolNames.filter(canDelegateTool)),
            builtinToolNames: Object.freeze(builtinToolNames.filter(canDelegateTool)),
            ...(resolvedSandbox === undefined ? {} : { sandboxPolicy: {
              mode: resolvedSandbox.mode, workspaceRoot: resolvedSandbox.workspaceRoot, sessionId: session.id,
            } }),
            approvalRequired: this.approval !== undefined,
          },
          captureExternalTools,
          captureExternalResponses: async (route: NativeResponsesRoute, maxTokens: number | undefined,
            reasoningEffort: ReasoningEffortId | undefined, captureSignal: AbortSignal) => {
            captureSignal.throwIfAborted()
            const parentStep = activePreparedStep
            if (parentStep === undefined) throw new Error('native-headless: Responses capture requires an admitted model step')
            return this.modelExecution.captureResponsesOperation(parentStep, route, maxTokens, captureSignal, reasoningEffort)
          },
          continuations: this.continuationRuntime.forParent(agent, session),
          delegate: (child, childSignal) => this.executeDelegatedTurn({ ...child, parent: session }, childSignal),
        })
        if (new Set(schemas.map(schema => schema.name)).size !== schemas.length) {
          throw new Error('native-headless: duplicate tool schema')
        }
        await persist()
        if (request.onBaseline !== undefined) {
          if (activeOwner === undefined || invocation !== 'root') throw new Error('native-headless: root history baseline requires the active root owner')
          await request.onBaseline(activeOwner, signal)
          signal.throwIfAborted()
        }
        if (operation !== undefined) {
          if (activeOwner === undefined) throw new Error('native-headless: Session operation requires the active Session Provider')
          try {
            await operation(activeOwner, signal)
          } catch (error: unknown) {
            await persist()
            await writer.flush()
            await activeOwner.settled(readAbortFlag(signal)
              ? { kind: 'aborted', reason: cancellationCause(signal.reason) }
              : { kind: 'error', error: { code: 'UNKNOWN', message: error instanceof Error ? error.message : String(error) } })
            throw error
          }
          await persist()
          await writer.flush()
          await activeOwner.settled({ kind: 'completed' })
          return { exitCode: 0 }
        }
        const turnExecutor = nativeTurnExecutorRecord(policyEvents, writer.inheritedEventCount)
        const turnMeter = nativeTokenMeterProvider(agent.scope)
        const turnCompaction = nativeCompactionProvider(agent.scope)
        const measuredUsage = (): number | null => {
          const total = nativeTokenMeterProvider(agent.scope)?.measure(session).totalTokens
          if (total === undefined || !Number.isFinite(total) || total < 0) return null
          return Math.trunc(total)
        }
        const openingUsage = measuredUsage()
        const rustConfig = JSON.stringify({
          maxSteps: config.maxSteps,
          streamMaxRetries: 0,
          autoCompactTokens: null,
          usageTokens: openingUsage ?? 0,
          usageObserved: openingUsage !== null,
          contextWindow: session.requestContext()?.contextWindow ?? null,
          previousContextWindow: null,
          modelDownshift: false,
          compactGeneration: session.surface.replaceGeneration,
          pressureChecks: turnMeter !== undefined && turnCompaction !== undefined,
        })
        const rustController = openSelectedTurnController(turnExecutor, rustConfig)
        let message = request.message
        let stagedFileAdmission: NativeStagedFileAdmission | undefined
        if (request.prepareMessage !== undefined) {
          if (activeOwner === undefined || invocation !== 'root') throw new Error('native-headless: input preparation requires the active root owner')
          const selection = await this.modelSelection?.state(activeOwner, signal)
          const selected = selection?.next ?? this.rootDefaults(config)
          signal.throwIfAborted()
          const prepared = await request.prepareMessage({ provider: selected.provider, model: selected.model }, activeOwner, signal)
          if ('message' in prepared) {
            stagedFileAdmission = prepared
            message = prepared.message
          } else message = prepared
          try { signal.throwIfAborted() }
          catch (error: unknown) { stagedFileAdmission?.refused(); throw error }
        }
        if (message !== undefined) {
          let event: SessionEvent
          try { event = session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] }) }
          catch (error: unknown) { stagedFileAdmission?.refused(); throw error }
          try {
            track(event)
            await persist()
            stagedFileAdmission?.accepted()
          } catch (error: unknown) {
            stagedFileAdmission?.uncertain()
            if (stagedFileAdmission !== undefined
            && this.stagedFileAdmissionOutcomes.get(stagedFileAdmission)?.() === 'uncertain') {
              throw new Error('native-headless: staged file admission is uncertain; upload the file again before retrying', { cause: error })
            }
            throw error
          }
        }
        if (rustController !== undefined && !turnExecutor.recorded) {
          for (const event of session.appendBatch([
            { type: 'native-turn/executor', data: {
              executor: 'rust-turn', generation: 1, upstream: RUST_TURN_UPSTREAM,
            } },
            { type: 'turn/start', data: { turn } },
          ])) track(event)
        } else {
          track(session.append('turn/start', { turn }))
        }
        let reason: import('@redspark/rsh-session/native').TurnEndReason = { kind: 'completed' }
        let primaryFailure: unknown
        const releasePressure = rustController !== undefined && turnCompaction !== undefined
          ? turnCompaction.holdAutomaticPressure(session) : undefined
        try {
          const prepare = async () => {
            const defaults = invocation === 'root' ? this.rootDefaults(config) : config
            let selection: Awaited<ReturnType<NativeModelSelectionOperations['capture']>> | undefined
            if (invocation === 'root' && this.modelSelection !== undefined) {
              if (activeOwner === undefined) throw new Error('native-headless: model selection requires the active Session Provider')
              selection = await this.modelSelection.capture(activeOwner, defaults, signal)
            }
            const preparedStep = await this.modelExecution.prepareStep(selection?.requestedConfig ?? defaults, signal)
            signal.throwIfAborted()
            if (executionPolicy?.maxTokens !== undefined
            && (preparedStep.config.maxTokens === undefined || preparedStep.config.maxTokens > executionPolicy.maxTokens)) {
              throw new Error('native-headless: selected model controls exceed the accepted Session output-token ceiling')
            }
            return { selection, preparedStep }
          }
          const admit = async (step: number) => {
            if (activeOwner === undefined) {
              const prepared = await prepare()
              if (this.requestContexts?.hasProviders(agent.scope) === true) {
                throw new Error('native-headless: request-context providers require the exact active Session owner')
              }
              // No admission ran, so there is no hook context to append.
              return { inputs: await owner.claim(step === 1 ? 'next-turn' : 'next-step'), snapshot: undefined,
                commitChecks: [], context: [] as readonly UserMessage[], ...prepared }
            }
            while (true) {
              const snapshot = eligibleInboxSnapshot(owner, step)
              const candidates = [...snapshot.nextStep, ...snapshot.nextTurn]
              const commitChecks: NativeStepAdmissionCommitCheck[] = []
              const admissionOwner = activeOwner
              let registrationOpen = true
              let decision: Awaited<ReturnType<NativeProgramActiveSession['admission']['decide']>>
              try {
                decision = await activeOwner.admission.decide({ owner: activeOwner, turn, step, candidates, signal,
                  // Admission hooks record through the same batch the committed step uses.
                  appendEvent: (type, data, ...opts) => admissionOwner.append(type, data, ...opts),
                  registerCommitCheck: (check) => {
                    if (!registrationOpen) throw new Error('native-headless: admission commit checks must register before admission settles')
                    commitChecks.push(check)
                  } })
              } finally { registrationOpen = false }
              signal.throwIfAborted()
              if (!eligibleInboxMatches(owner, step, snapshot)) continue
              if (decision.kind === 'reject') {
                if (turnOwnership !== undefined) turnOwnership.preparingStep = false
                await owner.remove(decision.discard, 'canceled', signal)
                // A hook that refuses the prompt ends the turn deliberately, so the run
                // reports a blocked turn rather than the failure exit a crash produces.
                reason = { kind: 'blocked' }
                exitCode = 0
                return undefined
              }
              const prepared = await prepare()
              signal.throwIfAborted()
              if (!eligibleInboxMatches(owner, step, snapshot)) continue
              return { inputs: decision.messages, snapshot, commitChecks, ...prepared,
                // A hook's own guidance is appended with the opened step, not selected.
                ...decision.context === undefined ? {} : { context: decision.context } }
            }
          }
          // One announcement per Session, not per resumed turn: a restored Session whose
          // first turn already ran starts at a later turn number and never re-announces.
          let announcement: 'announced' | undefined = turn === 1 ? undefined : 'announced'
          let heldAdmission: Exclude<Awaited<ReturnType<typeof admit>>, undefined> | undefined
          let assistantText = ''
          const openTurn = async (): Promise<void> => {
            request.initialize?.((type, data, ...options) => {
              const event = session.append(type, data, ...options)
              track(event as SessionEvent)
              return event
            })
            await persist()
            request.onReady?.(agent)
          }
          const accept = async (step: number): Promise<'accepted' | 'retry' | 'rejected'> => {
            const admitted = heldAdmission
            if (admitted === undefined) throw new Error('native-headless: accept requires an admitted step')
            const { inputs, selection, preparedStep, commitChecks } = admitted
            const hookContexts = admitted.context ?? []
            const hasCurrentCandidates = (): boolean => admitted.snapshot === undefined
            || eligibleInboxMatches(owner, step, admitted.snapshot)
            if (!hasCurrentCandidates()) return 'retry'
            activePreparedStep = preparedStep
            const stepConfig = preparedStep.config
            const instructionPrefs = resolvedPolicy?.kind === 'applied'
              ? resolvedPolicy.snapshot.policy.contextPreferences
              : undefined
            const instructionContexts = await this.agentInstructions?.prepare(session, inputs, signal, instructionPrefs)
            signal.throwIfAborted()
            if (!hasCurrentCandidates()) return 'retry'
            const timeContext = this.timeContext?.prepare({ session, turn, step })
            const tmuxContext = await this.tmuxContext?.prepare({ session, turn, step, signal })
            signal.throwIfAborted()
            if (!hasCurrentCandidates()) return 'retry'
            let candidateChanged = false
            const hasCandidateChanged = (): boolean => candidateChanged
            const acceptStep = async (requestContextMessages: readonly UserMessage[]): Promise<'accepted' | 'rejected'> => {
              if (activeOwner !== undefined) {
                if (!hasCurrentCandidates()) {
                  candidateChanged = true
                  return 'rejected'
                }
                const admittedIds = new Set(inputs.map(input => input.id))
                const rejected = new Set<MessageId>()
                for (const check of commitChecks) {
                  const rejectedByCheck: unknown = check()
                  if (!Array.isArray(rejectedByCheck)) {
                    if (typeof rejectedByCheck === 'object' && rejectedByCheck !== null && 'then' in rejectedByCheck) {
                    // Observe a rejected async check after refusing its result synchronously.
                      void Promise.resolve(rejectedByCheck).then(undefined, () => undefined)
                    }
                    throw new Error('native-headless: admission commit check must return message ids synchronously')
                  }
                  for (const messageId of rejectedByCheck as MessageId[]) {
                    if (!admittedIds.has(messageId)) throw new Error('native-headless: admission commit check rejected an unadmitted message')
                    rejected.add(messageId)
                  }
                }
                if (!hasCurrentCandidates()) {
                  candidateChanged = true
                  return 'rejected'
                }
                if (rejected.size > 0) {
                  if (turnOwnership !== undefined) turnOwnership.preparingStep = false
                  await owner.remove([...rejected], 'canceled', signal)
                  admissionInvalidated = true
                  exitCode = 0
                  return 'rejected'
                }
                signal.throwIfAborted()
                if (!hasCurrentCandidates()) {
                  candidateChanged = true
                  return 'rejected'
                }
                owner.removePending(inputs.map(input => input.id), undefined)
                if (turnOwnership !== undefined) turnOwnership.preparingStep = false
              }
              track(session.append('step/start', { turn, step }))
              // Address the system node by its seq. deriveMessages() drops nodes that project to
              // null, so its indices cannot index surface.nodes.
              // Re-render sections here: a section may change between steps, and the
              // in-history route records the changed prompt after the cached one.
              const systemSeq = firstSystemNodeSeq(session)
              const storedText = systemSeq === undefined ? undefined : systemNodeText(session, systemSeq)
              const promptCandidates = await this.admissionPromptCandidates(
                agent.scope, config.systemPrompt, promptContext, storedText, acceptedPreset, promptVariables(config))
              const stepPrompt = promptCandidates[0] ?? ''
              const promptChanged = storedText !== undefined
                && !storedSystemPromptMatches(storedText, promptCandidates, promptVariables(config))
              if (step === 1) {
                if (invocation === 'delegated' && forkSeed !== undefined && systemSeq !== undefined
                  && (storedText === undefined || promptChanged)) {
                  // The child prompt adds delegation text the copied parent system node does not have.
                  track(session.append('system/message', { turn, step, message: createSystemMessage(stepPrompt, 'native-headless') },
                    { surfaceOp: { op: 'replace', startSeq: systemSeq, endSeq: systemSeq }, sourceEventSeqs: [systemSeq] }))
                } else if (systemSeq === undefined) {
                  track(session.append('system/message', { turn, step, message: createSystemMessage(stepPrompt, 'native-headless') }, { surfaceOp: 'append' }))
                }
              } else if (promptChanged && preparedStep.modelInfo?.systemPromptUpdate === 'in-history') {
                // An in-history route keeps cached history intact and appends the changed prompt
                // after it, so the earlier request prefix stays valid for prompt caching.
                track(session.append('system/message', { turn, step, message: createSystemMessage(stepPrompt, 'native-headless') },
                  { surfaceOp: 'append' }))
              }
              // Prepare reads canonical mentions. Persist their display labels after preparation.
              const persistedInputs = this.sessionReference?.rewrite(inputs) ?? inputs
              for (const input of persistedInputs) {
                track(session.append('user/message', input, { surfaceOp: 'append' }))
              }
              // A prompt-admission hook's guidance joins the opened step as its own
              // sourced message; it is not captured input, so it is appended rather
              // than selected.
              for (const context of hookContexts) {
                track(session.append('user/message', context, { surfaceOp: 'append' }))
              }
              // References and workspace instructions are part of the admitted input, so they
              // precede the runtime-context snapshot. That is the order the compatibility
              // pre-step projection persists.
              for (const instructionContext of instructionContexts ?? []) {
                track(session.append('user/message', instructionContext, { surfaceOp: 'append' }))
              }
              if (this.rsiPolicy !== undefined && resolvedPolicy?.kind === 'applied' && !policyContextSynced) {
                const effectiveToolNames = [...new Set([...toolNames, ...programToolNames])]
                let priorPolicySeq: SessionSeq | undefined
                let priorPolicyText: string | undefined
                for (const seq of session.surface.nodes) {
                  // oxlint-disable-next-line typescript/no-deprecated -- Current surface lookup for RSI policy node replacement.
                  const existing = session.eventAt(seq)
                  if (existing !== undefined && this.rsiPolicy.isPolicyContextEvent(existing)) {
                    priorPolicySeq = seq
                    priorPolicyText = messagePlainText(existing.data)
                  }
                }
                const desiredPolicyContext = this.rsiPolicy.renderContext(resolvedPolicy.snapshot, effectiveToolNames)
                if (priorPolicySeq === undefined) {
                  if (desiredPolicyContext !== undefined) {
                    track(session.append('user/message', desiredPolicyContext, { surfaceOp: 'append' }))
                  }
                } else {
                  const replacement = desiredPolicyContext ?? this.rsiPolicy.renderClearedContext(resolvedPolicy.snapshot)
                  if (priorPolicyText !== messagePlainText(replacement)) {
                    track(session.append('user/message', replacement, {
                      surfaceOp: { op: 'replace', startSeq: priorPolicySeq, endSeq: priorPolicySeq },
                      sourceEventSeqs: [priorPolicySeq],
                    }))
                  }
                }
                policyContextSynced = true
              }
              // The standing policies reach the model as one runtime-context snapshot, which a
              // later identical snapshot must not duplicate: only a superseded text is appended.
              const standingPolicy = this.sandboxPolicy?.resolve({ session })
              const approvalAsks = (sessionApprovalPolicy(session) ?? this.approval?.policy) === 'ask'
              const workspaceFileMutationRoot = approvalAsks && standingPolicy?.mode === 'workspace-write'
                ? effectiveWriteRoot?.targetKey : undefined
              const review = (session === fresh || rootObservation?.repairSteps !== undefined) && invocation === 'root' && forkSeed === undefined
                ? rootObservation?.intermediateReview : undefined
              const expiredReview = review === undefined && retireIntermediateReview
              const showRuntimeContext = standingPolicy !== undefined && (standingPolicy.additionalWritableRoots?.length
                || workspaceFileMutationRoot !== undefined || this.promptSections?.runtimeContextSuppressed(agent.scope) !== true)
              const retainedContext = showRuntimeContext || review !== undefined || expiredReview
                || (mayRetainWorkspaceApproval ??= recordedWorkspaceApproval(policyEvents))
                ? retainedRuntimeContext(session) : undefined
              const expiredWorkspaceApproval = workspaceFileMutationRoot === undefined
                && retainedContext?.source.sections.some(section => section.name === WORKSPACE_FILE_MUTATIONS_SECTION)
              if (showRuntimeContext || expiredWorkspaceApproval || review !== undefined || expiredReview) {
                const sections = showRuntimeContext ? policySections(standingPolicy, approvalAsks, workspaceFileMutationRoot) : []
                if (!showRuntimeContext && expiredWorkspaceApproval) {
                  sections.push({ name: 'approval:expired-workspace-file-mutations', text: 'Standing workspace file approval has expired.' })
                }
                if (review !== undefined) sections.push(review)
                if (expiredReview) {
                  sections.push({ name: EXPIRED_INTERMEDIATE_REVIEW_SECTION, text: 'Intermediate review is inactive for this turn.' })
                }
                const text = runtimeContextText(sections)
                const previous = retainedContext?.content[0]
                if (retainedContext?.content.length !== 1 || previous?.type !== 'text' || previous.text !== text) {
                  track(session.append('user/message', createUserMessage({
                    source: { kind: 'plugin', plugin: RUNTIME_CONTEXT_SOURCE, form: 'snapshot', sections },
                    content: [{ type: 'text', text }],
                  }), { surfaceOp: 'append' }))
                }
              }
              if (selection?.notice !== undefined) track(session.append('user/message', selection.notice, { surfaceOp: 'append' }))
              if (timeContext !== undefined) track(session.append('user/message', timeContext, { surfaceOp: 'append' }))
              if (tmuxContext !== undefined) track(session.append('user/message', tmuxContext, { surfaceOp: 'append' }))
              for (const requestContextMessage of requestContextMessages) {
                track(session.append('user/message', requestContextMessage, { surfaceOp: 'append' }))
              }
              const priorHeader = session.requestHeader()
              if (priorHeader === undefined || step === 1 && request.resume || !callConfigEquals(priorHeader.config, stepConfig)) {
                track(session.append('request/header', {
                  header: { config: { ...stepConfig }, ...schemas.length === 0 ? {} : { tools: schemas } },
                  reason: priorHeader === undefined ? 'initial' : 'resume',
                }))
              }
              const priorContext = session.requestContext()
              const contextWindow = preparedStep.modelInfo?.context?.contextWindow
              if (priorContext?.provider !== stepConfig.provider || priorContext.model !== stepConfig.model
              || priorContext.contextWindow !== contextWindow) {
                track(session.append('request/context', { provider: stepConfig.provider, model: stepConfig.model,
                  ...contextWindow === undefined ? {} : { contextWindow } }))
              }
              await persist()
              return 'accepted'
            }
            if (step === 1 && announcement !== 'announced') {
              announcement = 'announced'
              await this.context.events.parallel(this.context.scope, 'session/starting', {
                agent, session, source: request.resume ? 'resume' : 'startup', signal,
              })
              signal.throwIfAborted()
              if (!hasCurrentCandidates()) return 'retry'
            }
            let acceptance: 'accepted' | 'rejected'
            if (this.requestContexts !== undefined && activeOwner !== undefined) {
              const durableEvents = await activeOwner.readEvents({ signal })
              signal.throwIfAborted()
              if (!hasCurrentCandidates()) return 'retry'
              acceptance = await this.requestContexts.prepareAndAccept({
                owner: activeOwner, scope: agent.scope, turn, step, inputs, durableEvents,
                toolVisibility: { includes: registration => modelSnapshot?.includesRegistration(registration) === true
                || programSnapshot?.includesRegistration(registration) === true }, signal,
              }, acceptStep)
            } else {
              acceptance = await acceptStep([])
            }
            if (acceptance === 'rejected' && !hasCandidateChanged() && !isAdmissionInvalidated()
            && !hasCurrentCandidates()) candidateChanged = true
            if (acceptance === 'rejected') {
              if (candidateChanged) return 'retry'
              if (!isAdmissionInvalidated()) reason = { kind: 'blocked' }
              admissionInvalidated = true
              exitCode = 0
              return 'rejected'
            }
            return 'accepted'
          }
          const sample = async (step: number) => {
            if (rootObservation?.repairSteps !== undefined || rootObservation?.matchesReviewWorkspace !== undefined) {
              await rootObservation.verifyDeliveryDirectories?.(signal)
            }
            const admitted = heldAdmission
            if (admitted === undefined) throw new Error('native-headless: sample requires an admitted step')
            const { preparedStep } = admitted
            const stepConfig = preparedStep.config
            const modelMessages = (): GenerateOptions['messages'] => [...projectFilesToText(session.deriveMessages(), (ref) => {
              const hostPath = this.attachments?.fileHostPath(ref)
              return hostPath === undefined ? undefined : this.fs.processPathFromHostPath(hostPath)
            })]
            const options: GenerateOptions = {
              ...stepConfig, messages: modelMessages(), tools: schemas, sessionId: id, signal,
            }
            turnControl.preparingStep = false
            const { message, finish } = await this.modelExecution.execute({
              session, turn, step, options, prepared: preparedStep, append: track, persist,
              rebuildOptions: () => ({ ...stepConfig, messages: modelMessages(), tools: schemas, sessionId: id, signal }),
              onChunk: (chunk) => {
                request.onChunk?.(chunk)
                for (const observe of this.rootChunkObservers.get(owner) ?? []) {
                  if (observe !== request.onChunk) observe(chunk)
                }
              },
            })
            const calls = message.content.filter((block): block is ToolCallBlock => block.type === 'tool-call')
            if (finish.kind === 'max-tokens' && calls.length > 0) throw new Error('native-headless: truncated tool call')
            concludedByTool = false
            assistantText = message.content.filter(block => block.type === 'text').map(block => block.text).join('')
            return { calls, finish }
          }
          type ToolBody = {
            content: ContentBlock[]
            isError: boolean
            concludesTurn: boolean
            error?: { name: string; code: string }
            meta?: JsonValue
            additionalContexts: readonly UserMessage[]
            execution?: NativeToolExecution
          }
          const recordCall = async (step: number, call: ToolCallBlock): Promise<SessionSeq> => {
            track(session.append('tool/call', { turn, step, callId: call.id, name: call.name, arguments: call.arguments }))
            const toolCallSeq = SessionSeq(session.seq - 1)
            await persist()
            return toolCallSeq
          }
          const runBody = async (call: ToolCallBlock): Promise<ToolBody> => {
            if (rootObservation?.repairSteps !== undefined) await rootObservation.verifyDeliveryDirectories?.(signal)
            const actor = agent
            let content: ContentBlock[]
            let isError = false
            let concludesTurn = false
            let error: { name: string; code: string } | undefined
            let meta: JsonValue | undefined
            let additionalContexts: readonly UserMessage[] = []
            let execution: NativeToolExecution | undefined
            try {
              if (!toolNames.includes(call.name)) {
                throw new HarnessError(`native-headless: tool ${call.name} is outside this Session's tool authority`, 'TOOL_DENIED')
              }
              const isBuiltin = builtinToolNames.includes(call.name)
              const admitBody = beforeBody === undefined ? undefined : () => beforeBody({ name: call.name, callId: call.id, signal })
              // An application builtin answers the same pre/post interception points a
              // Registry call reaches through its own preparation, so a policy states
              // one rule for a tool name whichever transport serves it.
              if (isBuiltin && this.tools !== undefined) {
                const facts: NativeToolPreCallInput = {
                  agent, session, callId: call.id, name: call.name, signal,
                  arguments: settlementArguments(call.arguments), turn,
                }
                const admit = await this.admitBuiltin(facts, requestApproval, signal)
                const outcome = admit.denial ?? await this.runBuiltin(call, admit.admitted, {
                  agent, session, signal, root, cwd: config.cwd, workspaceWriteRoot: config.workspaceWriteRoot,
                  authorize, executionPolicy, ...admitBody === undefined ? {} : { beforeBody: admitBody },
                })
                const recorded = await this.interceptBuiltinOutcome(facts, outcome)
                content = [...recorded.content]
                isError = recorded.isError
                meta = recorded.meta
                additionalContexts = structuredClone(recorded.additionalContexts ?? [])
                if (!recorded.isError && recorded.concludesTurn === true) {
                  concludedByTool = true
                  concludesTurn = true
                }
                error = recorded.error === undefined ? undefined : { ...recorded.error }
              } else if (builtinToolNames.includes(call.name) && (call.name === 'read_file' || call.name === 'write_file')) {
                const args = toolArguments(call.arguments, call.name)
                const attached = call.name === 'read_file' ? await this.attachedFile(session, args.path, config.cwd, signal) : undefined
                if (attached !== undefined) {
                  if (admitBody !== undefined) await admitBody()
                  content = [{ type: 'text', text: await this.readAttachedFile(attached, signal) }]
                } else {
                  const target = await this.target(args.path, root, signal, config.cwd)
                  let authorization: NativeToolAuthorization = undefined
                  if (call.name === 'write_file' && (this.approval !== undefined || executionPolicy !== undefined)) {
                    authorization = await authorize({ agent, session, callId: call.id, toolName: call.name, signal,
                      sessionGrant: { parameters: Object.freeze({ path: args.path, content: args.content ?? '' }),
                        context: { kind: 'filesystem-mutation', cwdKey: root.targetKey, targetKey: target.targetKey,
                          displayPath: target.displayPath } },
                      reason: 'Writing a file changes the selected workspace.' })
                  }
                  if (admitBody !== undefined) await admitBody()
                  content = [{ type: 'text', text: await this.execute(call, args, target, actor, session, signal, config.cwd,
                    config.workspaceWriteRoot, authorization?.publicationRoot) }]
                }
              } else if (builtinToolNames.includes(call.name) && call.name === 'run_code' && this.codeRuntime !== undefined) {
                if (admitBody !== undefined) await admitBody()
                const outcome = await this.executeCode(call, session, signal)
                content = [{ type: 'text', text: outcome.text }]
                if (outcome.error !== undefined) {
                  isError = true
                  error = outcome.error
                }
              } else {
                if (this.tools === undefined) throw new Error(`unknown tool ${call.name}`)
                execution = {
                  agent, callId: call.id, name: call.name, arguments: JSON.parse(call.arguments) as unknown, session, signal, turn,
                  ...beforeBody === undefined ? {} : { beforeBody },
                  ...call.name === 'run_code' && programSnapshot !== undefined ? { programSnapshot } : {},
                  ...(request.delegationContext === undefined ? {} : { delegationContext: request.delegationContext }),
                  appendEvent: async (type, data, ...opts) => {
                    if (type !== 'tool/ptc-dispatch') signal.throwIfAborted()
                    const event = session.append(type, data, ...opts)
                    track(event as SessionEvent)
                    await persist()
                    return event
                  },
                  ...(approvalAuthority === undefined ? {} : { approvalAuthority }),
                }
                if (modelSnapshot === undefined) throw new HarnessError(`native-headless: tool ${call.name} is outside the captured model catalog`, 'TOOL_DENIED')
                const captured = await modelSnapshot.execute(execution)
                execution = captured.call
                const result = captured.result
                content = [...result.content]
                isError = result.isError
                meta = result.meta
                additionalContexts = structuredClone(result.additionalContexts ?? [])
                if (!result.isError && result.concludesTurn === true) {
                  concludedByTool = true
                  concludesTurn = true
                }
                error = result.error === undefined ? undefined : { ...result.error }
              }
            } catch (failure: unknown) {
              if (readAbortFlag(signal)) throw failure
              content = [{ type: 'text', text: failure instanceof Error ? failure.message : String(failure) }]
              isError = true
              error = {
                name: failure instanceof Error ? failure.name : 'Error',
                code: failure instanceof FsError ? failure.code
                  : failure instanceof NativeApprovalRejection ? `APPROVAL_${failure.outcome.toUpperCase()}`
                    : failure instanceof HarnessError ? failure.code : 'UNKNOWN',
              }
            }
            return {
              content, isError, concludesTurn, additionalContexts,
              ...error === undefined ? {} : { error },
              ...meta === undefined ? {} : { meta },
              ...execution === undefined ? {} : { execution },
            }
          }

          const committedResults = new Map<string, { callId: string; isError: boolean; concludesTurn: boolean }>()
          const committedKey = (step: number, callId: string): string => `${String(step)}\u0000${callId}`
          let settlementFailure: unknown
          const recordResult = async (
            step: number, call: ToolCallBlock, toolCallSeq: SessionSeq, body: ToolBody,
          ): Promise<{ callId: string; isError: boolean; concludesTurn: boolean }> => {
            const prior = committedResults.get(committedKey(step, call.id))
            if (prior !== undefined) return prior
            const { content, isError, concludesTurn, error, meta, additionalContexts, execution } = body
            track(session.append('tool/result', {
              turn, step, message: createToolResultMessage({ callId: call.id, content, isError }),
              ...error === undefined ? {} : { error },
              ...meta === undefined ? {} : { meta },
            }, { surfaceOp: 'append', sourceEventSeqs: [toolCallSeq] }))
            await persist()
            const report = { callId: call.id, isError, concludesTurn }
            committedResults.set(committedKey(step, call.id), report)
            const recorded = { content, isError, ...error === undefined ? {} : { error }, ...meta === undefined ? {} : { meta } }
            try {
              if (execution !== undefined) await this.tools?.acceptResult(execution, recorded)
              const settlementContexts = this.tools?.settlementContexts({
                agent, session, callId: call.id, name: call.name,
                arguments: execution === undefined ? settlementArguments(call.arguments) : execution.arguments, result: recorded,
              }) ?? []
              for (const context of [...settlementContexts, ...additionalContexts]) {
                track(session.append('user/message', context, { surfaceOp: 'append' }))
                await persist()
              }
            } catch (failure: unknown) {
              settlementFailure = settlementFailure ?? failure
              throw failure
            }
            return report
          }
          const settleTool = async (
            step: number, call: ToolCallBlock,
          ): Promise<{ callId: string; isError: boolean; concludesTurn: boolean }> => {
            const toolCallSeq = await recordCall(step, call)
            return recordResult(step, call, toolCallSeq, await runBody(call))
          }
          const close = async (step: number): Promise<void> => {
            track(session.append('step/end', { turn, step }))
            await persist()
          }
          const stop = async (step: number): Promise<number> => {
            // The turn has produced its last step. Awaited so a listener may still
            // admit another step through the exact active owner; the batch settles
            // before the next admission reads it.
            if (activeOwner !== undefined) {
              const stoppingOwner = activeOwner
              await this.context.events.serial(this.context.scope, 'turn/stopping', { agent, session, turn, step, signal,
                appendEvent: (type, data, ...opts) => stoppingOwner.append(type, data, ...opts) })
              await persist()
              signal.throwIfAborted()
              if (activeOwner.messages('next-step').length > 0) return step + 1
            }
            settledAnswer = assistantText
            exitCode = 0
            return 0
          }
          if (turnExecutor.executor === 'typescript') {
            const initialInputs = await (async () => {
              turnOwnership.preparingStep = true
              try {
                const inputs = await admit(1)
                await openTurn()
                return inputs
              } finally {
                turnOwnership.preparingStep = false
              }
            })()
            let firstAdmission = true
            for (let step = 1; step <= config.maxSteps;) {
              turnOwnership.preparingStep = true
              try {
                signal.throwIfAborted()
                const admitted = firstAdmission ? initialInputs : await admit(step)
                firstAdmission = false
                if (admitted === undefined) break
                heldAdmission = admitted
                const decision = await accept(step)
                if (decision === 'retry') continue
                if (decision === 'rejected') break
                const sampled = await sample(step)
                if (sampled.finish.kind === 'max-tokens') reason = { kind: 'max-tokens' }
                for (const call of sampled.calls) await settleTool(step, call)
                await close(step)
                if (sampled.calls.length === 0 || turnConcludedByTool()) {
                  const next = await stop(step)
                  if (next > 0) {
                    step = next
                    continue
                  }
                  break
                }
                step += 1
              } finally {
                turnOwnership.preparingStep = false
              }
            }
          } else {
            // The historical loop and this driver call the same step operations.
            // Sampling and tool failures throw into the existing turn settlement.
            // Cancellation reports cancelled and drains tools that already started.
            const controller = rustController
            if (controller === undefined) throw new Error('native-headless: Rust turn controller is not open')
            const toolParallel = (call: ToolCallBlock): boolean => {
              if (executionPolicy?.permission.mode === 'require-approval' || executionPolicy?.permission.mode === 'deny') return false
              if ((sessionApprovalPolicy(session) ?? this.approval?.policy) === 'ask') return false
              const facts = { agent, name: call.name, arguments: settlementArguments(call.arguments) }
              const captured = modelSnapshot?.schemas.some(schema => schema.name === call.name) ? modelSnapshot
                : programSnapshot?.programSchemas?.some(schema => schema.name === call.name) ? programSnapshot
                  : undefined
              return captured?.executionMode(facts) === 'parallel'
            }
            const cancelledOutcome = JSON.stringify({ kind: 'cancelled' })
            type ToolReport = { callId: string; isError: boolean; concludesTurn: boolean }
            type ToolDone =
              | { readonly kind: 'durable'; readonly report: ToolReport }
              | { readonly kind: 'body'; readonly call: ToolCallBlock; readonly toolCallSeq: SessionSeq; readonly body: ToolBody }
              | { readonly kind: 'not-started' }
              | { readonly kind: 'unknown' }
            type StartedTool = {
              readonly step: number
              readonly index: number
              readonly callId: string
              readonly arguments: string
              readonly done: Promise<ToolDone>
            }
            let startedTools: StartedTool[] = []
            const settlementOutcome = (results: readonly ToolReport[]): string => {
              const single = results.length === 1 ? results[0] : undefined
              if (results.length === 1 && single === undefined) throw new Error('native-headless: tool settlement was empty')
              return single === undefined
                ? JSON.stringify({ kind: 'tools-settled', results })
                : JSON.stringify({ kind: 'tool-settled', callId: single.callId, isError: single.isError, concludesTurn: single.concludesTurn })
            }
            const acceptedCall = (spec: { readonly index: number; readonly callId: string }): ToolCallBlock => {
              const call = sampledCalls[spec.index]
              if (call === undefined || call.id !== spec.callId) {
                throw new Error('native-headless: tool command does not match the accepted sample')
              }
              return call
            }
            const trackTool = (started: StartedTool): void => {
              void started.done.catch(() => undefined)
              startedTools.push(started)
            }
            const startTool = (step: number, spec: { readonly index: number; readonly callId: string }): Promise<ToolReport> => {
              const call = acceptedCall(spec)
              const existing = startedTools.find(started =>
                started.step === step && started.index === spec.index && started.callId === spec.callId)
              if (existing !== undefined) {
                if (existing.arguments !== call.arguments) {
                  throw new Error('native-headless: tool dispatch does not match the accepted call')
                }
                return existing.done.then((item) => {
                  if (item.kind === 'durable') return item.report
                  throw new Error('native-headless: serial tool settlement is not durable')
                })
              }
              const done = (async (): Promise<ToolDone> => {
                const toolCallSeq = await recordCall(step, call)
                if (readAbortFlag(signal)) return { kind: 'not-started' }
                try {
                  const body = await runBody(call)
                  const settled = await recordResult(step, call, toolCallSeq, body)
                  return { kind: 'durable', report: {
                    callId: call.id, isError: settled.isError, concludesTurn: settled.concludesTurn,
                  } }
                } catch (error: unknown) {
                  const committed = committedResults.get(committedKey(step, call.id))
                  if (committed !== undefined) {
                    settlementFailure = settlementFailure ?? error
                    if (readAbortFlag(signal)) return { kind: 'durable', report: committed }
                  }
                  if (readAbortFlag(signal)) return { kind: 'unknown' }
                  throw error
                }
              })()
              trackTool({ step, index: spec.index, callId: spec.callId, arguments: call.arguments, done })
              return done.then((item) => {
                if (item.kind === 'durable') return item.report
                if (item.kind === 'not-started') throw signal.reason instanceof Error ? signal.reason : new Error('aborted')
                throw new Error('native-headless: serial tool settlement is not durable')
              })
            }
            const repairPendingCall = async (callId: string, bodyLaunched: boolean): Promise<void> => {
              const stored = await owner.read()
              for (const event of interruptedTurnClosers(stored.events)) {
                if (event.type !== 'tool/result' || event.data.message.source.callId !== callId) continue
                const recordedUnknown = event.data.error?.code === TOOL_OUTCOME_UNKNOWN
                const data = bodyLaunched || !recordedUnknown ? event.data : {
                  turn: event.data.turn,
                  step: event.data.step,
                  message: createToolResultMessage({
                    callId: event.data.message.source.callId,
                    isError: true,
                    content: [{ type: 'text', text: 'The tool call was interrupted before its body started. Retry it if it is still needed.' }],
                  }),
                  error: { name: 'ToolNotStartedError', code: TOOL_NOT_STARTED },
                }
                track(session.append('tool/result', data, {
                  surfaceOp: 'append',
                  ...event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs },
                }))
                await persist()
                return
              }
            }
            const drainStarted = async (
              step: number, calls: readonly { readonly index: number; readonly callId: string }[],
            ): Promise<string> => {
              const results: ToolReport[] = []
              for (const spec of calls) {
                const prior = committedResults.get(committedKey(step, spec.callId))
                if (prior !== undefined) {
                  results.push(prior)
                  continue
                }
                const started = startedTools.find(item => item.step === step && item.index === spec.index && item.callId === spec.callId)
                if (started === undefined) {
                  await repairPendingCall(spec.callId, false)
                  results.push({ callId: spec.callId, isError: true, concludesTurn: false })
                  continue
                }
                let item: ToolDone
                try { item = await started.done }
                catch (error: unknown) {
                  if (!readAbortFlag(signal)) throw error
                  item = { kind: 'unknown' }
                }
                const committed = committedResults.get(committedKey(step, spec.callId))
                if (committed !== undefined) {
                  results.push(committed)
                  continue
                }
                if (item.kind === 'not-started') {
                  await repairPendingCall(spec.callId, false)
                  results.push({ callId: spec.callId, isError: true, concludesTurn: false })
                } else if (item.kind === 'durable') results.push(item.report)
                else if (item.kind === 'body') {
                  try { results.push(await recordResult(step, item.call, item.toolCallSeq, item.body)) }
                  catch (error: unknown) {
                    const recorded = committedResults.get(committedKey(step, spec.callId))
                    if (recorded === undefined || !readAbortFlag(signal)) throw error
                    results.push(recorded)
                  }
                } else {
                  await repairPendingCall(spec.callId, true)
                  results.push({ callId: spec.callId, isError: true, concludesTurn: false })
                }
              }
              startedTools = []
              return settlementOutcome(results)
            }
            const compactOutcome = async (reason: string): Promise<string> => {
              // Context-window recovery stays inside this sample's model execution attempt.
              const provider = nativeCompactionProvider(agent.scope)
              if (reason === 'context-window' || provider === undefined || activeOwner === undefined) {
                return JSON.stringify({ kind: 'compact-skipped' })
              }
              try {
                const result = await provider.stepPressure(activeOwner, signal)
                if (result === null) return JSON.stringify({ kind: 'compact-skipped' })
                const usageNow = measuredUsage()
                if (usageNow === null) {
                  return JSON.stringify({ kind: 'compact-failed', message: 'native-headless: compaction finished without a token measurement' })
                }
                return JSON.stringify({ kind: 'compacted', usageTokens: usageNow, generation: session.surface.replaceGeneration })
              } catch (error: unknown) {
                if (readAbortFlag(signal)) throw error
                return JSON.stringify({ kind: 'compact-failed', message: error instanceof Error ? error.message : String(error) })
              }
            }
            let outcome: string | null = null
            let deliverOutcome = false
            let openedTurn = false
            let sampledCalls: readonly ToolCallBlock[] = []
            let cancellationError: unknown
            try {
              for (;;) {
                if (readAbortFlag(signal) && !deliverOutcome) outcome = cancelledOutcome
                deliverOutcome = false
                const command = readRustTurnCommand(controller.next(outcome))
                if (command.op === 'drain-dispatch') {
                  outcome = await drainStarted(command.step, command.calls)
                  deliverOutcome = true
                  continue
                }
                if (command.op === 'done') {
                  exitCode = command.exitCode
                  if (command.captureAnswer) settledAnswer = assistantText
                  if (command.reason === 'max-tokens') reason = { kind: 'max-tokens' }
                  else if (command.reason === 'step-limit') {
                    reason = { kind: 'error', error: {
                      code: 'STEP_LIMIT', message: command.message ?? 'native-headless: model step limit reached',
                    } }
                  } else if (command.reason === 'blocked') {
                    if (!isAdmissionInvalidated()) reason = { kind: 'blocked' }
                  } else if (command.reason === 'usage-limit' || command.reason === 'fatal' || command.reason === 'truncated' || command.reason === 'error' || command.reason === 'aborted') {
                    if (command.reason === 'aborted') {
                      if (settlementFailure !== undefined) throw thrownError(settlementFailure)
                      if (cancellationError !== undefined && !isActiveAbort(signal, cancellationError)) {
                        throw thrownError(cancellationError)
                      }
                      signal.throwIfAborted()
                    }
                    const code = command.reason === 'usage-limit' ? 'USAGE_LIMIT'
                      : command.reason === 'fatal' ? 'FATAL'
                        : command.reason === 'truncated' ? 'TRUNCATED_TOOL_CALL'
                          : 'UNKNOWN'
                    throw new HarnessError(command.message ?? 'native-headless: turn failed', code)
                  }
                  break
                }
                if (readAbortFlag(signal)) {
                  outcome = cancelledOutcome
                  continue
                }
                try {
                  if (command.op === 'admit') {
                    turnOwnership.preparingStep = true
                    try {
                      const admitted = await admit(command.step)
                      if (!openedTurn) {
                        await openTurn()
                        openedTurn = true
                      }
                      if (admitted === undefined) outcome = JSON.stringify({ kind: 'admission-rejected' })
                      else {
                        heldAdmission = admitted
                        outcome = JSON.stringify({ kind: 'admitted' })
                      }
                    } finally {
                      turnOwnership.preparingStep = false
                    }
                  } else if (command.op === 'accept') {
                    turnOwnership.preparingStep = true
                    const decision = await accept(command.step)
                    if (decision === 'retry') {
                      turnOwnership.preparingStep = false
                      outcome = JSON.stringify({ kind: 'accept-rejected', candidateChanged: true, invalidated: false })
                    } else if (decision === 'rejected') {
                      turnOwnership.preparingStep = false
                      outcome = JSON.stringify({ kind: 'accept-rejected', candidateChanged: false, invalidated: true })
                    } else outcome = JSON.stringify({ kind: 'accepted' })
                  } else if (command.op === 'sample') {
                    const sampled = await sample(command.step)
                    sampledCalls = sampled.calls
                    const finish = sampled.finish.kind === 'max-tokens' ? 'max-tokens'
                      : sampled.calls.length > 0 ? 'tool-calls' : 'stop'
                    const usageNow = measuredUsage()
                    outcome = JSON.stringify({
                      kind: 'sampled', finish,
                      toolCalls: sampled.calls.map(call => ({ callId: call.id, name: call.name, parallel: toolParallel(call) })),
                      usageTokens: usageNow,
                    })
                  } else if (command.op === 'execute-tool' || command.op === 'execute-tools') {
                    startedTools = []
                    const specs = command.op === 'execute-tool'
                      ? [{ index: command.index, callId: command.callId }]
                      : command.calls.map(call => ({ index: call.index, callId: call.callId }))
                    let cancelled = false
                    if (command.op === 'execute-tool') {
                      const results: ToolReport[] = []
                      for (const spec of specs) {
                        if (readAbortFlag(signal)) { cancelled = true; break }
                        try { results.push(await startTool(command.step, spec)) }
                        catch (error: unknown) {
                          if (!readAbortFlag(signal)) throw error
                          cancelled = true
                          break
                        }
                      }
                      outcome = cancelled || readAbortFlag(signal) ? cancelledOutcome : settlementOutcome(results)
                      if (!cancelled && !readAbortFlag(signal)) startedTools = []
                    } else {
                      const recorded: { spec: { index: number; callId: string }; call: ToolCallBlock; toolCallSeq: SessionSeq }[] = []
                      for (const spec of specs) {
                        if (readAbortFlag(signal)) { cancelled = true; break }
                        const call = acceptedCall(spec)
                        recorded.push({ spec, call, toolCallSeq: await recordCall(command.step, call) })
                      }
                      if (cancelled || readAbortFlag(signal)) outcome = cancelledOutcome
                      else {
                        const runs = recorded.map(({ spec, call, toolCallSeq }) => {
                          const done: Promise<ToolDone> = (async (): Promise<ToolDone> => {
                            if (readAbortFlag(signal)) return { kind: 'not-started' }
                            try {
                              const body = await runBody(call)
                              return { kind: 'body', call, toolCallSeq, body }
                            } catch (error: unknown) {
                              if (readAbortFlag(signal)) return { kind: 'unknown' }
                              throw error
                            }
                          })()
                          trackTool({
                            step: command.step, index: spec.index, callId: spec.callId, arguments: call.arguments, done,
                          })
                          return done
                        })
                        const observed = Promise.allSettled(runs)
                        const finished: ToolDone[] = []
                        let failure: unknown
                        for (const result of await observed) {
                          if (result.status === 'fulfilled') finished.push(result.value)
                          else if (readAbortFlag(signal)) cancelled = true
                          else failure = failure ?? result.reason
                        }
                        if (failure !== undefined) throw thrownError(failure)
                        if (cancelled || readAbortFlag(signal)) outcome = cancelledOutcome
                        else {
                          const results: ToolReport[] = []
                          let settlementError: unknown
                          for (const item of finished) {
                            if (item.kind !== 'body') throw new Error('native-headless: parallel tool finished without a body')
                            try {
                              results.push(await recordResult(command.step, item.call, item.toolCallSeq, item.body))
                            } catch (error: unknown) {
                              const recorded = committedResults.get(committedKey(command.step, item.call.id))
                              if (recorded === undefined) throw error
                              results.push(recorded)
                              settlementError = settlementError ?? error
                            }
                          }
                          if (settlementError !== undefined) throw thrownError(settlementError)
                          outcome = settlementOutcome(results)
                          startedTools = []
                        }
                      }
                    }
                  } else if (command.op === 'close-step') {
                    await close(command.step)
                    outcome = JSON.stringify({ kind: 'step-closed' })
                  } else if (command.op === 'stop-hook') {
                    const next = await stop(command.step)
                    outcome = JSON.stringify({ kind: 'stop-hook', nextStep: next })
                  } else {
                    outcome = await compactOutcome(command.reason)
                  }
                } catch (error: unknown) {
                  if (!readAbortFlag(signal)) throw error
                  if (cancellationError === undefined) cancellationError = error
                  outcome = cancelledOutcome
                }
              }
            } finally {
              turnOwnership.preparingStep = false
            }
          }

          if (reason.kind === 'completed' && settledAnswer === undefined && !turnConcludedByTool() && !isAdmissionInvalidated()) {
            reason = { kind: 'error', error: { code: 'STEP_LIMIT', message: 'native-headless: model step limit reached' } }
          }
        } catch (error: unknown) {
          // A model failure arrives with the provider-neutral code its adapter classified.
          // Collapsing it to UNKNOWN would leave the durable turn/end unable to say whether
          // the run failed on credentials, rate limits or a server fault.
          reason = readAbortFlag(signal)
            ? { kind: 'aborted', reason: cancellationCause(signal.reason) }
            : { kind: 'error', error: {
              code: error instanceof HarnessError ? error.code : 'UNKNOWN',
              message: error instanceof Error ? error.message : String(error),
            } }
          primaryFailure = error
          throw error
        } finally {
          releasePressure?.()
          try {
            if (reason.kind === 'completed' || reason.kind === 'max-tokens' || reason.kind === 'error' && reason.error.code === 'STEP_LIMIT') {
              track(session.append('turn/end', { turn, reason }))
              await persist()
            } else {
              await owner.repair(reason)
            }
            await writer.flush()
            await activeOwner?.settled(reason)
          } catch (finalization: unknown) {
            if (primaryFailure === undefined) throw finalization
            throw new AggregateError([primaryFailure, finalization], 'native-headless: turn finalization failed')
          }
        }
      } catch (error: unknown) {
        turnFailure = { error }
        throw error
      } finally {
        const failures: unknown[] = []
        try { releaseObservation?.() } catch (error: unknown) { failures.push(error) }
        try { await releaseExecution?.() } catch (error: unknown) { failures.push(error) }
        for (const snapshot of toolSnapshots) {
          try { await snapshot.dispose() } catch (error: unknown) { failures.push(error) }
        }
        try {
          const current = this.continuationOwners.get(id)
          const rootEpoch = this.rootEpochs.get(id)
          if (rootObservation !== undefined && rootEpoch !== undefined) rootObservation.epoch = rootEpoch.activation
          try { turnOwnership?.release?.() } catch (error: unknown) { failures.push(error) }
          if (current !== undefined) this.currentTurns.delete(current)
          if (rootEpoch !== undefined) {
            if (!rootDriven && !rootEpoch.activation.isRetained && !rootEpoch.owner.hasPending) await rootEpoch.activation.done
          } else if (resident === undefined) {
            if (current !== undefined) {
              try { await this.releaseActiveOwner(current) } catch (error: unknown) { failures.push(error) }
            }
            if (current === undefined) await writer.close()
            else await current.close()
          }
        } catch (error: unknown) { failures.push(error) } finally {
          this.activeSessions.delete(id)
          if (resident === undefined && !this.rootEpochs.has(id)) this.continuationOwners.delete(id)
        }
        if (failures.length > 0) throw new AggregateError([
          ...turnFailure === undefined ? [] : [turnFailure.error], ...failures,
        ], 'native-headless: turn cleanup failed')
      }
      return { exitCode, ...settledAnswer === undefined ? {} : { answer: settledAnswer } }
    } finally {
      if (rootExecution !== undefined) signal.removeEventListener('abort', onRootAbort)
    }
  }

  /**
   * Run the CLI request, then report any unsatisfied Host delivery requirements.
   * @param args - Headless CLI arguments.
   * @param signal - cancellation for the invocation.
   * @param delivery - optional Host settings from the one-shot app installation.
   * @param report - optional run facts for the CLI exit reporter.
   * @returns the turn exit code, or 1 if a Host delivery requirement is unsatisfied.
   */
  async run(args: readonly string[], signal: AbortSignal, delivery?: HeadlessDelivery, report?: HeadlessRunReport): Promise<number> {
    const request = parseArgs(args)
    const id = request.resume ?? SessionId(randomUUID())
    const review = request.resume === undefined ? delivery?.intermediateReview : undefined
    const checks = request.resume === undefined ? delivery?.deliveryChecks ?? [] : []
    const reviewReport = review === undefined ? undefined : prepareIntermediateReview(review, this.config.cwd)
    if (reviewReport !== undefined && 'reason' in reviewReport) {
      if (report !== undefined) report.review = { status: 'failed', phase: 'preflight', ...reviewReport }
      process.stderr.write(JSON.stringify({ code: 'HEADLESS_INTERMEDIATE_REVIEW_FAILED', phase: 'preflight',
        path: review?.reportPath, ...reviewReport }) + '\n')
      return 1
    }
    const hasEvidence = review?.checkpoints.some(checkpoint => checkpoint.evidence.length > 0) === true
    const checkEvidence: RootTurnObservation['checkEvidence'] = !hasEvidence || reviewReport === undefined ? undefined : (selected) => {
      const reportFailure = reviewReport.report(selected)
      return { ...reportFailure === undefined ? {} : { reportFailure }, observations: reviewReport.evidence(selected) }
    }
    const allowWorkspaceFileMutations = request.resume === undefined && delivery?.allowWorkspaceFileMutations === true
    if (allowWorkspaceFileMutations && (this.fs.sandboxMode === undefined || !this.fs.supportsBoundPublication
      || this.sandboxPolicy === undefined)) {
      throw new Error('native-headless: allowWorkspaceFileMutations requires a confined filesystem with descriptor-bound publication')
    }
    const observation: RootTurnObservation = { allowWorkspaceFileMutations,
      ...review === undefined ? {} : { intermediateReview: intermediateReviewSection(review), evidenceTools: review.beforeTools },
      ...checkEvidence === undefined ? {} : { checkEvidence },
      ...reviewReport === undefined ? {} : { matchesReviewWorkspace: reviewReport.matchesWorkspace } }
    const reportsUnavailableApproval = delivery !== undefined && (review !== undefined || allowWorkspaceFileMutations
      || delivery.additionalWritableRoots.length > 0 || delivery.requiredOutputPaths.length > 0)
    let releaseSandbox: (() => void) | undefined
    let drainFailure: { cause: unknown } | undefined
    const drainFailed = (): boolean => drainFailure !== undefined
    if (delivery !== undefined && delivery.additionalWritableRoots.length > 0) {
      if (request.resume !== undefined) throw new Error('native-headless: additionalWritableRoots requires a fresh CLI Session')
      const policy = this.sandboxPolicy
      const sandbox = this.context.optional('sandbox')
      if (policy === undefined || policy.bindAdditionalWritableRoots === undefined
        || this.fs.sandboxMode === undefined || sandbox === undefined) {
        throw new Error('native-headless: additionalWritableRoots requires confined filesystem and process providers')
      }
      const bind = policy.bindAdditionalWritableRoots.bind(policy)
      observation.bindSandbox = (session) => {
        releaseSandbox = bind(session, delivery.additionalWritableRoots, (cause) => {
          drainFailure ??= { cause }
          if (report !== undefined) report.additionalRootProcesses = 'failed'
        })
        const resolved = policy.resolve({ session })
        if (resolved.mode !== 'workspace-write') throw new Error('native-headless: additionalWritableRoots requires workspace-write confinement')
        const confined = sandbox.confine([process.execPath], { ...resolved, mode: resolved.mode })
        if (confined.enforcement !== 'full' || confined.processOwnership === undefined) {
          throw new Error('native-headless: additionalWritableRoots requires exact process ownership and full file confinement')
        }
      }
    }
    let unavailableApprovals = 0
    let usedSteps = 0
    let completedTurns = 0
    const trackTurnEvents = reportsUnavailableApproval || report !== undefined || checks.length > 0 || this.taskEvidence?.enabled === true
    const evidenceObs: { turnEndKind: TaskEvidenceTurnEndKind; hadToolFailure: boolean } = {
      turnEndKind: 'absent',
      hadToolFailure: false,
    }
    let finalReviewFailure: ReviewFailure | undefined
    const evidenceBinding = this.beginTaskEvidenceExecutionSafely()
    let settled: { result: NativeTurnResult; checkFailed: boolean } | { cause: unknown }
    try {
      const turnRequest: NativeTurnRequest = { id, resume: request.resume !== undefined,
        ...request.preset === undefined ? {} : { preset: request.preset },
        ...request.prompt.length === 0 ? {} : {
          message: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request.prompt }] }),
        },
        ...!trackTurnEvents ? {} : { onEvent: (event) => {
          if (reportsUnavailableApproval && event.type === 'native-approval/decided' && event.data.outcome === 'unavailable') {
            unavailableApprovals++
          }
          report?.observe(id, event)
          if (event.type === 'step/start') usedSteps++
          if (event.type === 'tool/result' && event.data.message.content.some(b => b.isError)) {
            evidenceObs.hadToolFailure = true
          }
          if (event.type === 'turn/end') {
            evidenceObs.turnEndKind = toTaskEvidenceTurnEndKind(event.data.reason)
            if (event.data.reason.kind === 'completed') completedTurns++
          }
        } },
      }
      let deliveryCheckStatus: readonly DeliveryCheckResult[] | undefined
      const result = checks.length === 0 && !hasEvidence ? await this.executeObservedRootTurn(turnRequest, signal, observation)
        : await this.executeCheckedRootTurn(turnRequest, signal, observation, async (workspace, owner, attempt) => {
          deliveryCheckStatus = undefined
          const completedTurn = completedTurns === attempt
          if (attempt === 2 && !completedTurn) {
            if (hasEvidence) finalReviewFailure = { reason: 'turn-not-completed' }
            return undefined
          }
          if ((!completedTurn && checkEvidence === undefined) || drainFailed()) return undefined
          const shell = this.context.optional('shell')
          const results: DeliveryCheckResult[] = []
          const failures: { id: string; reason?: string; feedback?: string; truncated?: true }[] = []
          for (const check of completedTurn ? checks : []) {
            await observation.verifyDeliveryDirectories?.(signal)
            const { result, feedback, truncated } = await runDeliveryCheck(check, workspace, signal, shell, {
              mode: 'read-only', workspaceRoot: workspace, sessionId: id, requireOwnedProcesses: true,
              onProcessDrainFailure(cause) { drainFailure ??= { cause } },
            })
            results.push(result)
            report?.checkAttempts.push({ ...result, attempt })
            if (result.status === 'failed') failures.push({ id: check.id,
              ...result.reason === undefined ? {} : { reason: result.reason },
              ...feedback === undefined ? {} : { feedback }, ...truncated === undefined ? {} : { truncated } })
            if (drainFailed()) break
          }
          if (completedTurn && checks.length > 0) deliveryCheckStatus = results
          if (drainFailed()) return undefined
          await observation.verifyDeliveryDirectories?.(signal)
          signal.throwIfAborted()
          const repair: string[] = []
          if (failures.length > 0) repair.push(`Delivery checks failed: ${JSON.stringify(failures)}. Repair the affected outputs, then finish the task.`)
          if (checkEvidence !== undefined && review !== undefined) {
            const facts = checkEvidence()
            const entry = { phase: 'delivery' as const, attempt, ...facts }
            await recordReviewEvidence(owner, entry)
            report?.reviewAttempts.push(entry)
            const error = facts.observations.find(item => item.status === 'error')
            const failed = facts.observations.find(item => item.status === 'failed')
            finalReviewFailure = error !== undefined ? { reason: 'evidence-unavailable', checkpoint: error.checkpoint, checkId: error.id }
              : facts.reportFailure ?? (failed === undefined ? undefined
                : { reason: 'evidence-failed', checkpoint: failed.checkpoint, checkId: failed.id })
            if (error !== undefined || facts.reportFailure?.reason === 'inaccessible'
              || facts.reportFailure?.reason === 'changed') return undefined
            if (finalReviewFailure !== undefined) {
              const artifact = failed === undefined ? undefined : {
                checkpoint: failed.checkpoint, checkId: failed.id, path: failed.path, reason: failed.reason,
              }
              const diagnostics = { ...facts.reportFailure === undefined ? {} : {
                report: { path: review.reportPath, ...facts.reportFailure },
              }, ...artifact === undefined ? {} : { evidence: artifact } }
              repair.push(`Intermediate review checks failed: ${JSON.stringify(diagnostics)}. Complete the required report entries and evidence, then finish the task.`)
            }
          }
          if (!completedTurn || results.some(result => result.status === 'error') || repair.length === 0) return undefined
          return repair.join('\n')
        }, () => usedSteps, report, hasEvidence)
      const checkFailed = checks.length > 0 && (deliveryCheckStatus === undefined
        ? result.exitCode === 0 && !signal.aborted : deliveryCheckStatus.some(check => check.status !== 'passed'))
      if (checkFailed) {
        process.stderr.write(JSON.stringify({ code: 'HEADLESS_DELIVERY_CHECKS_FAILED',
          ...deliveryCheckStatus === undefined ? { reason: 'turn-not-completed' } : { checks: deliveryCheckStatus },
        }) + '\n')
      }
      if (report !== undefined) {
        report.agentExitCode = result.exitCode
        if (releaseSandbox !== undefined && drainFailure === undefined) report.additionalRootProcesses = 'completed'
      }
      settled = { result, checkFailed }
    } catch (cause: unknown) {
      settled = { cause }
    } finally {
      releaseSandbox?.()
      if (unavailableApprovals > 0) {
        process.stderr.write(JSON.stringify({ code: 'HEADLESS_APPROVAL_UNAVAILABLE', count: unavailableApprovals }) + '\n')
      }
    }
    if (drainFailure !== undefined) {
      const message = 'one-shot delivery could not confirm process quiescence'
      process.stderr.write(JSON.stringify({ code: 'HEADLESS_PROCESS_DRAIN_FAILED', message }) + '\n')
      const cause = 'cause' in settled ? new AggregateError([drainFailure.cause, settled.cause]) : drainFailure.cause
      throw new HarnessError(message, 'HEADLESS_PROCESS_DRAIN_FAILED', { cause })
    }
    if ('cause' in settled) {
      await this.exportTaskEvidenceSafely(evidenceBinding, evidenceObs.turnEndKind, signal.aborted ? 130 : 1, true)
      throw settled.cause
    }
    const { result } = settled
    if (result.answer !== undefined) process.stdout.write(result.answer + '\n')
    const outputs = undeliveredOutputs(delivery?.requiredOutputPaths ?? [])
    if (report !== undefined) report.outputFailures = outputs
    if (outputs.length > 0) {
      process.stderr.write(JSON.stringify({ code: 'HEADLESS_DELIVERY_INCOMPLETE', outputs }) + '\n')
    }
    const reviewFailure = result.exitCode === 0 ? hasEvidence ? finalReviewFailure : reviewReport?.report() : undefined
    if (report !== undefined && reviewReport !== undefined && result.exitCode === 0) {
      if (reviewFailure?.reason !== 'turn-not-completed') report.reviewEvidence = report.reviewAttempts.at(-1)?.observations
      report.review = reviewFailure === undefined ? { status: 'passed' } : { status: 'failed', phase: 'delivery', ...reviewFailure }
    }
    if (reviewFailure !== undefined) {
      process.stderr.write(JSON.stringify({ code: 'HEADLESS_INTERMEDIATE_REVIEW_FAILED', phase: 'delivery',
        path: review?.reportPath, ...reviewFailure }) + '\n')
    }
    const finalExitCode = result.exitCode || (outputs.length > 0 || reviewFailure !== undefined || settled.checkFailed ? 1 : 0)
    const hadExecutionFailure = evidenceObs.hadToolFailure || finalExitCode !== 0 || evidenceObs.turnEndKind !== 'completed'
    await this.exportTaskEvidenceSafely(evidenceBinding, evidenceObs.turnEndKind, finalExitCode, hadExecutionFailure)
    return finalExitCode
  }

  private async executeCheckedRootTurn(request: NativeTurnRequest, signal: AbortSignal, observation: RootTurnObservation,
    check: (workspace: string, owner: NativeContinuationSession, attempt: number) => Promise<string | undefined>,
    consumedSteps: () => number, report: HeadlessRunReport | undefined, hasEvidence: boolean): Promise<NativeTurnResult> {
    let retained: { epoch: NativeContinuationActivation; workspace: string; maxSteps: number; release: () => void } | undefined
    observation.retainForDelivery = (epoch, workspace, maxSteps) => {
      retained = { epoch, workspace, maxSteps, release: epoch.retainForDelivery() }
    }
    try {
      let result = await this.executeTurnAdmitted(request, signal, observation)
      if (retained === undefined) {
        if (hasEvidence && result.exitCode === 0) throw new Error('native-headless: review evidence requires an owned root Session')
        return result
      }
      const verifyIdle = (): void => {
        signal.throwIfAborted()
        if (!retained?.epoch.isExclusiveBetweenTurns) throw new Error('native-headless: delivery checks require a settled exclusive root turn')
      }
      if (result.exitCode === 0) {
        verifyIdle()
        const repair = await check(retained.workspace, retained.epoch.owner, 1)
        verifyIdle()
        const steps = retained.maxSteps - consumedSteps()
        if (repair !== undefined && steps > 0) {
          const timing: { elapsedMs?: number } = {}
          report?.repairs.push(timing)
          const started = performance.now()
          observation.release?.()
          delete observation.release
          observation.repairSteps = steps
          try {
            const { preset: _freshPreset, ...repairRequest } = request
            result = await this.executeTurnAdmitted({ ...repairRequest, resume: true, message: createUserMessage({
              source: { kind: 'plugin', plugin: 'native-headless', form: 'notice', summary: 'Delivery checks requested a repair.' },
              content: [{ type: 'text', text: repair }],
            }) }, signal, observation)
          } finally { timing.elapsedMs = Math.round(performance.now() - started) }
          if (result.exitCode === 0) {
            verifyIdle()
            await check(retained.workspace, retained.epoch.owner, 2)
            verifyIdle()
          }
        }
      }
      await retained.epoch.close()
      signal.throwIfAborted()
      return result
    } catch (error: unknown) {
      try { await retained?.epoch.close() }
      catch (cleanup: unknown) {
        if (cleanup !== error) throw new AggregateError([error, cleanup], 'native-headless: delivery execution and cleanup failed')
      }
      throw error
    } finally {
      observation.release?.()
      retained?.release()
    }
  }

  /**
   * Execute a root input and wait for all capability-retained work in its epoch.
   * @param request - identified input and observers retained through durable root settlement.
   * @param signal - cancellation closes and drains the selected root epoch.
   * @returns the final root answer after writer release; ordinary turns retain their existing result.
   * @throws AggregateError preserving execution and owned cleanup failures when cleanup fails.
   */
  async executeRootTurn(request: NativeTurnRequest, signal: AbortSignal): Promise<NativeTurnResult> {
    return this.executeObservedRootTurn(request, signal, {})
  }

  private async executeObservedRootTurn(request: NativeTurnRequest, signal: AbortSignal,
    observation: RootTurnObservation): Promise<NativeTurnResult> {
    try {
      let result: NativeTurnResult
      try { result = await this.executeTurnAdmitted(request, signal, observation) }
      catch (error: unknown) {
        if (observation.epoch !== undefined) {
          try { await observation.epoch.close() }
          catch (cleanup: unknown) {
            throw new AggregateError([error, cleanup], 'native-headless: root execution and epoch cleanup failed')
          }
        }
        throw error
      }
      if (observation.epoch === undefined) return result
      await this.waitRootEpoch(request.id, signal, observation.epoch, true)
      return observation.epoch.lastResult ?? result
    } finally { observation.release?.() }
  }

  private executeTurnAdmitted(request: NativeTurnRequest, signal: AbortSignal,
    observation?: RootTurnObservation): Promise<NativeTurnResult> {
    if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
    signal.throwIfAborted()
    this.assertSessionNotRetiring(request.id)
    if (this.presetSelections.has(request.id)) throw new Error('native-headless: preset selection is in progress')
    return this.withRootExecution(request, signal, execution => execution.run(
      async (composed) => {
        this.settledRoots.delete(execution)
        const epoch = this.rootEpochs.get(request.id)
        if (epoch?.activation.isClosing) await epoch.activation.done
        const selected = this.rootEpochs.get(request.id)
        const retain = selected?.activation.retainChild()
        try {
          return await this.runTurn(request, request.id, execution.agent, composed, this.executionConfig(execution.agent),
            undefined, selected?.owner, 'root', false, undefined, observation)
        } finally { retain?.() }
      }, signal,
    ))
  }

  /**
   * Execute a human operation with the exact root Session owner before any model admission.
   * @param request - fresh or restored Session identity; no input or turn is synthesized.
   * @param operation - operation using the Program's sole writer and composed cancellation.
   * @param signal - caller cancellation before and during idle admission.
   * @param options - `shared-read` queues behind other idle reads; the default stays exclusive.
   * @returns the operation result after durable writes and idle Consumers settle; retained work may continue.
   */
  executeSessionOperation<T>(request: Pick<NativeTurnRequest, 'id' | 'resume' | 'preset' | 'route' | 'rootOrigin'>,
    operation: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>, signal: AbortSignal,
    options?: { readonly admission?: 'exclusive' | 'shared-read' }): Promise<T> {
    if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
    signal.throwIfAborted()
    this.assertSessionNotRetiring(request.id)
    if (this.presetSelections.has(request.id)) throw new Error('native-headless: preset selection is in progress')
    this.selectedRootRoute(request.id, request.route)
    const live = this.continuationOwners.get(request.id)
    const active = live === undefined ? undefined : this.activeOwners.get(live)?.owner
    if (active !== undefined) {
      if (!request.resume) throw new Error('native-headless: fresh Session identity is already active')
      if (request.rootOrigin !== undefined && active.rootOrigin !== request.rootOrigin) {
        throw new Error('native-headless: root origin differs from its attached owner')
      }
      return this.runLiveSessionOperation(active, operation, signal)
    }
    const freshAdmission = !request.resume && !this.executions.has(request.id)
    let selectedExecution: NativeAgentExecution | undefined
    let operationStarted = false
    const pending = this.withRootExecution(request, signal, (execution) => {
      if (freshAdmission) selectedExecution = execution
      return this.runIdleSessionOperation(execution, request, async (owner, effective) => {
        operationStarted = true
        return operation(owner, effective)
      }, signal, undefined, options?.admission === 'shared-read')
    })
    if (!freshAdmission) return pending
    return pending.catch(async (error: unknown) => {
      if (operationStarted || selectedExecution === undefined) throw error
      const owned = this.executions.get(request.id)
      if (owned?.execution !== selectedExecution || owned.route.id !== request.route
      || !this.canReleaseIdleExecution(request.id, owned)) throw error
      this.retiringSessions.set(request.id, owned.route.id)
      try {
        await owned.unregister()
        if (owned.route.workspaceId === undefined) this.retiringSessions.delete(request.id)
      } catch (cleanup: unknown) {
        throw new AggregateError([error, cleanup], 'native-headless: fresh Session admission and cleanup failed')
      }
      throw error
    })
  }

  private canReleaseIdleExecution(id: SessionId, owned: {
    readonly execution: NativeAgentExecution
    readonly route: Readonly<NativeRootRoute>
  }): boolean {
    const resident = this.continuationOwners.get(id)
    return owned.execution.status === 'idle' && !this.activeSessions.has(id) && resident === undefined
      && !this.rootEpochs.has(id) && !this.rootAdmissions.has(id) && !this.routeAdmissions.has(id)
      && !this.presetSelections.has(id) && !this.storageMutations.has(id)
      && ![...this.rootOperations.values()].some(agent => agent === owned.execution.agent)
      && ![...this.currentTurns.keys()].some(owner => owner.session.id === id)
  }

  private runIdleSessionOperation<T>(execution: NativeAgentExecution,
    request: Pick<NativeTurnRequest, 'id' | 'resume' | 'preset' | 'route' | 'rootOrigin'>,
    operation: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>, signal: AbortSignal,
    forkSeed?: NativeRootForkSeed, shareIdleReads = false): Promise<T> {
    this.assertSessionNotRetiring(request.id)
    return execution.runMaintenance(async (agentSignal) => {
      this.settledRoots.delete(execution)
      const composed = AbortSignal.any([agentSignal, signal])
      composed.throwIfAborted()
      const epoch = this.rootEpochs.get(request.id)
      if (epoch?.activation.isClosing) throw new Error('native-headless: root Session is closing')
      const retain = epoch?.activation.retainChild()
      let result: { value: T } | undefined
      try {
        await this.runTurn(request, request.id, execution.agent, composed, this.executionConfig(execution.agent),
          undefined, epoch?.owner, 'root', false, async (owner, effectiveSignal) => {
            effectiveSignal.throwIfAborted()
            result = { value: await operation(owner, effectiveSignal) }
          }, undefined, forkSeed)
        if (result === undefined) throw new Error('native-headless: Session operation did not run')
        return result.value
      } finally { retain?.() }
    }, shareIdleReads ? { shareIdleReads: true } : undefined)
  }

  private async forkRootSession(request: NativeRootForkRequest, signal: AbortSignal): Promise<SessionId> {
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    if (this.disposal !== undefined) throw new Error('native-headless: application is disposed')
    this.assertSessionNotRetiring(request.source)
    this.assertSessionNotRetiring(request.id)
    if (request.source === request.id || this.executions.has(request.id) || this.agents.get(NativeAgentId(request.id)) !== undefined) {
      throw new Error('native-headless: fork requires a fresh destination identity')
    }
    const sourceAgent = this.agents.get(NativeAgentId(request.source))
    if (sourceAgent !== undefined && this.executions.get(request.source)?.execution.agent !== sourceAgent) {
      throw new Error('native-headless: fork source belongs to another Program')
    }
    const resident = this.continuationOwners.get(request.source)
    let events: readonly SessionEvent[]
    let agentPreset: string | undefined
    if (resident !== undefined) {
      if (resident.session.header.cwd !== this.executionConfigFor(request.id, request.route).cwd) throw new Error('native-headless: fork source workspace differs from profile configuration')
      const active = this.activeOwners.get(resident)?.owner
      if (active === undefined || !active.writerAvailable) throw new Error('native-headless: fork source is closing')
      events = await active.readEvents()
      agentPreset = resident.session.header.agentPreset
    } else {
      await using reader = await this.storage.open(request.source, 'read', { signal: effective })
      if (reader.header.cwd !== this.executionConfigFor(request.id, request.route).cwd) throw new Error('native-headless: fork source workspace differs from profile configuration')
      events = (await reader.read(0, Number.MAX_SAFE_INTEGER, { signal: effective })).events
      agentPreset = reader.header.agentPreset
    }
    effective.throwIfAborted()
    const currentSourceAgent = this.agents.get(NativeAgentId(request.source))
    if (currentSourceAgent !== sourceAgent || currentSourceAgent !== undefined
      && this.executions.get(request.source)?.execution.agent !== currentSourceAgent) {
      throw new Error('native-headless: fork source ownership changed during observation')
    }
    const atSeq = request.atSeq
    if (atSeq !== undefined && !events.some(event => event.seq === atSeq)) {
      throw new Error('native-headless: fork source event does not exist')
    }
    const boundary = atSeq === undefined
      ? events.findLast(event => event.type === 'turn/end')
      : events.find(event => event.type === 'turn/end' && event.seq >= atSeq)
    if (boundary === undefined) throw new Error('native-headless: fork source turn has not closed')
    let cut = boundary.seq + 1
    for (const event of events.slice(cut)) {
      if (event.type === 'turn/start' || event.type === 'agent/inbox/spliced' && event.data.inserted.length !== 0) break
      cut += 1
    }
    const seed = { source: request.source, events: events.slice(0, cut), ...agentPreset === undefined ? {} : { agentPreset } }
    if (recordedOneShotWritableRoots(seed.events)) {
      throw new Error('native-headless: a fork cannot inherit expired one-shot writable roots')
    }
    if (this.executions.has(request.id) || this.agents.get(NativeAgentId(request.id)) !== undefined) {
      throw new Error('native-headless: fork destination became active during source read')
    }
    let acquired: ReturnType<typeof this.executions.get>
    try {
      const forked = await this.withRootExecution({ id: request.id, resume: false, route: request.route }, effective, (execution) => {
        acquired = this.executions.get(request.id)
        return this.runIdleSessionOperation(execution,
          { id: request.id, resume: false, route: request.route }, () => Promise.resolve(request.id), effective, seed)
      }, seed)
      this.retireStagedFiles(request.id)
      return forked
    } catch (error: unknown) {
      if (acquired === undefined) throw error
      try { await acquired.unregister() }
      catch (cleanup: unknown) { throw new AggregateError([error, cleanup], 'native-headless: fork registration cleanup failed') }
      finally { if (this.executions.get(request.id) === acquired) this.executions.delete(request.id) }
      throw error
    }
  }

  private rootSessionOperations(agent: NativeAgent, id: SessionId): NativeRootSessionOperations {
    const execution = this.agents.execution(agent)
    const lifetime = AbortSignal.any([execution.signal, this.context.signal, this.operationCancellation.signal])
    return { agent, sessionId: id, signal: lifetime,
      interruptTurn: (reason) => {
        lifetime.throwIfAborted()
        if (this.disposal !== undefined || this.executions.get(id)?.execution !== execution || this.agents.get(agent.id) !== agent) {
          throw new Error('native-headless: original root Agent is no longer live')
        }
        const epoch = this.rootEpochs.get(id)
        if (epoch === undefined || epoch.owner.session.id !== id) {
          throw new Error('native-headless: root turn interruption requires the retained Session owner')
        }
        return epoch.activation.interrupt(reason)
      },
      runIdle: <T>(operation: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> => {
        lifetime.throwIfAborted()
        signal.throwIfAborted()
        if (this.disposal !== undefined || this.executions.get(id)?.execution !== execution || this.agents.get(agent.id) !== agent) {
          throw new Error('native-headless: original root Agent is no longer live')
        }
        let owner: NativeContinuationSession | undefined
        const pending = this.runIdleSessionOperation(execution, { id, resume: true }, async (active, composed) => {
          owner = this.continuationOwners.get(id)
          return operation(active, composed)
        }, AbortSignal.any([lifetime, signal]))
        return pending.then((value) => {
          if (owner?.hasPending && !this.rootEpochs.has(id)) {
            lifetime.throwIfAborted()
            this.queueRootWake(id, execution)
          }
          return value
        })
      },
    }
  }

  private runLiveSessionOperation<T>(owner: NativeProgramActiveSession,
    operation: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    return this.runAttachedSessionOperation(owner, operation, signal, 'root')
  }

  private runAttachedSessionOperation<T>(owner: NativeProgramActiveSession,
    operation: (owner: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>, signal: AbortSignal,
    invocation: 'root' | 'delegated'): Promise<T> {
    if (owner.invocation !== invocation) throw new Error('native-headless: human operation invocation differs from its exact owner')
    const execution = this.agents.execution(owner.agent)
    if (execution.status === 'maintenance') throw new Error('native-headless: exclusive Session maintenance is active')
    const release = owner.retain()
    const controller = new AbortController()
    const composed = AbortSignal.any([signal, execution.signal, this.context.signal, this.operationCancellation.signal, controller.signal])
    const drained = Promise.withResolvers<void>()
    const detach = this.agents.onDispose(owner.agent, () => {
      controller.abort({ kind: 'disposed' })
      return drained.promise
    })
    const pending = this.agents.withInitiator(owner.agent, async () => {
      try {
        composed.throwIfAborted()
        const value = await operation(owner, composed)
        await owner.flush()
        if (execution.status === 'idle') await owner.settled({ kind: 'completed' })
        return value
      } finally {
        try { await owner.flush() } finally { detach(); release(); drained.resolve() }
      }
    })
    this.rootOperations.set(pending, owner.agent)
    void pending.then(() => { this.rootOperations.delete(pending) }, () => { this.rootOperations.delete(pending) })
    return pending
  }

  /**
   * Wait for the current retained root epoch to release its writer and owned work.
   * @param id - Session whose current Program epoch is observed.
   * @param signal - caller cancellation; it closes and drains this epoch before rejecting.
   * @returns its final turn result, or undefined when no retained epoch exists.
   * @throws AggregateError containing epoch cleanup failures and an already accepted cancellation cause.
   */
  async waitRootSettlement(id: SessionId, signal: AbortSignal): Promise<NativeTurnResult | undefined> {
    return this.waitRootEpoch(id, signal)
  }

  private async waitRootEpoch(id: SessionId, signal: AbortSignal,
    selected?: NativeContinuationActivation, foreground = false): Promise<NativeTurnResult | undefined> {
    const activation = selected ?? this.rootEpochs.get(id)?.activation
    if (activation === undefined) {
      signal.throwIfAborted()
      const execution = this.executions.get(id)?.execution
      return execution === undefined ? undefined : this.settledRoots.get(execution)
    }
    const onAbort = (): void => {
      // The awaited epoch.done reports every close failure; this callback cannot await the same transaction.
      void activation.close().catch(() => undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (readAbortFlag(signal)) onAbort()
      try {
        if (foreground && !readAbortFlag(signal)) {
          await activation.waitForeground()
          const stillCancelled = (): boolean => readAbortFlag(signal)
          if (stillCancelled()) await activation.done
        } else await activation.done
      }
      catch (error: unknown) {
        throw new AggregateError([...signal.aborted ? [signal.reason as unknown] : [], error],
          'native-headless: root epoch cleanup failed')
      }
      signal.throwIfAborted()
      return activation.lastResult
    } finally { signal.removeEventListener('abort', onAbort) }
  }

  /**
   * Execute a fresh child through the shared Agent, model, tools and Session writer.
   * @param request - exact active parent, fresh child identity and resolved composition.
   * @param signal - parent operation cancellation propagated to the child.
   * @returns the child result after writer closure and Agent release.
   * @throws when the caller does not own the active parent, the workspace changes, or depth exceeds the cap.
   */
  async executeDelegatedTurn(request: NativeDelegatedTurnRequest, signal: AbortSignal): Promise<NativeTurnResult> {
    if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
    signal.throwIfAborted()
    const parent = this.executions.get(request.parent.id)?.execution.agent
    if (parent === undefined || this.agents.get(parent.id) !== parent
      || this.agents.currentInitiator() !== parent || this.activeSessions.get(request.parent.id) !== request.parent) {
      throw new Error('native-headless: delegation requires the exact active parent Session and initiating Agent')
    }
    if (this.executions.has(request.id) || this.agents.get(NativeAgentId(request.id)) !== undefined) {
      throw new Error('native-headless: delegated Session identity is already active')
    }
    if (request.config.cwd !== request.parent.header.cwd || request.config.cwd !== this.executionConfigFor(request.parent.id).cwd) {
      throw new Error('native-headless: delegated workspace differs from the parent configuration')
    }
    const inherited = request.delegationContext
    const restricted = this.restrictedDelegationTools.get(parent)
    const delegationDepth = (inherited?.depth ?? request.parent.header.delegationDepth ?? 0) + 1
    if (!Number.isSafeInteger(delegationDepth)) throw new RangeError('native-headless: child delegation depth exceeds the safe-integer range')
    if (delegationDepth > request.maxDepth) throw new RangeError('native-headless: child delegation depth exceeds maxDepth')
    if (inherited !== undefined && (inherited.cwd !== request.parent.header.cwd || request.maxDepth > inherited.maxDepth
      || request.config.maxSteps > inherited.maxSteps
      || inherited.maxTokens !== undefined
        && (request.config.maxTokens === undefined || request.config.maxTokens > inherited.maxTokens))) {
      throw new Error('native-headless: delegated route or budgets exceed inherited authority')
    }
    const resolvedConfig: ResolvedConfig = { ...this.config, ...request.config }
    const allowedTools = inherited === undefined ? resolvedConfig.allowedTools?.filter(name => restricted?.has(name) !== true)
      : inherited.toolNames.filter(name => restricted?.has(name) !== true
        && (request.config.allowedTools === undefined || request.config.allowedTools.includes(name)))
    const config: ResolvedConfig = { ...resolvedConfig,
      ...allowedTools === undefined ? {} : { allowedTools },
      ...(inherited === undefined ? {} : {
        builtinTools: resolvedConfig.builtinTools && inherited.builtinToolNames.some(name => allowedTools?.includes(name)),
      }) }
    const delegationContext = inherited === undefined ? undefined : Object.freeze({
      ...inherited, depth: delegationDepth, maxDepth: request.maxDepth, cwd: config.cwd,
      provider: config.provider, model: config.model,
      ...config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort },
      toolNames: Object.freeze([...(allowedTools ?? [])]),
      builtinToolNames: Object.freeze(inherited.builtinToolNames.filter(name => allowedTools?.includes(name))),
      programToolNames: Object.freeze(inherited.programToolNames.filter(name => restricted?.has(name) !== true)),
    })
    const scope = new NativeScope(parent.scope)
    const composition = new ResourceOwner()
    let operationFailure: { error: unknown } | undefined
    let releaseParent: (() => void) | undefined
    const releaseResidentParent = this.continuationRuntime.retainChild(parent)
    try {
      return await this.withExecution(request.id, (execution) => {
        releaseParent = this.agents.onDispose(parent, () => execution.dispose())
        if (restricted !== undefined) this.restrictedDelegationTools.set(execution.agent, restricted)
        return execution.run(async (composed) => {
          await request.prepare?.({ agent: execution.agent, own: dispose => composition.own(dispose) })
          composed.throwIfAborted()
          const completedTurns = request.seed
          const forkSeed = completedTurns === undefined || completedTurns.length === 0 ? undefined
            : { source: request.parent.id, events: completedTurns }
          return this.runTurn({ ...request, resume: false,
            ...(delegationContext === undefined ? {} : { delegationContext }) }, request.id, execution.agent,
          composed, config, { parentSession: request.parent.id, delegationDepth }, undefined, 'delegated',
          false, undefined, undefined, forkSeed)
        }, signal)
      }, scope, parent)
    } catch (error: unknown) {
      operationFailure = { error }
      throw error
    } finally {
      releaseParent?.()
      const releases = await Promise.allSettled([Promise.resolve().then(() => composition.dispose())])
      const owned = this.executions.get(request.id)
      if (owned !== undefined) {
        try {
          releases.push(...await Promise.allSettled([Promise.resolve().then(() => owned.unregister())]))
        } finally { this.executions.delete(request.id) }
      }
      const failures = releases.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
      if (failures.length > 0) {
        releaseResidentParent?.()
        if (operationFailure !== undefined) failures.unshift(operationFailure.error)
        if (failures.length === 1) throw failures[0]
        throw new AggregateError(failures, 'native-headless: delegated execution and cleanup failed')
      }
      releaseResidentParent?.()
    }
  }

  private async selectRootPreset(request: NativeAgentPresetSelectionRequest & { readonly route: NativeRootRouteId },
    signal: AbortSignal): Promise<NativeAgentPresetFacts> {
    const registry = this.agentPresets
    if (registry === undefined) throw new Error('native-headless: preset Registry is unavailable')
    if (this.presetSelections.has(request.id)) throw new Error('native-headless: preset selection is already in progress')
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    this.assertSessionNotRetiring(request.id)
    this.presetSelections.add(request.id)
    let lease: NativeAgentPresetLease | undefined
    const ownership = { successorOwnsLease: false }
    try {
      const route = this.selectedRootRoute(request.id, request.route)
      if (!this.rootEpochs.has(request.id)) {
        await using reader = await this.storage.open(request.id, 'read', { signal: effective })
        if (reader.header.cwd !== route.configuration.cwd) throw new Error('native-headless: restored workspace differs from profile configuration')
        const history = await reader.read(0, Number.MAX_SAFE_INTEGER, { signal: effective })
        effective.throwIfAborted()
        const facts = foldNativeAgentPresetFacts(reader.header, history.events)
        if (facts.locked) throw new Error('native-headless: started Session cannot select a preset')
        if (facts.revision !== request.expectedRevision) throw new Error('native-headless: preset selection revision conflict')
        registry.resolvePreset({ fresh: false, facts, preset: request.preset })
      }
      return await this.withRootExecution({ id: request.id, resume: true, route: request.route }, effective, async (execution) => {
        const owned = this.executions.get(request.id)
        if (owned?.execution !== execution) throw new Error('native-headless: original preset Agent is no longer live')
        const epoch = this.rootEpochs.get(request.id)
        if (execution.status !== 'idle' || epoch?.activation.isRetained || epoch?.owner.hasPending) {
          throw new Error('native-headless: preset selection requires an idle unretained blank Session')
        }
        let selected: NativeAgentPresetFacts | undefined
        await this.runIdleSessionOperation(execution, { id: request.id, resume: true }, async (owner, operationSignal) => {
          const facts = foldNativeAgentPresetFacts(owner.session.header, await owner.readEvents())
          if (facts.locked) throw new Error('native-headless: started Session cannot select a preset')
          if (facts.revision !== request.expectedRevision) throw new Error('native-headless: preset selection revision conflict')
          const target = registry.resolvePreset({ fresh: false, facts, preset: request.preset })
          if (target === null) throw new Error('native-headless: explicit preset resolved without a standing composition')
          lease = registry.acquire(target)
          operationSignal.throwIfAborted()
          lease.signal.throwIfAborted()
          if (facts.preset === target.id && owned.presetLease?.generation === target.generation) {
            selected = facts
            return
          }
          const event = owner.append('agent-preset/selected', { agentPreset: target.id })
          await owner.flush()
          selected = { preset: target.id, revision: event.seq, locked: false }
        }, effective)
        if (selected === undefined || lease === undefined) throw new Error('native-headless: preset selection was not accepted')
        if (owned.presetLease?.generation === lease.generation) return selected
        // Accepted selection remains durable even if old cleanup or successor activation fails.
        try { await owned.unregister() } finally {
          if (this.executions.get(request.id) === owned) this.executions.delete(request.id)
        }
        effective.throwIfAborted()
        lease.signal.throwIfAborted()
        await this.withExecution(request.id, () => Promise.resolve(), new NativeScope(lease.scope),
          undefined, lease, this.workspaceRoutes.resolve(request.route))
        ownership.successorOwnsLease = true
        return selected
      })
    } finally {
      this.presetSelections.delete(request.id)
      if (!ownership.successorOwnsLease) await lease?.release()
    }
  }

  private selectedRootRoute(id: SessionId, explicit?: NativeRootRouteId): Readonly<NativeRootRoute> {
    const existing = this.executions.get(id)?.route ?? this.routeAdmissions.get(id)
    if (existing !== undefined) {
      if (explicit !== undefined && explicit !== existing.id) throw new Error('native-headless: Session is bound to another root route')
      this.workspaceRoutes.resolve(existing.id)
      return existing
    }
    return this.workspaceRoutes.resolve(explicit === undefined ? resolveRootRoute(this.config).id : explicit)
  }

  private assertSessionNotRetiring(id: SessionId): void {
    if (this.retiringSessions.has(id)) throw new Error('native-headless: Session idle retirement is in progress')
  }

  private releaseIdleRoot(request: {
    readonly route: NativeRootRouteId
    readonly id: SessionId
    readonly expectedOwner: NativeActiveSessionOwner
  }, signal: AbortSignal): Promise<void> {
    const { expectedOwner } = request
    const binding = this.rootOwnerBindings.get(expectedOwner)
    if (binding !== undefined && binding.route.id !== request.route) {
      throw new Error('native-headless: idle retirement route does not match its former root owner')
    }
    if (binding === undefined || expectedOwner.invocation !== 'root' || expectedOwner.rootOperations === undefined
      || expectedOwner.session.id !== request.id || expectedOwner.agent.id !== NativeAgentId(request.id)
      || binding.agent !== expectedOwner.agent || binding.sessionId !== request.id
      || expectedOwner.rootOperations.agent !== expectedOwner.agent || expectedOwner.rootOperations.sessionId !== request.id) {
      throw new Error('native-headless: idle retirement requires this Program\'s former root owner')
    }
    const prior = this.idleRetirements.get(request.id)
    if (prior !== undefined && (prior.owner !== expectedOwner || prior.route.id !== request.route)) {
      throw new Error('native-headless: another root owner is retiring this Session')
    }
    if (binding.retirement !== undefined) return binding.retirement
    signal.throwIfAborted()
    if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')

    const route = this.workspaceRoutes.resolve(request.route)
    const owned = this.executions.get(request.id)
    if (route.workspaceId === undefined || binding.route !== route || owned === undefined || owned.route !== route
      || owned.execution.agent !== binding.agent || this.agents.get(binding.agent.id) !== binding.agent) {
      throw new Error('native-headless: idle retirement route or Agent identity changed')
    }
    const resident = this.continuationOwners.get(request.id)
    const active = resident === undefined ? undefined : this.activeOwners.get(resident)?.owner
    const rootOperation = [...this.rootOperations.values()].some(agent => agent === binding.agent)
    const busy: string[] = []
    if (owned.execution.status !== 'idle') busy.push(`Agent ${owned.execution.status}`)
    if (this.activeSessions.has(request.id)) busy.push('active Session')
    if (resident !== undefined) busy.push(resident.hasPending ? 'pending inbox' : 'resident Session owner')
    if (active !== undefined) busy.push('active Session owner')
    if (this.rootEpochs.has(request.id)) busy.push('root epoch')
    if (this.rootAdmissions.has(request.id) || this.routeAdmissions.has(request.id)) busy.push('root admission')
    if (this.presetSelections.has(request.id)) busy.push('preset selection')
    if (this.storageMutations.has(request.id)) busy.push('storage mutation')
    if (rootOperation) busy.push('root operation')
    if ([...this.currentTurns.keys()].some(owner => owner.session.id === request.id)) busy.push('current turn')
    if (busy.length > 0) throw new Error(`native-headless: idle retirement requires a settled Session (${busy.join(', ')})`)

    const completion = Promise.withResolvers<void>()
    binding.retirement = completion.promise
    this.idleRetirements.set(request.id, { owner: expectedOwner, route, promise: completion.promise })
    this.retiringSessions.set(request.id, route.id)
    void Promise.resolve().then(() => owned.unregister()).then(completion.resolve, completion.reject)
    return completion.promise
  }

  private mutateStoredSession<T>(id: SessionId, route: Readonly<NativeRootRoute>, signal: AbortSignal,
    operation: (effective: AbortSignal) => Promise<T>, allowIdleRetirement = false): Promise<T> {
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    if (allowIdleRetirement) {
      const retirement = this.idleRetirements.get(id)
      if (this.retiringSessions.has(id) && retirement?.route !== route) {
        throw new Error('native-headless: Session deletion does not match its accepted idle retirement')
      }
    } else this.assertSessionNotRetiring(id)
    if (this.disposal !== undefined) throw new Error('native-headless: application is disposed')
    if (this.workspaceRoutes.resolve(route.id) !== route) throw new Error('native-headless: Session mutation route changed during admission')
    const owned = this.executions.get(id)
    const registered = this.agents.get(NativeAgentId(id))
    if (this.storageMutations.has(id) || this.rootAdmissions.has(id) || this.presetSelections.has(id)
      || this.continuationOwners.has(id) || this.rootEpochs.has(id)
      || registered !== undefined && owned?.execution.agent !== registered
      || owned !== undefined && (owned.execution.status !== 'idle' || owned.route.id !== route.id
        || [...this.executions.values()].some(child => child !== owned && child.interactionRoot === owned.execution.agent)
        || [...this.rootOperations.values()].includes(owned.execution.agent))) {
      throw new Error('native-headless: Session storage mutation requires an inactive identity')
    }
    const done = Promise.resolve().then(async () => {
      if (owned !== undefined) {
        try { await owned.unregister() } catch (error: unknown) {
          this.storageCleanupFailures.push(error)
          throw error
        }
      }
      effective.throwIfAborted()
      return operation(effective)
    })
    const admission = { route, done }
    this.storageMutations.set(id, admission)
    const release = (): void => { if (this.storageMutations.get(id) === admission) this.storageMutations.delete(id) }
    void done.then(release, release)
    return done
  }

  private trackStorageRequest<T>(operation: () => Promise<T>): Promise<T> {
    if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
    const pending = operation()
    this.storageRequests.add(pending)
    const release = (): void => { this.storageRequests.delete(pending) }
    void pending.then(release, release)
    return pending
  }

  private async stageFileStream(request: {
    readonly route: NativeRootRouteId
    readonly id: SessionId
    readonly data: AsyncIterable<Uint8Array>
    readonly name?: string
  }, signal: AbortSignal): Promise<NativeStagedFileReceipt> {
    const attachments = this.attachments
    if (attachments === undefined) throw new Error('native-headless: file attachments are unavailable')
    return this.stageFile(request, signal, effective => attachments.saveFileStream({ data: request.data,
      ...(request.name === undefined ? {} : { name: request.name }), signal: effective }))
  }

  private async stageEncodedFile(request: {
    readonly route: NativeRootRouteId
    readonly id: SessionId
    readonly data: string
    readonly name?: string
  }, signal: AbortSignal): Promise<NativeStagedFileReceipt> {
    const attachments = this.attachments
    if (attachments === undefined) throw new Error('native-headless: file attachments are unavailable')
    return this.stageFile(request, signal, async () => {
      signal.throwIfAborted()
      const file = await attachments.admitEncodedFile({ data: request.data,
        ...(request.name === undefined ? {} : { name: request.name }) })
      signal.throwIfAborted()
      return file
    })
  }

  private async stageFile(request: { readonly route: NativeRootRouteId; readonly id: SessionId; readonly name?: string },
    signal: AbortSignal, save: (signal: AbortSignal) => Promise<NativeStagedFileBlock['attachment']>): Promise<NativeStagedFileReceipt> {
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    if (this.storageMutations.has(request.id)) throw new Error('native-headless: Session storage mutation is in progress')
    const route = this.rootExecution.resolve(request.route)
    if (this.storageMutations.has(request.id)) throw new Error('native-headless: Session storage mutation is in progress')
    const session = this.stagedFileSession(request.id, route.id)
    const assertGeneration = (): void => {
      if (this.storageMutations.has(request.id) || this.stagedFileSessions.get(request.id) !== session) {
        throw new Error('native-headless: staged file Session generation changed during upload')
      }
    }
    const captureHeader = (header: SessionHeader): void => {
      if (header.cwd !== route.configuration.cwd) {
        throw new Error('native-headless: staged file Session workspace differs from selected route')
      }
      if (session.header === undefined) session.header = structuredClone(header)
      else if (!isDeepStrictEqual(header, session.header)) {
        throw new Error('native-headless: staged file Session generation changed during upload')
      }
    }
    try {
      const stored = await this.storage.stat(request.id, { signal: effective })
      assertGeneration()
      if (stored === undefined) throw new SessionPersistenceNotFoundError(request.id)
      captureHeader(stored.header)
      const file = await save(effective)
      effective.throwIfAborted()
      assertGeneration()
      const currentRoute = this.rootExecution.resolve(request.route)
      const current = await this.storage.stat(request.id, { signal: effective })
      assertGeneration()
      if (currentRoute.id !== session.route) throw new Error('native-headless: staged file Session route changed during upload')
      if (current === undefined) throw new SessionPersistenceNotFoundError(request.id)
      captureHeader(current.header)
      effective.throwIfAborted()
      assertGeneration()
      const receiptId = brandString<NativeStagedFileReceiptId>(randomUUID())
      const block: NativeStagedFileBlock = deepFreeze({ type: 'file', attachment: structuredClone(file) })
      session.receipts.set(receiptId, { block, reserved: false })
      return { receiptId, name: file.name, bytes: file.bytes }
    } catch (error: unknown) {
      if (this.stagedFileSessions.get(request.id) === session && session.header === undefined && session.receipts.size === 0) {
        this.stagedFileSessions.delete(request.id)
      }
      throw error
    }
  }

  private stagedFileSession(id: SessionId, route: NativeRootRouteId): NativeStagedFileSession {
    const current = this.stagedFileSessions.get(id)
    if (current !== undefined) {
      if (current.route !== route) throw new Error('native-headless: staged file receipt belongs to another root route')
      return current
    }
    const session: NativeStagedFileSession = { route, header: undefined, generation: {}, receipts: new Map() }
    this.stagedFileSessions.set(id, session)
    return session
  }

  private prepareStagedFiles(request: {
    readonly owner: NativeActiveSessionOwner
    readonly receiptIds: readonly NativeStagedFileReceiptId[]
    readonly signal: AbortSignal
    readonly createMessage: (files: readonly NativeStagedFileBlock[]) => UserMessage
  },
  target: InboxTarget): NativeStagedFileAdmission {
    request.signal.throwIfAborted()
    if (this.disposal !== undefined || this.context.signal.aborted) throw new Error('native-headless: application is disposed')
    const route = this.rootExecution.capture(request.owner)
    const id = request.owner.session.id
    const session = this.stagedFileSessions.get(id)
    if (session === undefined || session.route !== route.id || session.header === undefined
      || !isDeepStrictEqual(session.header, request.owner.session.header)) {
      throw new Error('native-headless: staged file receipt does not match the exact root Session')
    }
    if (new Set(request.receiptIds).size !== request.receiptIds.length) throw new Error('native-headless: staged file receipts must be unique')
    const selected = request.receiptIds.map((receiptId) => {
      const entry = session.receipts.get(receiptId)
      if (entry === undefined || entry.reserved) throw new Error('native-headless: staged file receipt is unavailable')
      return [receiptId, entry] as const
    })
    for (const [, entry] of selected) entry.reserved = true
    let message: UserMessage
    let removeObserver = (): void => {}
    let terminal: 'accepted' | 'refused' | 'uncertain' | undefined
    const settle = (outcome: 'accepted' | 'refused' | 'uncertain'): boolean => {
      if (terminal !== undefined) return false
      terminal = outcome
      removeObserver()
      for (const [receiptId, entry] of selected) {
        if (session.receipts.get(receiptId) !== entry) continue
        if (outcome === 'refused') entry.reserved = false
        else session.receipts.delete(receiptId)
      }
      return true
    }
    try {
      const files = selected.map(([, entry]) => structuredClone(entry.block))
      message = request.createMessage(files)
      const messageFiles = message.content.filter((block): block is NativeStagedFileBlock => block.type === 'file')
      if (messageFiles.length !== selected.length || messageFiles.some((block, index) => {
        const stored = selected[index]?.[1].block
        return stored === undefined || !isDeepStrictEqual(block, stored)
      })) {
        throw new Error('native-headless: staged file message must preserve the selected file references in order')
      }
      message = deepFreeze(structuredClone(message))
      removeObserver = request.owner.onEvent((event) => {
        if (event.type !== 'agent/inbox/spliced' || event.data.target !== target) return
        const inserted = event.data.inserted.find(candidate => candidate.id === message.id)
        if (inserted === undefined) return
        if (isDeepStrictEqual(inserted, message)) settle('accepted')
        else settle('uncertain')
      })
    } catch (error: unknown) {
      settle('refused')
      throw error
    }
    const admission: NativeStagedFileAdmission = {
      message, accepted: () => { settle('accepted') }, refused: () => { settle('refused') }, uncertain: () => { settle('uncertain') },
    }
    this.stagedFileAdmissionOutcomes.set(admission, () => terminal)
    return admission
  }

  private async enqueueStagedFiles(request: {
    readonly owner: NativeActiveSessionOwner
    readonly receiptIds: readonly NativeStagedFileReceiptId[]
    readonly target: InboxTarget
    readonly wake: boolean
    readonly signal: AbortSignal
    readonly createMessage: (files: readonly NativeStagedFileBlock[]) => UserMessage
  }): Promise<MessageId> {
    const admission = this.prepareStagedFiles(request, request.target)
    let pending: Promise<MessageId>
    try { pending = request.owner.enqueue(admission.message, request.target, request.wake, request.signal) }
    catch (error: unknown) { admission.refused(); throw error }
    try {
      const id = await pending
      if (id !== admission.message.id) throw new Error('native-headless: staged file admission returned a different message identity')
      admission.accepted()
      return id
    } catch (error: unknown) {
      admission.uncertain()
      const outcome = this.stagedFileAdmissionOutcomes.get(admission)?.()
      if (outcome === 'accepted') return admission.message.id
      if (outcome === 'uncertain') throw new Error('native-headless: staged file admission is uncertain; upload the file again before retrying', { cause: error })
      throw error
    }
  }

  private retireStagedFiles(id: SessionId): void { this.stagedFileSessions.delete(id) }

  private deleteStoredSession(request: { readonly route: NativeRootRouteId; readonly id: SessionId },
    signal: AbortSignal): Promise<SessionDeletionReceipt> {
    const route = this.rootExecution.resolve(request.route)
    const deletion = this.storage.deletions
    if (deletion === undefined) throw new Error('native-headless: Session deletion is unavailable')
    return this.mutateStoredSession(request.id, route, signal, async (effective) => {
      const stored = await this.storage.stat(request.id, { signal: effective })
      if (stored === undefined) throw new SessionPersistenceNotFoundError(request.id)
      if (stored.header.cwd !== route.configuration.cwd) throw new Error('native-headless: Session deletion workspace differs from selected route')
      return deletion.delete(request.id, { signal: effective, expectedRevision: stored.revision })
    }, true).then((receipt) => {
      this.retireStagedFiles(request.id)
      return receipt
    })
  }

  private async restoreStoredSession(request: { readonly route: NativeRootRouteId; readonly id: SessionDeletionId },
    signal: AbortSignal): Promise<SessionId> {
    const route = this.rootExecution.resolve(request.route)
    const deletion = this.storage.deletions
    if (deletion === undefined) throw new Error('native-headless: Session deletion is unavailable')
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    const header = await deletion.inspect(request.id, { signal: effective })
    if (header.cwd !== route.configuration.cwd) throw new Error('native-headless: Session restoration workspace differs from selected route')
    const restored = await this.mutateStoredSession(header.id, route, effective, current =>
      deletion.restore(request.id, { signal: current, expectedCwd: route.configuration.cwd }))
    this.retireStagedFiles(restored)
    return restored
  }

  private async listStoredDeletions(request: { readonly route: NativeRootRouteId; readonly limit: number },
    signal: AbortSignal): Promise<readonly SessionDeletionReceipt[]> {
    const route = this.rootExecution.resolve(request.route)
    if (!Number.isSafeInteger(request.limit) || request.limit <= 0) throw new RangeError('native-headless: deletion receipt limit must be positive')
    const deletion = this.storage.deletions
    if (deletion === undefined) throw new Error('native-headless: Session deletion is unavailable')
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    const matching: SessionDeletionReceipt[] = []
    for (const receipt of await deletion.list({ signal: effective })) {
      const header = await deletion.inspect(receipt.id, { signal: effective })
      if (header.cwd !== route.configuration.cwd) continue
      if (matching.length === request.limit) throw new RangeError('native-headless: deletion receipt limit exceeded')
      matching.push({ id: receipt.id, sessionId: receipt.sessionId })
    }
    return matching
  }

  private executionConfigFor(id: SessionId, route?: NativeRootRouteId): Readonly<Config> {
    return { ...this.config, ...this.selectedRootRoute(id, route).configuration }
  }

  private executionConfig(agent: NativeAgent): Readonly<Config> {
    const owned = this.executions.get(SessionId(agent.id))
    if (owned?.execution.agent !== agent) throw new Error('native-headless: Agent configuration requires exact Program ownership')
    return { ...this.config, ...owned.route.configuration }
  }

  private rootDefaults(config: Readonly<Config>): Readonly<Config> {
    const selection = this.defaultModelSelection?.()
    return selection === undefined ? config : { ...config, ...selection }
  }

  private withRootExecution<T>(request: Pick<NativeTurnRequest, 'id' | 'resume' | 'preset' | 'route'>, signal: AbortSignal,
    task: (execution: NativeAgentExecution) => Promise<T>, forkSeed?: NativeRootForkSeed): Promise<T> {
    this.assertSessionNotRetiring(request.id)
    if (this.storageMutations.has(request.id)) throw new Error('native-headless: Session storage mutation is in progress')
    if (request.preset !== undefined) {
      if (request.resume || forkSeed !== undefined) throw new Error('native-headless: explicit preset is fresh-only')
      if (this.agentPresets === undefined) throw new Error('native-headless: explicit preset requires the preset Registry')
      if (this.executions.has(request.id) || this.rootAdmissions.has(request.id)) throw new Error('native-headless: fresh preset identity is already admitted')
    }
    const selectedRoute = this.selectedRootRoute(request.id, request.route)
    if (this.executions.has(request.id)) {
      return this.withExecution(request.id, task, undefined, undefined, undefined, selectedRoute)
    }
    let admission = this.rootAdmissions.get(request.id)
    if (admission === undefined) {
      this.routeAdmissions.set(request.id, selectedRoute)
      admission = this.agentPresets === undefined
        ? this.admitRootRoute(request, selectedRoute, signal)
        : this.admitRootPreset(request, signal, forkSeed)
      this.rootAdmissions.set(request.id, admission)
      const selected = admission
      void selected.then(() => {
        if (this.rootAdmissions.get(request.id) === selected) {
          this.rootAdmissions.delete(request.id)
          this.routeAdmissions.delete(request.id)
        }
      }, () => {
        if (this.rootAdmissions.get(request.id) === selected) {
          this.rootAdmissions.delete(request.id)
          this.routeAdmissions.delete(request.id)
        }
      })
    }
    return admission.then(() => {
      signal.throwIfAborted()
      this.context.signal.throwIfAborted()
      const owned = this.executions.get(request.id)
      if (owned === undefined) throw new Error('native-headless: root Agent admission was cancelled')
      owned.presetLease?.signal.throwIfAborted()
      return task(owned.execution)
    })
  }

  private async admitRootRoute(request: Pick<NativeTurnRequest, 'id' | 'resume'>,
    route: Readonly<NativeRootRoute>, signal: AbortSignal): Promise<void> {
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    const stored = await this.storage.stat(request.id, { signal: effective })
    effective.throwIfAborted()
    if (request.resume) {
      if (stored === undefined) throw new Error('native-headless: restored Session does not exist')
      if (stored.header.cwd !== route.configuration.cwd) throw new Error('native-headless: restored workspace differs from profile configuration')
    } else if (stored !== undefined) {
      throw new Error('native-headless: fresh Session identity already exists')
    }
    await this.withExecution(request.id, () => Promise.resolve(), undefined, undefined, undefined, route)
  }

  private async admitRootPreset(request: Pick<NativeTurnRequest, 'id' | 'resume' | 'preset' | 'route'>, signal: AbortSignal,
    forkSeed?: NativeRootForkSeed): Promise<void> {
    const registry = this.agentPresets
    if (registry === undefined) throw new Error('native-headless: preset Registry is unavailable')
    const effective = AbortSignal.any([signal, this.context.signal, this.operationCancellation.signal])
    effective.throwIfAborted()
    let facts = foldNativeAgentPresetFacts(forkSeed ?? {}, forkSeed?.events ?? [])
    if (request.resume) {
      await using reader = await this.storage.open(request.id, 'read', { signal: effective })
      if (reader.header.cwd !== this.executionConfigFor(request.id, request.route).cwd) throw new Error('native-headless: restored workspace differs from profile configuration')
      const stored = await reader.read(0, Number.MAX_SAFE_INTEGER, { signal: effective })
      facts = foldNativeAgentPresetFacts(reader.header, stored.events)
    } else if (await this.storage.stat(request.id, { signal: effective }) !== undefined) {
      throw new Error('native-headless: fresh Session identity already exists')
    }
    effective.throwIfAborted()
    const preset = registry.resolvePreset({ fresh: !request.resume && forkSeed === undefined, facts,
      ...request.preset === undefined ? {} : { preset: request.preset } })
    const lease = preset === null ? undefined : registry.acquire(preset)
    try {
      lease?.signal.throwIfAborted()
      effective.throwIfAborted()
      await this.withExecution(request.id, () => Promise.resolve(),
        new NativeScope(lease?.scope ?? this.executionScope), undefined, lease, this.selectedRootRoute(request.id, request.route))
    } catch (error: unknown) {
      await lease?.release()
      throw error
    }
  }

  private withExecution<T>(
    id: ReturnType<typeof SessionId>, task: (execution: NativeAgentExecution) => Promise<T>,
    scope?: NativeScope, parent?: NativeAgent, presetLease?: NativeAgentPresetLease, route?: Readonly<NativeRootRoute>,
  ): Promise<T> {
    this.assertSessionNotRetiring(id)
    if (this.storageMutations.has(id)) throw new Error('native-headless: Session storage mutation is in progress')
    let owned = this.executions.get(id)
    if (owned === undefined) {
      const parentLease = parent === undefined ? undefined : this.executions.get(SessionId(parent.id))?.presetLease
      const lease = presetLease ?? (parentLease === undefined ? undefined
        : this.agentPresets?.acquire(parentLease))
      let unregister: (() => Promise<void>) | undefined
      try {
        lease?.signal.throwIfAborted()
        const agent: NativeAgent = { id: NativeAgentId(id), scope: scope ?? new NativeScope(this.executionScope) }
        const registered = this.agents.register(agent)
        unregister = registered
        lease?.signal.throwIfAborted()
        const parentExecution = parent === undefined ? undefined : this.executions.get(SessionId(parent.id))
        if (parent !== undefined && (parentExecution?.execution.agent !== parent || this.agents.get(parent.id) !== parent)) {
          throw new Error('native-headless: interaction parent is not owned by this Program')
        }
        const execution = this.agents.execution(agent)
        let cleanup: Promise<void> | undefined
        let abort: (() => void) | undefined
        const release = (): Promise<void> => cleanup ??= (async () => {
          const resident = this.continuationOwners.get(id)
          const active = resident === undefined ? undefined : this.activeOwners.get(resident)
          const drained = await Promise.allSettled([execution.dispose(),
            this.rootEpochs.get(id)?.activation.close() ?? Promise.resolve()])
          const failures = drained.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
          const resources = await Promise.allSettled([resident?.close(), active?.release(), active?.owner.dispose()])
          failures.push(...resources.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : []))
          try { await registered() } catch (error: unknown) { failures.push(error) }
          if (abort !== undefined) lease?.signal.removeEventListener('abort', abort)
          const failure = failures.length === 0 ? undefined : new AggregateError(failures, 'native-headless: preset Agent cleanup failed')
          await lease?.release(failure)
          if (failure !== undefined) throw thrownError(failure)
          if (this.executions.get(id)?.execution === execution) this.executions.delete(id)
        })()
        owned = { execution, unregister: release, route: route ?? parentExecution?.route ?? resolveRootRoute(this.config),
          interactionRoot: parentExecution?.interactionRoot ?? agent,
          ...lease === undefined ? {} : { presetLease: lease } }
        if (lease !== undefined) {
          abort = () => {
            const pending = release()
            this.presetCleanups.add(pending)
            void pending.then(() => { this.presetCleanups.delete(pending) }, (error: unknown) => {
              this.presetCleanups.delete(pending)
              this.presetCleanupFailures.push(error)
            })
          }
          lease.signal.addEventListener('abort', abort, { once: true })
        }
      } catch (error: unknown) {
        return (async () => {
          const failures: unknown[] = [error]
          try { await unregister?.() } catch (cleanup: unknown) { failures.push(cleanup) }
          const cleanupFailure = failures.length === 1 ? undefined
            : new AggregateError(failures.slice(1), 'native-headless: Agent registration cleanup failed')
          try { await lease?.release(cleanupFailure) } catch (cleanup: unknown) { failures.push(cleanup) }
          if (failures.length > 1) throw new AggregateError(failures, 'native-headless: Agent registration cleanup failed')
          throw error
        })()
      }
      this.executions.set(id, owned)
    }
    return task(owned.execution)
  }

  private async deliverContinuationInput(sender: NativeAgent, session: Session, id: SessionId,
    message: UserMessage, target: InboxTarget, wake: boolean, signal: AbortSignal): Promise<MessageId> {
    signal.throwIfAborted()
    if (this.agents.get(sender.id) !== sender || sender.id !== NativeAgentId(session.id)) {
      throw new Error('native-headless: continuation sender is not the exact live Agent')
    }
    const recipient = this.executions.get(id)?.execution
    if (recipient === undefined || recipient.status === 'closing' || recipient.status === 'disposed') {
      throw new Error('native-headless: continuation recipient is not live')
    }
    const interruption = this.rootInterruptions.get(recipient) ?? 0
    if (id !== session.id && session.header.parentSession !== id) {
      const reader = await this.storage.open(id, 'read', { signal })
      try {
        if (reader.header.parentSession !== session.id || reader.header.origin !== 'subagent') {
          throw new Error('native-headless: continuation recipient is not adjacent')
        }
      } finally { await reader.close() }
    }
    const live = this.continuationOwners.get(id)
    let accepted: MessageId
    const rootEpoch = this.rootEpochs.get(id)
    if (rootEpoch !== undefined) {
      return wake ? rootEpoch.activation.enqueue(message, target, signal) : rootEpoch.owner.enqueue(message, target, signal)
    }
    if (live !== undefined && !live.isClosing) {
      accepted = await live.enqueue(message, target, signal)
    } else {
      const admit = async (agentSignal: AbortSignal): Promise<MessageId> => {
        const owner = await NativeContinuationSession.restore(this.storage, id, AbortSignal.any([signal, agentSignal]))
        try { return await owner.enqueue(message, target, signal) } finally { await owner.close() }
      }
      accepted = await (recipient.status === 'idle' ? recipient.runMaintenance(admit)
        : this.admitContinuationWhileBusy(recipient, id, message, target, signal, admit))
    }
    if (wake) this.queueRootWake(id, recipient, interruption)
    return accepted
  }

  private async admitContinuationWhileBusy(recipient: NativeAgentExecution, id: SessionId, message: UserMessage,
    target: InboxTarget, signal: AbortSignal, admit: (signal: AbortSignal) => Promise<MessageId>): Promise<MessageId> {
    const registry = this.activeSessionRegistry
    if (registry === undefined) return recipient.run(admit, signal)
    const effective = AbortSignal.any([signal, recipient.signal, this.context.signal])
    const queuedCancellation = new AbortController()
    const selectedLiveOwner = new Error('native-headless: continuation admitted by the active owner')
    const accepted = Promise.withResolvers<MessageId>()
    let claimed = false
    const attached = (owner: NativeActiveSessionOwner): Promise<void> => {
      if (claimed || owner.agent !== recipient.agent || owner.session.id !== id || !owner.writerAvailable
        || this.executions.get(id)?.execution !== recipient || this.agents.get(recipient.agent.id) !== recipient.agent) {
        return Promise.resolve()
      }
      claimed = true
      queuedCancellation.abort(selectedLiveOwner)
      // The attachment callback does not wait for an operation queued behind this same turn.
      void owner.enqueue(message, target, false, effective).then(accepted.resolve, accepted.reject)
      return Promise.resolve()
    }
    const release = registry.onAttached(attached)
    const queued = recipient.run(async (composed) => {
      if (claimed) return accepted.promise
      claimed = true
      return admit(composed)
    }, AbortSignal.any([effective, queuedCancellation.signal]))
    void queued.then(accepted.resolve, (error: unknown) => {
      if (error !== selectedLiveOwner) accepted.reject(error)
    })
    for (const owner of registry.owners()) void attached(owner)
    try { return await accepted.promise }
    finally {
      await release()
      try { await queued } catch (error: unknown) {
        // The live owner cancels only the still-queued alternative, before its body can acquire a writer.
        if (error !== selectedLiveOwner) throw error
      }
    }
  }

  private queueRootWake(id: SessionId, recipient: NativeAgentExecution,
    interruption = this.rootInterruptions.get(recipient) ?? 0): void {
    const operation = recipient.run(async (agentSignal) => {
      if ((this.rootInterruptions.get(recipient) ?? 0) !== interruption) {
        // Cancellation parks unclaimed input until a later wake.
        return { exitCode: 0 }
      }
      const owner = await NativeContinuationSession.restore(this.storage, id, agentSignal)
      try {
        if (!owner.hasPending) return { exitCode: 0 }
        return await this.runTurn({ id, resume: true }, id, recipient.agent, agentSignal, this.executionConfig(recipient.agent), undefined, owner, 'root')
      } finally {
        if (!this.rootEpochs.has(id)) {
          try { await this.releaseActiveOwner(owner) } finally {
            await owner.close()
            if (this.continuationOwners.get(id) === owner) this.continuationOwners.delete(id)
          }
        }
      }
    })
    this.noticeWakes.add(operation)
    void operation.then(() => { this.noticeWakes.delete(operation) }, (error: unknown) => {
      this.noticeWakes.delete(operation)
      // This execution's own abort reason is expected cancellation. Every other rejection stays a cleanup failure.
      if (error !== recipient.signal.reason) this.noticeFailures.push(error)
    })
  }

  private async admitRootOrigin(owner: NativeContinuationSession, requested: 'scheduled' | undefined,
    invocation: 'root' | 'delegated', activeOwner: NativeActiveSessionOwner | undefined): Promise<'scheduled' | undefined> {
    if (requested !== undefined && invocation !== 'root') {
      throw new Error('native-headless: scheduled origin requires the selected root executor')
    }
    const scheduled = requested === 'scheduled' || owner.scheduledRoot
    if (activeOwner !== undefined && activeOwner.rootOrigin !== (scheduled ? 'scheduled' : undefined)) {
      throw new Error('native-headless: root origin differs from its attached owner')
    }
    if (!scheduled) return undefined
    if (!owner.scheduledRoot) await owner.markScheduledRoot()
    return 'scheduled'
  }

  private async ensureActiveOwner(owner: NativeContinuationSession, agent: NativeAgent,
    invocation: 'root' | 'delegated', config: Config,
    rootOrigin: 'scheduled' | undefined): Promise<NativeProgramActiveSession | undefined> {
    if (this.activeSessionRegistry === undefined) return undefined
    const existing = this.activeOwners.get(owner)
    if (existing !== undefined) {
      if (existing.cleanup !== undefined) throw new Error('native-headless: active Session owner is releasing')
      if (existing.owner.rootOrigin !== rootOrigin) {
        throw new Error('native-headless: root origin differs from its attached owner')
      }
      return existing.owner
    }
    const rootExecution = invocation === 'root' ? this.executions.get(owner.session.id) : undefined
    if (invocation === 'root' && (rootExecution?.execution.agent !== agent
      || this.agents.get(agent.id) !== agent)) {
      throw new Error('native-headless: root owner provenance requires the exact registered Agent')
    }
    const active = new NativeProgramActiveSession(agent, owner, invocation, rootOrigin, {
      signal: AbortSignal.any([this.agents.execution(agent).signal, this.context.signal, this.operationCancellation.signal]),
      retain: () => {
        const childRetention = this.continuationRuntime.retainChild(agent)
        if (childRetention !== undefined) return childRetention
        if (invocation !== 'root') throw new Error('native-headless: one-shot delegation cannot retain residency')
        return this.retainRoot(owner, agent, config)
      },
      retainBackground: () => {
        if (invocation !== 'root') throw new Error('native-headless: background retention requires a root owner')
        return this.retainRootBackground(owner, agent, config)
      },
      wake: () => {
        const id = owner.session.id
        const epoch = this.rootEpochs.get(id)
        if (epoch !== undefined) {
          if (epoch.owner !== owner) throw new Error('native-headless: pending-input wake lost its resident owner')
          epoch.activation.wakePending()
          return
        }
        const execution = this.executions.get(id)?.execution
        if (execution?.agent !== agent) throw new Error('native-headless: pending-input wake lost its exact Agent execution')
        if (!owner.hasPending) return
        // This turn will re-admit changed candidates after its asynchronous step preparation.
        if (this.currentTurns.get(owner)?.preparingStep === true) return
        this.queueRootWake(id, execution)
      },
      ...invocation === 'root' ? { rootOperations: this.rootSessionOperations(agent, owner.session.id) } : {},
      enqueue: (message, target, wake, signal) =>
        this.continuationRuntime.forParent(agent, owner.session).deliver(owner.session.id, message, target, wake, signal),
    })
    try {
      const release = await this.activeSessionRegistry.register(active)
      this.activeOwners.set(owner, { owner: active, release })
      if (invocation === 'root') {
        const route = rootExecution?.route
        if (route === undefined) throw new Error('native-headless: root owner route was not admitted')
        this.rootOwnerBindings.set(active, { agent, sessionId: owner.session.id, route })
      }
      return active
    } catch (error: unknown) {
      await active.dispose()
      throw error
    }
  }

  private releaseActiveOwner(owner: NativeContinuationSession): Promise<void> {
    const entry = this.activeOwners.get(owner)
    if (entry === undefined) return Promise.resolve()
    if (entry.cleanup !== undefined) return entry.cleanup
    const completed = Promise.withResolvers<void>()
    entry.cleanup = completed.promise
    void (async () => {
      const failures: unknown[] = []
      try { await entry.release() } catch (error: unknown) { failures.push(error) }
      try { await entry.owner.dispose() } catch (error: unknown) { failures.push(error) }
      if (this.activeOwners.get(owner) === entry) this.activeOwners.delete(owner)
      if (failures.length !== 0) throw new AggregateError(failures, 'native-headless: active owner cleanup failed')
    })().then(completed.resolve, completed.reject)
    return completed.promise
  }

  /**
   * Cancel and drain all owned Agent operations before releasing their identities.
   * A root-notice rejection identical to that execution's abort reason is expected cancellation.
   * Every other rejection fails disposal with `native-headless: Agent cleanup failed`.
   * @returns the same complete application disposal promise on repeated calls.
   */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    const completion = Promise.withResolvers<void>()
    this.disposal = completion.promise
    this.stagedFileSessions.clear()
    void this.disposeInternal().then(completion.resolve, completion.reject)
    return completion.promise
  }

  /**
   * Execute one preidentified user turn without writing process output.
   * @param request - Session identity, creation or resume choice, and optional identified user message.
   * @param signal - cancellation for storage, model, and tool work.
   * @returns a settled result after the turn is durable; an explicitly retained root keeps its writer for later turns.
   */
  async executeTurn(request: NativeTurnRequest, signal: AbortSignal): Promise<NativeTurnResult> {
    return this.executeTurnAdmitted(request, signal)
  }

  /**
   * Resolve the exact live recipient without granting execution or Session write access.
   * @param agent - exact registered Agent requesting a Program interaction.
   * @returns owned recipient and its live display root, or undefined after release or for another Program.
   */
  interactionOwner(agent: NativeAgent): NativeProgramInteractionOwner | undefined {
    if (this.disposal !== undefined || this.context.signal.aborted || this.agents.get(agent.id) !== agent) return undefined
    const owned = this.executions.get(SessionId(agent.id))
    if (owned?.execution.agent !== agent || owned.execution.status === 'closing' || owned.execution.status === 'disposed') return undefined
    const root = owned.interactionRoot
    const rootExecution = this.executions.get(SessionId(root.id))
    if (rootExecution?.execution.agent !== root || this.agents.get(root.id) !== root
      || rootExecution.execution.status === 'closing' || rootExecution.execution.status === 'disposed') return undefined
    const continuation = this.continuationOwners.get(SessionId(agent.id))
    if (continuation === undefined || continuation.isClosing) return undefined
    return { agent, session: continuation.session, displayRootAgent: root, displayRootSessionId: SessionId(root.id) }
  }

  private retainRoot(owner: NativeContinuationSession, agent: NativeAgent, config: Config): () => void {
    return this.ensureRootEpoch(owner, agent, config).activation.retainChild()
  }

  private retainRootBackground(owner: NativeContinuationSession, agent: NativeAgent, config: Config): () => void {
    return this.ensureRootEpoch(owner, agent, config).activation.retainBackground()
  }

  private ensureRootEpoch(owner: NativeContinuationSession, agent: NativeAgent, config: Config): {
    owner: NativeContinuationSession
    activation: NativeContinuationActivation
  } {
    const id = owner.session.id
    let epoch = this.rootEpochs.get(id)
    if (epoch === undefined) {
      const execution = this.agents.execution(agent)
      const activation = new NativeContinuationActivation(owner, execution, {
        run: (owned, _initial, signal) => this.runTurn({ id, resume: true }, id, agent, signal, config,
          undefined, owned, 'root', true),
        closing: () => this.releaseActiveOwner(owner),
        release: () => {
          if (activation.lastResult !== undefined) this.settledRoots.set(execution, activation.lastResult)
          releaseAgent()
          this.rootEpochs.delete(id)
          if (this.continuationOwners.get(id) === owner) this.continuationOwners.delete(id)
          return Promise.resolve()
        },
        settled: () => Promise.resolve(),
      }, false)
      const releaseAgent = this.agents.onDispose(agent, async () => {
        await Promise.allSettled([...this.rootOperations].filter(([, owner]) => owner === agent).map(([operation]) => operation))
        await activation.close()
      })
      epoch = { owner, activation }
      this.rootEpochs.set(id, epoch)
      const turn = this.currentTurns.get(owner)
      if (turn !== undefined) turn.release = activation.retainChild()
    }
    if (epoch.owner !== owner) throw new Error('native-headless: root retention requires the exact resident writer')
    return epoch
  }

  private async resolveTurnPolicy(
    session: Session,
    policyEvents: readonly SessionEvent[],
    cwd: string,
    invocation: 'root' | 'delegated',
    resume: boolean,
    forkSeed: NativeRootForkSeed | undefined,
    isMaintenanceOperation: boolean,
  ): Promise<ResolvedSessionPolicy | undefined> {
    const hasPinnedApplied = policyEvents.some(
      event => event.type === 'policy/applied' && (event.data.status === 'applied' || event.data.status === 'inherited'),
    )
    if (this.rsiPolicy === undefined) {
      if (hasPinnedApplied) {
        throw new Error('native-headless: cannot resume or fork a policy-pinned Session without the rsiPolicy provider')
      }
      return undefined
    }
    if (invocation === 'delegated' && session.header.parentSession !== undefined) {
      if (isMaintenanceOperation) return undefined
      const parentId = session.header.parentSession
      const parentSession = this.activeSessions.get(parentId)
      const parentSnapshot = parentSession === undefined ? undefined : this.sessionPolicies.get(parentSession)
      if (parentSnapshot !== undefined) {
        return this.rsiPolicy.resolveInherited(parentSnapshot, parentId, cwd)
      }
      if (parentSession !== undefined && this.sessionBaselinePolicies.has(parentSession)) {
        return { kind: 'baseline', workspaceId: null, reason: 'inherited-baseline' }
      }
      if (resume || forkSeed !== undefined || policyEvents.some(event => event.type === 'policy/applied')) {
        const existing = await this.rsiPolicy.resolveExisting(policyEvents, cwd)
        if (existing.kind === 'applied') {
          return { kind: 'applied', snapshot: existing.snapshot, inheritedFrom: parentId }
        }
        return existing
      }
      return { kind: 'disabled' }
    }
    if (forkSeed !== undefined || resume || policyEvents.some(event => event.type === 'policy/applied')) {
      if (isMaintenanceOperation && forkSeed === undefined) return undefined
      const existing = await this.rsiPolicy.resolveExisting(policyEvents, cwd)
      if (forkSeed !== undefined && existing.kind === 'applied') {
        return { kind: 'applied', snapshot: existing.snapshot, inheritedFrom: forkSeed.source }
      }
      return existing
    }
    if (isMaintenanceOperation) return undefined
    return this.rsiPolicy.resolveNewRoot(cwd)
  }

  private beginTaskEvidenceExecutionSafely(): {
    readonly service: NativeTaskEvidence
    readonly binding: TurnEvidenceBinding
  } | undefined {
    const service = this.taskEvidence
    if (service === undefined || !service.enabled) return undefined
    try {
      const binding = service.beginTurnExecution(this.config.cwd)
      return binding === undefined ? undefined : { service, binding }
    } catch {
      /* Pre-turn evidence binding is best-effort so boundary or I/O failures never alter user task execution. */
      return undefined
    }
  }

  private async exportTaskEvidenceSafely(
    bound: { readonly service: NativeTaskEvidence; readonly binding: TurnEvidenceBinding } | undefined,
    turnEndKind: TaskEvidenceTurnEndKind,
    exitCode: number,
    hadExecutionFailure: boolean,
  ): Promise<void> {
    if (bound === undefined) return
    try {
      await bound.service.exportAfterTask({
        binding: bound.binding,
        workspaceRoot: this.config.cwd,
        turnEndKind,
        exitCode,
        hadExecutionFailure,
      })
    } catch {
      /* Post-task evidence export is best-effort so boundary or I/O failures never alter the user task exit code. */
    }
  }

  private async disposeInternal(): Promise<void> {
    this.operationCancellation.abort({ kind: 'disposed' })
    await this.workspaceRoutes.close()
    await Promise.allSettled([...this.rootOperations.keys(), ...this.rootForks, ...this.rootAdmissions.values(), ...this.storageRequests,
      ...[...this.storageMutations.values()].map(mutation => mutation.done)])
    const continuationResults = await Promise.allSettled([this.continuationRuntime.dispose()])
    const owned = [...this.executions.values()]
    const executionResults = await Promise.allSettled([...owned.map(({ execution }) => execution.dispose()),
      ...[...this.rootEpochs.values()].map(epoch => epoch.activation.close())])
    const results = await Promise.allSettled(owned.map(({ unregister }) => unregister()))
    this.executions.clear()
    await Promise.allSettled([...this.noticeWakes, ...this.presetCleanups])
    const errors = [...continuationResults, ...executionResults, ...results].flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
    errors.push(...this.noticeFailures, ...this.presetCleanupFailures, ...this.storageCleanupFailures)
    if (errors.length > 0) throw new AggregateError(errors, 'native-headless: Agent cleanup failed')
  }
}

/**
 * Port the task scheduler binds before the first admission.
 * Headless publishes this service. The scheduler binds the installer; headless does not depend on that package.
 * @returns a preparation service with no installer until `bind`.
 */
function createPromptToolPreparation(): NativePromptToolPreparation {
  let current: NativePromptToolPreparation['prepare'] | undefined
  return {
    bind(prepare) {
      if (current !== undefined) throw new Error('native-headless: prompt tool preparation is already bound')
      current = prepare
      return () => { if (current === prepare) current = undefined }
    },
    prepare(agent, admission) {
      return current?.(agent, admission)
    },
  }
}

function readOptionalStageService<Key extends 'rsiPolicy' | 'taskEvidence'>(
  context: NativeContext,
  key: Key,
): (Key extends 'rsiPolicy' ? NativeRsiPolicy : NativeTaskEvidence) | undefined {
  try {
    return context.optional(key) as (Key extends 'rsiPolicy' ? NativeRsiPolicy : NativeTaskEvidence) | undefined
  } catch (error: unknown) {
    // Callers outside Stage-1/2 Headless/SDK profiles omit optional Stage services from optional[]; keep wiring/availability errors fatal.
    if (error instanceof Error && error.message.endsWith(` did not declare optional ${key}`)) {
      return undefined
    }
    throw error
  }
}

/**
 * Assemble the Session executor from the installation's declared services.
 * @param context - Host installation that owns these capabilities.
 * @param config - validated Program configuration.
 * @param executionScope - selected descendant scope for Agent contributions.
 * @param authority - explicit service selection. When supplied, its active and execution values are used as-is;
 * an omitted execution value does not fall back to context. Its optional default-model callback supplies a live
 * root fallback before Session selection capture. Without this object, optional services are read from context.
 * A supplied Workspace registry or attachment service takes precedence; when omitted, each is read from the
 * context's optional services.
 * @param promptToolPreparation - admission installer port. Omitted creates one.
 * The same object is on `rootExecution` so a host that already provides that service can bind it.
 * @returns the executor registered for disposal with the installation.
 * @throws if `executionScope` does not belong to the installation tree.
 */
export function createNativeHeadlessApplication(context: NativeContext, config: Config,
  executionScope: NativeScope = context.scope,
  authority?: NativeHeadlessAuthority,
  promptToolPreparation: NativePromptToolPreparation = createPromptToolPreparation(),
): NativeHeadlessApplication {
  if (!context.scope.contains(executionScope)) throw new Error('native-headless: execution scope belongs to another installation tree')
  const application = new NativeHeadlessApplication(
    context, context.require('fs'), context.require('sessionPersistence'), context.require('modelExecution'), resolveNativeHeadlessConfig(config), context.require('agents'),
    context.optional('tools'), context.optional('promptSections'), context.optional('sandboxPolicy'), context.optional('approval'),
    context.optional('codeRuntime'), context.optional('timeContext'), context.optional('tmuxContext'),
    authority === undefined ? context.optional('sessionExecution') : authority.execution,
    authority === undefined ? context.optional('activeSessions') : authority.active, context.optional('modelSelection'),
    authority?.defaultModelSelection,
    context.optional('agentPresets'), authority?.workspaceRegistry ?? context.optional('workspaceRegistry'), executionScope,
    context.optional('agentInstructions'), authority?.attachments ?? context.optional('attachments'),
    context.optional('requestContexts'), context.optional('sessionReference'),
    promptToolPreparation,
    readOptionalStageService(context, 'rsiPolicy'),
    readOptionalStageService(context, 'taskEvidence'),
  )
  context.own(() => application.dispose())
  return application
}

/** Native application entry loaded only after profile manifests are checked. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-native-headless', targets: ['host'],
  requires: ['fs', 'sessionPersistence', 'modelExecution', 'agents'],
  optional: ['tools', 'promptSections', 'sandboxPolicy', 'sandbox', 'approval', 'codeRuntime', 'timeContext', 'tmuxContext', 'sessionExecution', 'activeSessions', 'modelSelection', 'agentPresets', 'workspaceRegistry', 'agentInstructions', 'rsiPolicy', 'taskEvidence', 'attachments', 'requestContexts', 'sessionReference', 'shell'],
  provides: ['application', 'rootExecution', 'promptToolPreparation'],
  resolve(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('native-headless: configuration must be an object')
    const {
      additionalWritableRoots, requiredOutputPaths, allowWorkspaceFileMutations, intermediateReview, reportRunResult,
      deliveryChecks, ...turn
    } = input as Record<string, unknown>
    const config = resolveNativeHeadlessConfig(turn)
    const delivery = resolveHeadlessDelivery({
      additionalWritableRoots, requiredOutputPaths, allowWorkspaceFileMutations, intermediateReview, reportRunResult, deliveryChecks,
    }, config.cwd)
    return (context) => {
      const promptToolPreparation = createPromptToolPreparation()
      const application = createNativeHeadlessApplication(context, config, context.scope, undefined, promptToolPreparation)
      context.provide('application', delivery === undefined ? application : {
        run: (args, signal) => application.run(args, signal, delivery),
        ...!delivery.reportRunResult ? {} : { createCliRun() {
          const report = new HeadlessRunReport(delivery)
          return {
            async run(args, signal) {
              const start = performance.now()
              try { return await application.run(args, signal, delivery, report) }
              finally { report.runMs = Math.round(performance.now() - start) }
            },
            reportExit: exit => report.serialize(exit),
          }
        } },
        ...delivery.additionalWritableRoots.length > 0 || delivery.intermediateReview !== undefined
          || delivery.reportRunResult || delivery.deliveryChecks.length > 0
          ? { requiresQuiescentShutdown: true } : {},
      })
      context.provide('rootExecution', application.rootExecution)
      context.provide('promptToolPreparation', promptToolPreparation)
    }
  },
}
