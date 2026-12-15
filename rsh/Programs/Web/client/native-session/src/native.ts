/** Browser Session Consumer over the selected native Connection transport. */
import { nativeWebHumanSchema, type NativeWebHumanAnswer, type NativeWebHumanId, type NativeWebHumanPrompt } from './human.ts'
export type { NativeWebHumanAnswer, NativeWebHumanId, NativeWebHumanPrompt } from './human.ts'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { z } from 'zod'
import { brandString, type Branded } from '@redspark/rsh-brand'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-client-connection/native'
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import type { SessionId, SessionHeader, SessionEvent, SessionEventMap } from '@redspark/rsh-session/types'
import type {
  WorkspaceDirectoryListing,
  WorkspaceFileBytes,
  WorkspaceFileRange,
  WorkspaceFileStat,
  WorkspaceFileText,
  WorkspaceFileWatchFrame,
} from '@redspark/rsh-api-workspace-files/native-types'
import { SESSION_FORMAT_VERSION } from '@redspark/rsh-session/types'
import { SessionSeq } from '@redspark/rsh-session/types'
import { parseSessionEvent } from '@redspark/rsh-session/event-validation'
import { nativeModelControlsSchema, type NativeModelControls } from './model-controls.ts'
import { nativeModeControlsSchema, nativePermissionControlsSchema, nativePlanModeSelectionSchema,
  type NativeModeControls, type NativePermissionControls, type NativePlanModeSelection } from './composer-controls.ts'
export type { NativeModeControls, NativePermissionControls, NativePlanModeSelection } from './composer-controls.ts'
import type { NativeModelSelectionRequest } from '@redspark/rsh-native-model-selection/types'
import type { NativeAgentPresetSelectionRequest } from '@redspark/rsh-agent-presets/selection'
import { FEEDBACK_CATEGORIES, type SessionFeedbackRecordRequest, type SessionFeedbackRecordResult } from '@redspark/rsh-command-feedback/types'
import type {
  MessageFeedbackDeleteRequest, MessageFeedbackDeleteResult, MessageFeedbackListRequest,
  MessageFeedbackItem, MessageFeedbackListResult, MessageFeedbackPutRequest, MessageFeedbackPutResult,
} from '@redspark/rsh-message-feedback/types'
import type { CommandDescriptor, CommandExecution } from '@redspark/rsh-commands/facts'
import type { AuthorizationFrame, AuthorizationMethod } from '@redspark/rsh-authorization/types'
import { createNativeWorkspaceClients } from './workspaces.ts'
import { NativeSessionRpcError } from './rpc-error.ts'
export { NativeSessionRpcError } from './rpc-error.ts'
import { createNativeSourceControlClient, type NativeSourceControlClient } from './source-control.ts'
export type {
  NativeSourceControlChange, NativeSourceControlDiff, NativeSourceControlStatus,
} from '@redspark/rsh-api-workspace-files/native-types'
export type { NativeSourceControlClient } from './source-control.ts'
import { nativeSubmissionRequestId as brandSubmissionRequestId } from './follow-types.ts'
import type { NativePendingSubmission, NativeSubmissionAcknowledgement, NativeSubmissionEditResult,
  NativeSubmissionPromotionResult, NativeSubmissionsSnapshot,
  NativeSubmissionRequestId as NativeSubmissionRequestIdType, NativeSessionFileReceipt, NativeSessionFileReceiptId,
  NativeSessionInputPart,
  NativeSessionSubmissionPart } from './follow-types.ts'
export { nativeSubmissionRequestId } from './follow-types.ts'
export type { NativePendingSubmission, NativeSubmissionAcknowledgement, NativeSubmissionEditResult,
  NativeSubmissionPromotionResult, NativeSubmissionsSnapshot, NativeSubmissionRequestId, NativeSubmissionUpdate,
  NativeSessionFileReceipt, NativeSessionFileReceiptId, NativeSessionInputPart, NativeSessionSubmissionPart } from './follow-types.ts'
export type {
  NativeDirectoryEntry, NativeDirectoryListing, NativeDirectoryPickerClient,
  NativeWorkspace, NativeWorkspaceBaseline, NativeWorkspaceClient, NativeWorkspaceFrame,
} from './workspaces.ts'
export type { NativeModelControls } from './model-controls.ts'

import { nativeContextSchema, nativeContextDetailSchema, nativeContextSummarySchema, NATIVE_CONTEXT_OVERVIEW_PAGE,
  type NativeContextSnapshot, type NativeContextDetail, type NativeContextDetailRequest, type NativeContextPage, type NativeContextSummary } from './context-types.ts'

export { NATIVE_CONTEXT_OVERVIEW_PAGE } from './context-types.ts'

/** One overview summary, with an absent summary if its durable history is unavailable. */
export interface NativeContextOverviewItem {
  readonly sessionId: SessionId
  readonly summary?: NativeContextSummary
}

type NativeSessionAdmissionId = Branded<'native-web-admission'>

/** Raster upload bytes encoded by the browser; the Host admits their durable references. */
export interface NativeImageUpload {
  readonly mediaType: NativeSessionImage['mediaType']
  readonly data: string
  readonly name?: string
}

/** Raw browser body streamed to the selected Native Program. */
export interface NativeFileUpload {
  readonly data: Blob | ReadableStream<Uint8Array>
  readonly name?: string
}

/** Message id minted by Native subagent admission. */
export type NativeSubagentMessageId = Branded<'MessageId'>

/** Direct child selected by its parent Session. */
export interface NativeSubagentAddress {
  readonly parentSessionId: SessionId
  readonly childSessionId: SessionId
  readonly mode: 'one-shot' | 'continuable'
}

/** Read-only child address. The Host can validate the recorded mode directly. */
export type NativeSubagentContextAddress = Omit<NativeSubagentAddress, 'mode'> & { mode?: NativeSubagentAddress['mode'] }

/** One direct-child catalog row or a contained descriptor failure. */
export type NativeSubagentCatalogEntry =
  | {
    readonly kind: 'child'
    readonly id: SessionId
    readonly activity: 'running' | 'inactive'
    readonly hasChildren: boolean
    readonly mode: 'one-shot'
    readonly label?: string
  }
  | {
    readonly kind: 'child'
    readonly id: SessionId
    readonly activity: 'running' | 'inactive'
    readonly hasChildren: boolean
    readonly mode: 'continuable'
    readonly label: string
  }
  | {
    readonly kind: 'diagnostic'
    readonly id: SessionId
    readonly reason: 'corrupt' | 'unsupported' | 'unavailable'
  }

/** Direct-child catalog and whether that parent already had a live owner. */
export interface NativeSubagentCatalog {
  readonly entries: readonly NativeSubagentCatalogEntry[]
  readonly parentAvailable: boolean
}

/** Continuable prompt. Queue and steer both ask the Host for next-step admission. */
export interface NativeSubagentPromptRequest {
  readonly requestId: string
  readonly parentSessionId: SessionId
  readonly childSessionId: SessionId
  readonly mode: 'continuable'
  readonly delivery: 'queue' | 'steer'
  readonly content: readonly (
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'image'; readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; readonly data: string; readonly name?: string }
  )[]
  readonly clientTimeZone?: string
}

interface NativeFileUploadGlobal {
  __RSH_FILE_UPLOAD__?: { readonly fetch: (input: URL, init: RequestInit) => Promise<Response> }
}

/** Original durable image identity from the Session message protocol. */
export type NativeSessionImage = Extract<SessionEventMap['user/message']['content'][number], { type: 'image' }>['attachment']

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    /** Native Session RPC Consumer selected by the browser composition. */
    clientNativeSession: NativeSessionClient
    /** Read-only Native schedule catalog selected by the browser composition. */
    clientNativeSchedule: NativeScheduleClient
    /** Read-only Native background-job catalog selected by the browser composition. */
    clientNativeSessionJobs: NativeSessionJobsClient
    /** Native Workspace RPC Consumer selected by the browser composition. */
    clientNativeWorkspace: import('./workspaces.ts').NativeWorkspaceClient
    /** Native directory chooser and browser selected by the browser composition. */
    clientNativeDirectoryPicker: import('./workspaces.ts').NativeDirectoryPickerClient
    /** Session-root-scoped Native file listing, preview and observation client. */
    clientNativeWorkspaceFiles: NativeWorkspaceFilesClient
    /** Read-only source control for the selected Session's workspace. */
    clientNativeSourceControl: NativeSourceControlClient
    /** Session-root-scoped `@`-mention search client. */
    clientNativeFileReferences: NativeFileReferencesClient
  }
}

import type { NativeSessionFollowFrame } from './follow-types.ts'
export type { NativeSessionFollowFrame } from './follow-types.ts'
import type { NativeSessionListFrame, NativeSessionListItem, NativeSessionSearchPage, NativeSessionTitleProjection } from './list-types.ts'
export type { NativeSessionListFrame, NativeSessionListItem, NativeSessionSearchItem, NativeSessionSearchPage, NativeSessionTitleProjection } from './list-types.ts'
import type { NativeScheduleDetail, NativeScheduleDraft, NativeScheduleFrame, NativeScheduleOptions, NativeScheduledJob } from './schedule-types.ts'
export type { NativeScheduleFrame, NativeScheduledJob } from './schedule-types.ts'
import type { NativeSessionJob, NativeSessionJobsFrame } from './jobs-types.ts'
export type { NativeSessionJob, NativeSessionJobsFrame } from './jobs-types.ts'

/** Browser parser capacity and authorization stream liveness, resolved by the native Client profile. */
export interface NativeSessionClientConfig {
  readonly maxFollowBufferChars: number
  /** Maximum silence on a heartbeat-declaring authorization stream before the read fails; defaults to 60000 ms. */
  readonly authorizationIdleTimeoutMs?: number
}

/** Deployment or Session Fleet limits. `maxLayers` counts the root. `maxAgents` excludes it. */
export interface NativeFleetSettings {
  readonly maxLayers: number
  readonly maxAgents: number
  readonly allowManagement: boolean
}

/** Fleet limits read from `fleet/settings` or `fleet/settings-update`. */
export interface NativeFleetSettingsState {
  readonly defaults: NativeFleetSettings
  readonly override?: NativeFleetSettings
  readonly active: number
  readonly archived?: readonly SessionId[]
}

/** Browser access to persisted scheduled work. */
export interface NativeScheduleClient {
  /** Detailed management supplied by the Native transport. */
  readonly manage?: {
    /** @param signal - caller cancellation. @returns eligible owners and capabilities. */
    options(signal?: AbortSignal): Promise<NativeScheduleOptions>
    /** @param id - saved plan identity. @param signal - cancellation. @returns settings and retained runs. */
    detail(id: string, signal?: AbortSignal): Promise<NativeScheduleDetail>
    /** @param owner - live owning Session. @param draft - authored settings. @param signal - cancellation. @returns created id. */
    create(owner: SessionId, draft: NativeScheduleDraft, signal?: AbortSignal): Promise<string>
    /**
     * Edit the plan at the observed revision.
     * @param id - saved plan.
     * @param revision - observed revision.
     * @param draft - replacement settings.
     * @param signal - cancellation.
     * @returns saved id.
     */
    edit(id: string, revision: number, draft: NativeScheduleDraft, signal?: AbortSignal): Promise<string>
    /**
     * Resolve a finished receipt's conversation through its workspace.
     * @param id - saved plan.
     * @param runId - retained receipt id.
     * @param signal - cancellation.
     * @returns the Session to open.
     */
    openRun(id: string, runId: string, signal?: AbortSignal): Promise<SessionId>
  }
  /**
   * List retained scheduled plans and their states.
   * @param signal - caller cancellation.
   * @returns safe plan metadata without prompts or captured execution configuration.
   */
  list(signal?: AbortSignal): Promise<readonly NativeScheduledJob[]>
  /**
   * Pause one plan's future admission, freezing its remaining delay.
   * @param id - plan identity from {@link list}.
   * @param signal - caller cancellation.
   * @returns the whole projected list after the change.
   */
  pause(id: string, signal?: AbortSignal): Promise<readonly NativeScheduledJob[]>
  /**
   * Resume one plan's future admission from its frozen remaining delay.
   *
   * The Host refuses this when resuming would reach or pass the plan's end
   * time, and refuses a Goal plan outside an explicit human turn. Both arrive
   * as a rejection, not a silent no-op.
   * @param id - plan identity from {@link list}.
   * @param signal - caller cancellation.
   * @returns the whole projected list after the change.
   */
  resume(id: string, signal?: AbortSignal): Promise<readonly NativeScheduledJob[]>
  /**
   * Delete one plan. Deleting an already-absent plan resolves successfully.
   * @param id - plan identity from {@link list}.
   * @param signal - caller cancellation.
   * @returns the whole projected list after the change.
   */
  delete(id: string, signal?: AbortSignal): Promise<readonly NativeScheduledJob[]>
  /**
   * Follow one complete baseline and subsequent schedule changes.
   * @param signal - caller cancellation; abort closes the stream cleanly.
   * @returns baseline, upsert, and remove frames from the Host.
   */
  follow(signal: AbortSignal): AsyncIterable<NativeScheduleFrame>
}

/** Read-only browser access to Agent-owned background jobs. */
export interface NativeSessionJobsClient {
  /**
   * List every background job the Host currently holds.
   * @param signal - caller cancellation.
   * @returns browser-safe rows without captured arguments or retained output.
   */
  list(signal?: AbortSignal): Promise<readonly NativeSessionJob[]>
  /**
   * Follow one complete baseline and every subsequent job change.
   * @param signal - caller cancellation; abort closes the stream cleanly.
   * @returns baseline, upsert, remove, and session-gone frames from the Host.
   */
  follow(signal: AbortSignal): AsyncIterable<NativeSessionJobsFrame>
}

/** One ranked `@`-mention candidate: a workspace-relative path and what it names. */
export interface NativeFileReferenceCandidate {
  /** User-facing path accepted by normal prompts and filesystem tools. */
  readonly path: string
  /** Directories keep completion open; files finish the mention. */
  readonly kind: 'file' | 'directory'
}

/** Read-only `@`-mention search scoped to one Session workspace. */
export interface NativeFileReferencesClient {
  /**
   * Rank path candidates for the text typed after `@` or `@"`.
   * @param sessionId - Session whose workspace bounds discovery.
   * @param query - path text after `@`; empty lists the workspace root.
   * @param signal - caller cancellation; abort stops the Host's index traversal.
   * @returns best matches first; empty when the Host installs no file-reference Provider.
   */
  search(sessionId: SessionId, query: string, signal?: AbortSignal): Promise<readonly NativeFileReferenceCandidate[]>
}

/** Read-only file tree and preview operations scoped to one Session workspace. */
export interface NativeWorkspaceFilesClient {
  /** @param sessionId - Session whose workspace root owns the path.
   * @param path - workspace-relative directory path; `.` names the root.
   * @param signal - caller cancellation.
   * @returns bounded direct children and whether the Host cut the listing.
   */
  list(sessionId: SessionId, path: string, signal?: AbortSignal): Promise<WorkspaceDirectoryListing>
  /** @param sessionId - Session whose workspace root owns the path.
   * @param path - workspace-relative file path.
   * @param signal - caller cancellation.
   * @returns file identity, version and byte size when known.
   */
  stat(sessionId: SessionId, path: string, signal?: AbortSignal): Promise<WorkspaceFileStat>
  /** @param sessionId - Session whose workspace root is observed.
   * @param signal - required follow cancellation.
   * @returns readiness and instrumented filesystem observations within that root.
   */
  follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame>
  /** @param sessionId - Session whose workspace root owns the path.
   * @param path - workspace-relative UTF-8 text file path.
   * @param range - 1-based line offset and page limit.
   * @param signal - caller cancellation.
   * @returns one line page with freshness and end-of-file metadata.
   */
  read(sessionId: SessionId, path: string, range: WorkspaceFileRange, signal?: AbortSignal): Promise<WorkspaceFileText>
  /** @param sessionId - Session whose workspace root owns the path.
   * @param path - workspace-relative regular file path.
   * @param signal - caller cancellation.
   * @returns complete base64 bytes under the Host file-size cap.
   */
  readAll(sessionId: SessionId, path: string, signal?: AbortSignal): Promise<WorkspaceFileBytes>
  /** @param sessionId - Session whose workspace root owns both paths.
   * @param path - workspace-relative base file path.
   * @param relativePath - related file path from the base file's directory.
   * @param signal - caller cancellation.
   * @returns complete base64 bytes under the Host file-size cap.
   */
  readRelated(sessionId: SessionId, path: string, relativePath: string, signal?: AbortSignal): Promise<WorkspaceFileBytes>
}

/** Redacted Settings registration returned by the native Host configuration RPC. */
export interface NativeSettingsDescriptor {
  /** Owning Settings namespace. */
  readonly namespace: string
  /** Serialized owner schema. */
  readonly schema: unknown
  /** Resolved values with schema-declared secret paths omitted. */
  readonly value: Readonly<Record<string, unknown>>
  /** Redacted composition base. */
  readonly base: Readonly<Record<string, unknown>>
  /** Redacted stored user overrides. */
  readonly user: Readonly<Record<string, unknown>>
  /** Owner-declared effect timing. */
  readonly applies: 'live' | 'restart'
  /** Hidden secret locations and their current presence. */
  readonly secrets: readonly { readonly path: readonly string[]; readonly set: boolean }[]
  /** Current values carrying the `credential-ref` schema role. */
  readonly credentialRefs: readonly string[]
  /** Revision expected by the next write. */
  readonly revision: number
}

/** One Host installation and its lifecycle state; configuration and failure messages stay on the Host. */
export interface NativePluginInventoryEntry {
  readonly id: string
  readonly name: string
  readonly scope: string
  readonly state: 'planned' | 'activating' | 'ready' | 'draining' | 'failed' | 'disposed'
  /** Which lifecycle step failed, when the installation failed. */
  readonly failure?: 'activation' | 'cleanup'
}

/** Installations of the running Host in dependency order. */
export interface NativePluginInventory {
  readonly entries: readonly NativePluginInventoryEntry[]
}

/** Settings views and the Host-validated request budgets used by the Client. */
export interface NativeSettingsDescription {
  /** Whether the Host has a local settings document `settingsOpenDocument` can open. */
  readonly hasDocument: boolean
  /** Registered, redacted Settings namespaces. */
  readonly namespaces: readonly NativeSettingsDescriptor[]
  /** Per-request limits enforced by the selected Host. */
  readonly limits: {
    /** Maximum credential refs accepted by one read request. */
    readonly maxCredentialRefsPerRead: number
    /** Maximum operations accepted by one atomic Settings mutation. */
    readonly maxSettingsOperations: number
  }
}

/** File-backed and profile-installed preset choices advertised by the Host. */
export interface NativeAgentPresetList {
  /** Fresh-session default, or null when no preset Registry is installed. */
  readonly default: string | null
  /** Ready standing choices and file folders that need attention or installation. */
  readonly presets: readonly {
    /** Preset id. */
    readonly id: string
    /** Display name. */
    readonly name: string
    /** Optional display description. */
    readonly description?: string
    /** Folder trust, or `profile` for a profile-only composition. */
    readonly source: 'profile' | 'system' | 'user'
    /** Native folder or standing composition status. */
    readonly status: 'ready' | 'needs-migration' | 'invalid'
    /** Short reason when a folder cannot be installed. */
    readonly problem?: string
  }[]
}

/** Native preset metadata and optional raw composition file returned by the Host. */
export interface NativeAgentPresetDocument {
  /** Preset id. */
  readonly id: string
  /** Profile-only, shipped or user-authored source. */
  readonly source: 'profile' | 'system' | 'user'
  /** Composition file status. */
  readonly status: 'ready' | 'needs-migration' | 'invalid'
  /** Display name. */
  readonly name: string
  /** Optional display description. */
  readonly description?: string
  /** Raw `agent.native.json` text when the folder has a composition file. */
  readonly content?: string
  /** Short reason when the folder cannot be installed. */
  readonly problem?: string
}

/** One path-addressed Settings edit. */
export type NativeSettingsPathOp =
  /** Set one JSON value at the path. */
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  /** Remove the path from the user layer. */
  | { readonly op: 'unset'; readonly path: readonly string[] }

/** Safe credential presence facts; the credential value is never returned. */
export interface NativeCredentialInfo {
  /** Whether a credential provider resolves a value for this ref. */
  readonly configured: boolean
  /** Provider source label, when configured. */
  readonly source?: string
  /** Whether the current provider accepts writes. */
  readonly writable: boolean
}

/** Safe metadata for one Host-registered authorization flow. */
export interface NativeAuthorizationEntry {
  /** Allowlisted credential record key. */
  readonly key: string
  /** User-facing flow name. */
  readonly label: string
  /** Flow methods in preference order. */
  readonly methods: readonly AuthorizationMethod[]
  /** Whether the credential record is configured. */
  readonly configured: boolean
  /** Whether the credential provider accepts writes. */
  readonly writable: boolean
  /** Current attempt identity, when the flow is running. */
  readonly attemptId?: string
}

/** Safe account summary returned by the selected Host. */
export interface NativeAccountSummary {
  readonly key: string
  readonly provider: 'openai-codex' | 'deepseek-account'
  readonly status: 'signed-out' | 'ready' | 'unavailable'
  readonly identity: {
    readonly email: string | null
    readonly contact: string | null
    readonly name: string | null
    readonly avatarUrl: string | null
  }
  readonly plan: string | null
}

/** Provider route advertised by the selected Native model adapter. */
export interface NativeLlmProviderInfo {
  readonly id: string
  readonly name: string
}

/** Configurable provider entry and optional diagnostic from the selected adapter. */
export interface NativeConfigurableModelProvider {
  readonly provider: string
  readonly displayName: string
  readonly settingsNs: string
  readonly settingsPath: readonly string[]
  readonly declared?: boolean
  readonly error?: string
}

/** One draft endpoint interrogation; apiKey is used only for this request. */
export interface NativeModelDiscoveryRequest {
  readonly provider?: string
  readonly baseURL?: string
  readonly api?: string
  readonly apiKey?: string
}

/** Candidate model metadata returned by endpoint discovery. */
export interface NativeDiscoveredModel {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
}

/** Notification-only event that tells Settings pages which view to reread. */
export type NativeSettingsEvent =
  | { readonly type: 'settings/document-updated'; readonly namespace: string; readonly revision: number }
  | { readonly type: 'credentials/reference-updated'; readonly ref: string }
  | { readonly type: 'llm/adapters-updated' }
  | { readonly type: 'agent-presets/updated' }
  | { readonly type: 'accounts/changed'; readonly key: string }

/** Provider-reported quota window, with reset time in Unix seconds. */
export interface NativeQuotaWindow {
  readonly usedPercent: number
  readonly windowSeconds: number | null
  readonly resetsAt: number | null
}

/** Provider-reported quota group. */
export interface NativeQuota {
  readonly name: string
  readonly primary: NativeQuotaWindow | null
  readonly secondary: NativeQuotaWindow | null
}

/** Account usage, including the absent-provider response used by this RPC. */
export type NativeAccountUsage =
  | {
    readonly status: 'ready'
    readonly email: string | null
    readonly plan: string | null
    readonly quotas: readonly NativeQuota[]
    readonly credits: { readonly unlimited: boolean; readonly balance: string | null } | null
  }
  | { readonly status: 'signed-out' }
  | { readonly status: 'failed'; readonly reason: string }
  | { readonly status: 'unsupported' }

/** Account wallet balance, retained as a decimal string. */
export interface NativeAccountWallet {
  readonly currency: 'CNY' | 'USD'
  readonly balance: string
}

/** Account balance or the account operation's status. */
export type NativeAccountBalance =
  | { readonly status: 'ready'; readonly wallets: readonly NativeAccountWallet[]; readonly bonusWallets: readonly NativeAccountWallet[] }
  | { readonly status: 'signed-out' | 'failed' | 'unsupported' }

/** Lifecycle results shared by the native browser composition. */
export interface NativeSessionClient {
  /** Record human Session feedback through the Host's durable log writer.
   * @param request - Session id, optional remark and category.
   * @param signal - caller cancellation before the append is admitted.
   * @returns durable acknowledgement or a missing-live-Session result.
   */
  sessionFeedbackRecord(request: SessionFeedbackRecordRequest, signal?: AbortSignal): Promise<SessionFeedbackRecordResult>
  /** List feedback for a persisted Session.
   * @param request - target Session.
   * @param signal - caller cancellation.
   * @returns current immutable message ratings or a missing-Session result.
   */
  messageFeedbackList(request: MessageFeedbackListRequest, signal?: AbortSignal): Promise<MessageFeedbackListResult>
  /** Create or replace feedback for one assistant message.
   * @param request - target, desired value and observed item version.
   * @param signal - caller cancellation before the mutation is admitted.
   * @returns durable item or an explicit business failure.
   */
  messageFeedbackPut(request: MessageFeedbackPutRequest, signal?: AbortSignal): Promise<MessageFeedbackPutResult>
  /** Delete message feedback after observing its current version.
   * @param request - Session, message and observed version.
   * @param signal - caller cancellation before the mutation is admitted.
   * @returns durable absence or an explicit business failure.
   */
  messageFeedbackDelete(request: MessageFeedbackDeleteRequest, signal?: AbortSignal): Promise<MessageFeedbackDeleteResult>
  /** List native preset folders and installed standing compositions.
   * @param signal - caller cancellation.
   * @returns current preset catalog; empty with a null default when no Registry is installed.
   */
  agentPresetsList(signal?: AbortSignal): Promise<NativeAgentPresetList>
  /** Read one preset's metadata and raw native composition file.
   * @param id - preset id.
   * @param signal - caller cancellation.
   * @returns Host-owned preset details; profile-only compositions have no file content.
   */
  agentPresetRead(id: string, signal?: AbortSignal): Promise<NativeAgentPresetDocument>
  /** Copy one file-backed preset into the Host's user preset directory.
   * @param from - source preset id.
   * @param id - new directory id.
   * @param name - optional display name.
   * @param signal - caller cancellation.
   * @returns completion after the Host writes the copy.
   */
  agentPresetCopy(
    from: string, id: string, name?: string, signal?: AbortSignal,
  ): Promise<void>
  /** Delete one user-authored preset.
   * @param id - preset id.
   * @param signal - caller cancellation.
   * @returns completion after the Host removes its directory.
   */
  agentPresetDelete(id: string, signal?: AbortSignal): Promise<void>
  /** Report whether the Host can open a preset folder in its file manager.
   * @param signal - caller cancellation.
   * @returns Host-local opener availability.
   */
  agentPresetsCanOpenDirectory(signal?: AbortSignal): Promise<boolean>
  /** Open one user preset folder or return its Host-local path.
   * @param id - user preset id.
   * @param signal - caller cancellation.
   * @returns whether the Host opened the folder, or its path for display.
   */
  agentPresetOpenDirectory(
    id: string, signal?: AbortSignal,
  ): Promise<{ readonly opened: true } | { readonly opened: false; readonly path: string }>
  /** Describe schema-published Settings namespaces and Host request budgets.
   * @param signal - caller cancellation.
   * @returns the registered views and validated limits for bounded reads and atomic writes.
   */
  settingsDescribe(signal?: AbortSignal): Promise<NativeSettingsDescription>
  /**
   * Read the running Host's plugin installations for the Plugins page.
   * @param signal - caller cancellation.
   * @returns installation names, scopes and lifecycle states.
   */
  pluginInventoryList(signal?: AbortSignal): Promise<NativePluginInventory>
  /**
   * Read every routable model for model pickers outside a Session.
   * @param signal - caller cancellation.
   * @returns the Host catalog, or null when no model directory is installed.
   */
  modelCatalog(signal?: AbortSignal): Promise<NativeModelControls['catalog']>
  /**
   * Open the Host's local settings document in its text editor.
   * @param signal - caller cancellation.
   * @returns confirmation once the editor command was accepted.
   */
  settingsOpenDocument(signal?: AbortSignal): Promise<{ readonly opened: true }>
  /** Apply Settings path edits against the revision the page displayed.
   * @param namespace - registered Settings namespace.
   * @param ops - path-addressed user-layer edits.
   * @param expectedRevision - observed revision; stale writes reject with `native/settings-conflict`.
   * @param signal - caller cancellation.
   * @returns the actual redacted view after the write.
   */
  settingsMutate(
    namespace: string, ops: readonly NativeSettingsPathOp[], expectedRevision: number, signal?: AbortSignal,
  ): Promise<NativeSettingsDescriptor>
  /** List live provider routes from the selected Host model directory.
   * @param signal - caller cancellation.
   * @returns provider ids and display names; empty when the Host has no model directory.
   */
  modelsListProviders(signal?: AbortSignal): Promise<readonly NativeLlmProviderInfo[]>
  /** List configurable provider routes and catalog diagnostics from the selected Host.
   * @param signal - caller cancellation.
   * @returns configurable provider entries; empty when the Host has no model settings provider.
   */
  modelsListConfigurableProviders(signal?: AbortSignal): Promise<readonly NativeConfigurableModelProvider[]>
  /** Discover candidate models from the current Settings draft.
   * @param settingsNs - Settings namespace that owns discovery.
   * @param request - endpoint and optional one-request API key.
   * @param signal - caller cancellation.
   * @returns deduplicated candidate metadata projected for the Settings page.
   */
  modelsDiscover(
    settingsNs: string, request: NativeModelDiscoveryRequest, signal?: AbortSignal,
  ): Promise<readonly NativeDiscoveredModel[]>
  /** Watch Settings, credential-reference and model-adapter invalidations.
   * Every caller on this client shares one HTTP stream. A caller that
   * subscribes later only sees frames that arrive after it subscribes.
   * Aborting one caller ends only that iteration; the stream stays open
   * until the last caller aborts.
   * @param signal - caller cancellation; abort ends this caller's iteration.
   * @returns notification frames without Settings or credential values.
   */
  settingsEvents(signal: AbortSignal): AsyncIterable<NativeSettingsEvent>
  /** Describe credential refs declared by the active Settings schemas.
   * @param refs - schema-discovered reference names.
   * @param signal - caller cancellation.
   * @returns presence and source facts without values.
   */
  credentialsDescribe(refs: readonly string[], signal?: AbortSignal): Promise<Readonly<Record<string, NativeCredentialInfo>>>
  /** Store one secret value for a schema-declared credential reference.
   * @param ref - discovered credential reference.
   * @param value - write-only credential value.
   * @param signal - caller cancellation.
   * @returns completion acknowledgement.
   */
  credentialsSet(ref: string, value: string, signal?: AbortSignal): Promise<void>
  /** Remove one schema-declared credential reference.
   * @param ref - discovered credential reference.
   * @param signal - caller cancellation.
   * @returns completion acknowledgement.
   */
  credentialsUnset(ref: string, signal?: AbortSignal): Promise<void>
  /** List allowlisted authorization flows without reading credential records.
   * @param signal - caller cancellation.
   * @returns safe flow labels, methods and credential presence facts.
   */
  authorizationList(signal?: AbortSignal): Promise<readonly NativeAuthorizationEntry[]>
  /** List supported Host accounts without returning credential values.
   * @param signal - caller cancellation.
   * @returns safe account summaries; empty when the Host has no account provider.
   */
  accountsList(signal?: AbortSignal): Promise<readonly NativeAccountSummary[]>
  /** Read provider-reported usage for one configured account key.
   * @param key - allowlisted credential record key.
   * @param signal - caller cancellation.
   * @returns usage status and quota metadata without tokens.
   */
  accountsUsage(key: string, signal?: AbortSignal): Promise<NativeAccountUsage>
  /** Read account balance for one configured account key.
   * @param key - allowlisted credential record key.
   * @param signal - caller cancellation.
   * @returns balance status; unsupported when no provider is installed.
   */
  accountsBalance(key: string, signal?: AbortSignal): Promise<NativeAccountBalance>
  /** Read balances from the configured official DeepSeek API route.
   * @param signal - caller cancellation.
   * @returns wallet data or a safe status.
   */
  deepseekApiBalance(signal?: AbortSignal): Promise<NativeAccountBalance>
  /** Sign out of one configured account key.
   * @param key - allowlisted credential record key.
   * @param signal - caller cancellation.
   * @returns completion after the Host deletes its account credential record.
   */
  accountsSignOut(key: string, signal?: AbortSignal): Promise<void>
  /** Start one allowlisted flow independently of the caller's page lifetime.
   * @param key - allowlisted credential key.
   * @param method - optional flow method id.
   * @param signal - caller cancellation while the Host admits the attempt.
   * @returns the current attempt identity.
   */
  authorizationBegin(key: string, method?: string, signal?: AbortSignal): Promise<{ readonly attemptId: string }>
  /** Watch replayable authorization frames until this iteration ends.
   * @param key - allowlisted credential key.
   * @param attemptId - current attempt identity.
   * @param signal - ends this frame iteration without cancelling the attempt.
   * @returns secret-free frames from the beginning of the attempt.
   */
  authorizationFrames(key: string, attemptId: string, signal: AbortSignal): AsyncIterable<AuthorizationFrame>
  /** Submit a value to one open authorization prompt.
   * @param key - allowlisted credential key.
   * @param attemptId - current attempt identity.
   * @param promptId - open prompt identity.
   * @param value - text or selected option id.
   * @param signal - caller cancellation.
   * @returns completion after the Host accepts the answer.
   */
  authorizationAnswer(key: string, attemptId: string, promptId: string, value: string, signal?: AbortSignal): Promise<void>
  /** Decline one open authorization prompt.
   * @param key - allowlisted credential key.
   * @param attemptId - current attempt identity.
   * @param promptId - open prompt identity.
   * @param signal - caller cancellation.
   * @returns completion after the Host accepts the decline.
   */
  authorizationDecline(key: string, attemptId: string, promptId: string, signal?: AbortSignal): Promise<void>
  /** Cancel an authorization attempt and wait for its Host drain.
   * @param key - allowlisted credential key.
   * @param attemptId - current attempt identity.
   * @param signal - caller cancellation while waiting for the Host reply.
   * @returns completion after the attempt releases its key.
   */
  authorizationCancel(key: string, attemptId: string, signal?: AbortSignal): Promise<void>
  /** Fetch verified bytes of an image recorded in the selected Session.
   * @param sessionId - recorded Session identity.
   * @param image - image reference obtained from its validated history.
   * @param signal - caller cancellation.
   * @returns verified raster Blob, suitable for an owned object URL.
   */
  image(sessionId: SessionId, image: NativeSessionImage, signal?: AbortSignal): Promise<Blob>
  /** Answer a presentation belonging to this Consumer's exact outstanding turn.
   * @param sessionId - selected Session.
   * @param id - observed pending presentation identity.
   * @param answer - structured allow/reject or question answers.
   * @param signal - caller cancellation.
   * @returns completion after the Host accepts the exact pending answer.
   */
  answerHuman(sessionId: SessionId, id: NativeWebHumanId, answer: NativeWebHumanAnswer, signal?: AbortSignal): Promise<void>
  /** Read actual advisory catalogs and installed standing presets.
   * @param signal - caller cancellation.
   * @returns current Host capability availability and provider-owned choices.
   */
  modelControls(signal?: AbortSignal): Promise<NativeModelControls>
  /** Read the selected Session's current mode, mode choices and plan-mode state.
   * @param sessionId - selected stored Session.
   * @param signal - caller cancellation.
   * @returns Host mode facts and installed choices.
   */
  modeControls(sessionId: SessionId, signal?: AbortSignal): Promise<NativeModeControls>
  /** Select plan mode through the Host's durable and pending-step state machine.
   * @param sessionId - selected stored Session.
   * @param active - requested plan-mode state.
   * @param signal - caller cancellation.
   * @returns the Host's committed or pending state and outcome.
   */
  selectPlanMode(sessionId: SessionId, active: boolean, signal?: AbortSignal): Promise<NativePlanModeSelection>
  /** Read the selected Session's current standing permission policy and choices.
   * @param sessionId - selected stored Session.
   * @param signal - caller cancellation.
   * @returns Host permission controls, or an unavailable result when no Provider is installed.
   */
  permissionControls(sessionId: SessionId, signal?: AbortSignal): Promise<NativePermissionControls>
  /** Select a standing permission preset without answering pending one-shot approvals.
   * @param sessionId - selected stored Session.
   * @param preset - configured permission preset id.
   * @param signal - caller cancellation.
   * @returns completion after the Host persists the policy.
   */
  selectPermissionPreset(sessionId: SessionId, preset: string, signal?: AbortSignal): Promise<void>
  /** Persist a Session-local model/effort intent against its last observed revision.
   * @param sessionId - selected stored Session.
   * @param request - complete model choice and expected durable intent revision.
   * @param signal - caller cancellation.
   * @returns completion after the sole Host writer persists the choice.
   */
  selectModel(sessionId: SessionId, request: NativeModelSelectionRequest, signal?: AbortSignal): Promise<void>
  /** Replace the composition of an idle blank Session through its Program epoch.
   * @param request - Session, advertised preset and expected durable selection revision.
   * @param signal - caller cancellation.
   * @returns completion after old Agent drain and accepted successor activation.
   */
  selectPreset(request: NativeAgentPresetSelectionRequest, signal?: AbortSignal): Promise<void>
  /** Execute one exact registered slash command on the selected idle Session owner.
   * @param sessionId - selected stored Session.
   * @param line - complete slash command line.
   * @param signal - caller cancellation; the Host drains the command before settlement.
   * @returns the durable command lifecycle identity and normalized outcome.
   */
  executeCommand(sessionId: SessionId, line: string, signal?: AbortSignal): Promise<CommandExecution>
  /** List slash commands available to the selected Session's exact Program root owner.
   * @param sessionId - selected stored Session.
   * @param signal - caller cancellation.
   * @returns visible command descriptions and optional input hints and attachment support.
   */
  commands(sessionId: SessionId, signal?: AbortSignal): Promise<readonly CommandDescriptor[]>
  /**
   * Read deployment Fleet limits, or one root Session override.
   * @param sessionId - root Session; omit for the deployment defaults.
   * @param signal - caller cancellation.
   * @returns defaults, any Session override, the live child count, and archived child ids.
   */
  fleetSettings(sessionId?: SessionId, signal?: AbortSignal): Promise<NativeFleetSettingsState>
  /**
   * Replace deployment Fleet limits, or one root Session override.
   * `null` drops only a Session override. Deployment defaults cannot be cleared.
   * @param sessionId - root Session; omit when writing deployment defaults.
   * @param settings - replacement limits, or null to restore the Session to defaults.
   * @param signal - caller cancellation.
   * @returns the limits in effect after the write.
   */
  fleetSettingsUpdate(
    sessionId: SessionId | undefined, settings: NativeFleetSettings | null, signal?: AbortSignal,
  ): Promise<NativeFleetSettingsState>
  /** Cancel owned prompts, streams and uploads, then wait for their settlement.
   * @returns completion after all owned calls settle.
   */
  close(): Promise<void>
  /**
   * @param signal - caller cancellation.
   * @returns Session rows ordered by latest activity.
   */
  list(signal?: AbortSignal): Promise<readonly NativeSessionListItem[]>
  /**
   * Follow the Host list after its complete ordered baseline.
   * @param signal - ends this iteration without changing Session state.
   * @returns baseline, upsert and removal frames from the selected Host.
   */
  follow(signal: AbortSignal): AsyncIterable<NativeSessionListFrame>
  /**
   * Search Session titles and current recorded message text in bounded Host pages.
   * @param query - non-empty literal search text.
   * @param cursor - continuation returned by the preceding page.
   * @param signal - caller cancellation.
   * @returns matching Session titles and message snippets.
   */
  search(query: string, cursor?: string, signal?: AbortSignal): Promise<NativeSessionSearchPage>
  /**
   * Archive one Session through the selected Workspace registry.
   * @param sessionId - stored Session identity.
   * @param signal - caller cancellation.
   * @returns completion after the Host records the archive.
   */
  archive(sessionId: SessionId, signal?: AbortSignal): Promise<void>
  /** Pin a title through the selected Host Session owner. */
  renameTitle(sessionId: SessionId, title: string, signal?: AbortSignal): Promise<void>
  /** Deliberately unpin and regenerate through the selected Host provider or fallback. */
  refreshTitle(sessionId: SessionId, signal?: AbortSignal): Promise<void>
  /**
   * @param signal - caller cancellation.
   * @returns a durably created blank Session.
   */
  create(signal?: AbortSignal): Promise<{ readonly sessionId: SessionId }>
  /**
   * @param sessionId - stored identity.
   * @param signal - caller cancellation.
   * @param afterSeq - last observed durable event, when requesting only its successors.
   * @returns bounded durable history or the requested suffix.
   */
  history(sessionId: SessionId, signal?: AbortSignal, afterSeq?: number): Promise<{
    readonly header: SessionHeader
    readonly events: readonly SessionEvent[]
    readonly inheritedEventCount: number
    readonly afterSeq?: number
  }>
  /** Read request timeline and activity without copying prompt content.
   * @param sessionId - stored identity.
   * @param signal - caller cancellation.
   * @param page - optional older attempt or activity cut.
   * @returns bounded inspection snapshot.
   */
  contextInsights(sessionId: SessionId, signal?: AbortSignal, page?: NativeContextPage): Promise<NativeContextSnapshot>
  /** Read one page of context summaries after the user opens the overview.
   * @param sessionIds - visible Session identities, at most NATIVE_CONTEXT_OVERVIEW_PAGE.
   * @param signal - caller cancellation.
   * @returns results in request order, including unavailable rows.
   */
  contextOverview(sessionIds: readonly SessionId[], signal?: AbortSignal): Promise<readonly NativeContextOverviewItem[]>
  /** Read an exact child through its parent and delegation mode.
   * @param address - confirmed subagent address.
   * @param signal - caller cancellation.
   * @param page - optional older attempt or activity cut.
   * @returns child context and activity.
   */
  subagentContext(address: NativeSubagentContextAddress, signal?: AbortSignal, page?: NativeContextPage): Promise<NativeContextSnapshot>
  /** Open a page from one confirmed child context.
   * @param address - confirmed subagent address.
   * @param request - chosen attempt or current prompt and continuation.
   * @param signal - caller cancellation.
   * @returns child prompt page.
   */
  subagentContextDetail(
    address: NativeSubagentContextAddress, request: NativeContextDetailRequest, signal?: AbortSignal,
  ): Promise<NativeContextDetail>
  /** Read one page from the current prompt or a dispatched attempt's prompt.
   * @param sessionId - stored identity.
   * @param request - chosen attempt, or current prompt, and continuation position.
   * @param signal - caller cancellation.
   * @returns page in prompt order.
   */
  contextDetail(sessionId: SessionId, request: NativeContextDetailRequest, signal?: AbortSignal): Promise<NativeContextDetail>
  /**
   * Fork one closed source turn into a new root Session.
   * @param sessionId - source Session. It is not modified.
   * @param atSeq - optional source event whose turn must already be closed.
   * @param signal - caller cancellation.
   * @returns the minted destination Session id.
   */
  fork(sessionId: SessionId, atSeq: number | undefined, signal?: AbortSignal): Promise<{ readonly sessionId: SessionId }>
  /**
   * List direct subagent children of one parent.
   * @param parentSessionId - parent Session id.
   * @param signal - caller cancellation.
   * @returns catalog rows and whether that parent was already live.
   */
  subagentsList(parentSessionId: SessionId, signal?: AbortSignal): Promise<NativeSubagentCatalog>
  /**
   * Send one continuable prompt. Queue and steer both use Native next-step admission.
   * @param request - parent, child, delivery, and prompt content.
   * @param signal - caller cancellation before admission.
   * @returns the message id Native admission created.
   */
  subagentPrompt(request: NativeSubagentPromptRequest, signal?: AbortSignal): Promise<{ readonly messageId: NativeSubagentMessageId }>
  /**
   * Interrupt one continuable child without cancelling its parent.
   * @param parentSessionId - direct parent Session.
   * @param childSessionId - child Session.
   * @param signal - caller cancellation before the header check.
   * @returns acceptance when the Host signaled the child, or when the child was missing or not live.
   */
  subagentInterrupt(parentSessionId: SessionId, childSessionId: SessionId, signal?: AbortSignal): Promise<{ readonly accepted: true }>
  /**
   * Read one subagent Session after the Host checks its parent address.
   * @param address - parent, child, and expected descriptor mode when known.
   * @param signal - caller cancellation.
   * @returns bounded history and the mode verified by the Host.
   */
  subagentHistory(address: NativeSubagentContextAddress, signal?: AbortSignal): Promise<{
    readonly mode: NativeSubagentAddress['mode']
    readonly header: SessionHeader
    readonly events: readonly SessionEvent[]
    readonly inheritedEventCount: number
  }>
  /**
   * Follow one subagent Session from a durable cursor.
   * @param address - parent, child, and descriptor mode.
   * @param lastSeq - last applied event, or `-1` before the first event.
   * @param signal - ends this follow without cancelling the parent turn.
   * @returns baseline, durable events, and settlement for this child stream.
   */
  subagentFollow(address: NativeSubagentAddress, lastSeq: number, signal?: AbortSignal): AsyncIterable<NativeSessionFollowFrame>
  /** Stream immutable file bytes for one existing Session without opening its Agent.
   * @param sessionId - existing Session whose selected Program route owns the receipt.
   * @param file - Blob or one-shot byte stream and optional display name.
   * @param signal - caller cancellation during transport and storage admission.
   * @returns process-local receipt consumed by a later prompt, queue, or steer operation.
   */
  uploadFile(sessionId: SessionId, file: NativeFileUpload, signal?: AbortSignal): Promise<NativeSessionFileReceipt>
  /** Submit one identified prompt to the active Session's next-turn inbox.
   * @param sessionId - selected Session.
   * @param prompt - non-empty text to run after the active turn.
   * @param requestId - caller-generated stable identity reused as the durable message id.
   * @param signal - cancellation before durable admission.
   * @returns accepted queue placement; Host failures retain the request id in error details.
   */
  queue(sessionId: SessionId, prompt: string, requestId: NativeSubmissionRequestIdType,
    signal?: AbortSignal): Promise<NativeSubmissionAcknowledgement>
  /** Submit one identified prompt to the active Session's next-step inbox.
   * @param sessionId - selected Session.
   * @param prompt - non-empty text for the next model step.
   * @param requestId - caller-generated stable identity reused as the durable message id.
   * @param signal - cancellation before durable admission.
   * @returns accepted steering placement; Host failures retain the request id in error details.
   */
  steer(sessionId: SessionId, prompt: string, requestId: NativeSubmissionRequestIdType,
    signal?: AbortSignal): Promise<NativeSubmissionAcknowledgement>
  /** Submit ordered text, encoded images and staged files to the next-turn inbox.
   * @param sessionId - selected Session.
   * @param content - ordered text, encoded image and file receipt parts.
   * @param requestId - caller-generated stable identity reused as the durable message id.
   * @param signal - cancellation before durable admission.
   * @returns accepted queue placement; Host failures retain the request id in error details.
   */
  queueContent(sessionId: SessionId, content: readonly NativeSessionSubmissionPart[], requestId: NativeSubmissionRequestIdType,
    signal?: AbortSignal): Promise<NativeSubmissionAcknowledgement>
  /** Submit ordered text, encoded images and staged files to the next-step inbox.
   * @param sessionId - selected Session.
   * @param content - ordered text, encoded image and file receipt parts.
   * @param requestId - caller-generated stable identity reused as the durable message id.
   * @param signal - cancellation before durable admission.
   * @returns accepted steering placement; Host failures retain the request id in error details.
   */
  steerContent(sessionId: SessionId, content: readonly NativeSessionSubmissionPart[], requestId: NativeSubmissionRequestIdType,
    signal?: AbortSignal): Promise<NativeSubmissionAcknowledgement>
  /** Remove one identified request that is still waiting in a Host inbox.
   * @param sessionId - selected Session.
   * @param requestId - stable identity supplied when the request was queued or steered.
   * @param signal - caller cancellation.
   * @returns completion after the Host persists the removal.
   */
  dequeue(sessionId: SessionId, requestId: NativeSubmissionRequestIdType, signal?: AbortSignal): Promise<void>
  /** Read accepted submissions still waiting in either Host inbox.
   * @param sessionId - selected Session.
   * @param signal - caller cancellation.
   * @returns pending requests reconstructed from one durable event prefix.
   */
  submissions(sessionId: SessionId, signal?: AbortSignal): Promise<NativeSubmissionsSnapshot>
  /** Replace all text content on one still-pending request without changing its id or placement.
   * @param sessionId - selected Session.
   * @param requestId - stable identity supplied when the request was queued or steered.
   * @param text - complete replacement text.
   * @param signal - caller cancellation.
   * @returns `updated` after durability, or `stale` after prior removal or claim.
   */
  editSubmission(sessionId: SessionId, requestId: NativeSubmissionRequestIdType, text: string,
    signal?: AbortSignal): Promise<NativeSubmissionEditResult>
  /** Move one still-queued request to the next model-step inbox.
   * @param sessionId - selected Session.
   * @param requestId - stable identity supplied when the request was queued.
   * @param signal - caller cancellation.
   * @returns the durable move, `stale` after removal, or `not-promotable` when already steering.
   */
  promoteSubmission(sessionId: SessionId, requestId: NativeSubmissionRequestIdType,
    signal?: AbortSignal): Promise<NativeSubmissionPromotionResult>
  /**
   * @param sessionId - selected identity.
   * @param text - human input.
   * @param resume - explicit existing-Session selection.
   * @param signal - explicit turn cancellation.
   * @param observe - synchronous presentation observer; follow failures do not cancel the Host turn.
   * @param images - ordered browser uploads, admitted by the Host before the user message.
   * @param onFollowError - background follow failure after turn settlement, when present.
   * @param lastSeq - highest event already present in the selected view; follow resumes from its next sequence.
   * @param detach - page lifetime; aborting it stops following and awaiting without cancelling the Host turn.
   * @param onAccepted - called after the Host accepts the turn and returns its admission id.
   * @returns durable turn settlement.
   */
  prompt(sessionId: SessionId, text: string, resume: boolean, signal?: AbortSignal,
    observe?: (frame: NativeSessionFollowFrame) => void, images?: readonly NativeImageUpload[],
    onFollowError?: (error: unknown) => void, lastSeq?: number, detach?: AbortSignal,
    onAccepted?: () => void): Promise<{
    readonly exitCode: number
    readonly answer?: string
  }>
  /** Start or resume a turn with ordered text, image uploads, and staged files.
   * @param sessionId - selected identity.
   * @param content - ordered input; file parts must use receipts from this Program and Session.
   * @param resume - explicit existing-Session selection.
   * @param signal - explicit turn cancellation.
   * @param observe - synchronous presentation observer; follow failures do not cancel the Host turn.
   * @param onFollowError - background follow failure after turn settlement, when present.
   * @param lastSeq - highest event already present in the selected view; follow resumes from its next sequence.
   * @param detach - page lifetime; aborting it stops following and awaiting without cancelling the Host turn.
   * @param onAccepted - called after the Host accepts the turn and returns its admission id.
   * @returns durable turn settlement.
   */
  promptContent(sessionId: SessionId, content: readonly NativeSessionInputPart[], resume: boolean, signal?: AbortSignal,
    observe?: (frame: NativeSessionFollowFrame) => void, onFollowError?: (error: unknown) => void, lastSeq?: number,
    detach?: AbortSignal, onAccepted?: () => void): Promise<{
    readonly exitCode: number
    readonly answer?: string
  }>
  /** Resume a running Host turn from durable history and any pending human presentation.
   * @param sessionId - selected identity.
   * @param lastSeq - highest event already present in the selected view.
   * @param observe - required synchronous presentation observer.
   * @param signal - explicit turn cancellation.
   * @param onFollowError - report a failure after the turn has settled.
   * @param detach - page lifetime; aborting it stops following and awaiting without cancelling the Host turn.
   * @returns durable turn settlement, or `undefined` when no turn is running.
   */
  attach(sessionId: SessionId, lastSeq: number, observe: (frame: NativeSessionFollowFrame) => void,
    signal?: AbortSignal, onFollowError?: (error: unknown) => void,
    detach?: AbortSignal): Promise<{ readonly exitCode: number; readonly answer?: string } | undefined>
  /**
   * @param sessionId - selected identity.
   * @param signal - caller cancellation.
   * @returns cancellation after turn settlement.
   */
  cancel(sessionId: SessionId, signal?: AbortSignal): Promise<{ readonly cancelled: boolean }>
  /**
   * @param sessionId - selected identity.
   * @param signal - caller cancellation.
   * @returns current Program admission state.
   */
  status(sessionId: SessionId, signal?: AbortSignal): Promise<{ readonly status: 'running' | 'idle' | 'unknown' }>
}

function fields(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('native Session reply must be an object')
  return value as Record<string, unknown>
}

function settingsDescriptor(value: unknown): NativeSettingsDescriptor {
  const data = fields(value)
  if (typeof data.namespace !== 'string' || data.namespace.length === 0 || typeof data.schema !== 'object' || data.schema === null
    || typeof data.value !== 'object' || data.value === null || Array.isArray(data.value)
    || typeof data.base !== 'object' || data.base === null || Array.isArray(data.base)
    || typeof data.user !== 'object' || data.user === null || Array.isArray(data.user)
    || data.applies !== 'live' && data.applies !== 'restart'
    || !Array.isArray(data.secrets) || !data.secrets.every((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const secret = item as Record<string, unknown>
    return Array.isArray(secret.path) && secret.path.every(part => typeof part === 'string') && typeof secret.set === 'boolean'
  })
    || !Array.isArray(data.credentialRefs) || !data.credentialRefs.every(ref => typeof ref === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref))
    || typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0) {
    throw new TypeError('invalid native Settings descriptor')
  }
  return data as unknown as NativeSettingsDescriptor
}

function settingsDescription(value: unknown): NativeSettingsDescription {
  const data = fields(value)
  const limits = fields(data.limits)
  if (!Array.isArray(data.namespaces) || typeof data.hasDocument !== 'boolean'
    || typeof limits.maxCredentialRefsPerRead !== 'number' || !Number.isSafeInteger(limits.maxCredentialRefsPerRead) || limits.maxCredentialRefsPerRead < 1
    || typeof limits.maxSettingsOperations !== 'number' || !Number.isSafeInteger(limits.maxSettingsOperations) || limits.maxSettingsOperations < 1) {
    throw new TypeError('invalid native Settings description')
  }
  return { hasDocument: data.hasDocument, namespaces: data.namespaces.map(settingsDescriptor), limits: {
    maxCredentialRefsPerRead: limits.maxCredentialRefsPerRead,
    maxSettingsOperations: limits.maxSettingsOperations,
  } }
}

function credentialInfo(value: unknown): NativeCredentialInfo {
  const data = fields(value)
  if (typeof data.configured !== 'boolean' || typeof data.writable !== 'boolean'
    || data.source !== undefined && typeof data.source !== 'string'
    || Object.keys(data).some(key => !['configured', 'writable', 'source'].includes(key))) {
    throw new TypeError('invalid native credential description')
  }
  return { configured: data.configured, writable: data.writable,
    ...data.source === undefined ? {} : { source: data.source } }
}

const authorizationEntrySchema = z.strictObject({
  key: z.string(), label: z.string(),
  methods: z.array(z.strictObject({ id: z.string(), label: z.string() })),
  configured: z.boolean(), writable: z.boolean(), attemptId: z.string().optional(),
})
const accountSummarySchema = z.strictObject({
  key: z.string(), provider: z.enum(['openai-codex', 'deepseek-account']), status: z.enum(['signed-out', 'ready', 'unavailable']),
  identity: z.strictObject({
    email: z.string().nullable(), contact: z.string().nullable(), name: z.string().nullable(), avatarUrl: z.string().nullable(),
  }),
  plan: z.string().nullable(),
})
const quotaWindowSchema = z.strictObject({
  usedPercent: z.number(), windowSeconds: z.number().nullable(), resetsAt: z.number().nullable(),
})
const quotaSchema = z.strictObject({
  name: z.string(), primary: quotaWindowSchema.nullable(), secondary: quotaWindowSchema.nullable(),
})
const accountUsageSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), email: z.string().nullable(), plan: z.string().nullable(),
    quotas: z.array(quotaSchema), credits: z.strictObject({ unlimited: z.boolean(), balance: z.string().nullable() }).nullable() }),
  z.strictObject({ status: z.literal('signed-out') }),
  z.strictObject({ status: z.literal('failed'), reason: z.string() }),
  z.strictObject({ status: z.literal('unsupported') }),
])
const accountWalletSchema = z.strictObject({ currency: z.enum(['CNY', 'USD']), balance: z.string() })
const accountBalanceSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), wallets: z.array(accountWalletSchema), bonusWallets: z.array(accountWalletSchema) }),
  z.strictObject({ status: z.literal('signed-out') }),
  z.strictObject({ status: z.literal('failed') }),
  z.strictObject({ status: z.literal('unsupported') }),
])
const scheduledJobSchema = z.strictObject({
  id: z.string().min(1), sessionId: z.string().min(1), title: z.string(),
  state: z.enum(['active', 'paused', 'failed', 'completed']), schedule: z.string().min(1), timeZone: z.string().min(1),
  calendar: z.enum(['daily', 'weekdays', 'weekly']).optional(), revision: z.number().int().nonnegative().optional(),
  lastRunState: z.enum(['running', 'completed', 'failed', 'blocked', 'interrupted']).optional(),
  delivery: z.enum(['agent', 'reminder']).optional(),
  nextRunAt: z.number().int().refine(Number.isSafeInteger).optional(),
  lastRunAt: z.number().int().refine(Number.isSafeInteger).optional(),
  // Absent for durable rows written before the producer was recorded.
  kind: z.enum(['goal', 'scheduled']).optional(),
  // Required: the Host always answers, and defaulting it would let a row that
  // lost the field look controllable.
  controllable: z.boolean(),
})
const scheduleFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('baseline'), jobs: z.array(scheduledJobSchema) }),
  z.strictObject({ type: z.literal('upsert'), job: scheduledJobSchema }),
  z.strictObject({ type: z.literal('remove'), id: z.string().min(1) }),
])
const scheduleDetailsSchema = z.strictObject({
  draft: z.strictObject({ title: z.string(), prompt: z.string(), at: z.string(), endAt: z.string().optional(),
    everySeconds: z.number().int().positive().optional(), calendar: z.enum(['daily', 'weekdays', 'weekly']).optional(),
    delivery: z.enum(['agent', 'reminder']).optional(), selection: z.strictObject({ provider: z.string(), model: z.string(),
      reasoningEffort: z.string().optional() }).optional() }),
  revision: z.number().int().nonnegative(),
  runs: z.array(z.strictObject({ id: z.string().min(1), startedAt: z.number().int(), finishedAt: z.number().int().nullable(),
    state: z.enum(['running', 'completed', 'failed', 'blocked', 'interrupted']), detail: z.string(),
    sessionId: z.string().min(1).transform(value => value as SessionId).nullable() })),
})
const scheduleOptionsSchema = z.strictObject({ minEverySeconds: z.number().int().positive(), modelOverrides: z.boolean(),
  owners: z.array(z.strictObject({ id: z.string().min(1).transform(value => value as SessionId), workspace: z.string() })) })
const sessionJobSchema = z.strictObject({
  id: z.string().min(1), sessionId: z.string().min(1), kind: z.string().min(1), label: z.string(),
  status: z.enum(['running', 'stopping', 'completed', 'failed', 'cancelled']),
  detail: z.string().optional(),
  startedAt: z.number().int().refine(Number.isSafeInteger),
  finishedAt: z.number().int().refine(Number.isSafeInteger).optional(),
})
const sessionJobsFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('baseline'), jobs: z.array(sessionJobSchema) }),
  z.strictObject({ type: z.literal('upsert'), job: sessionJobSchema }),
  z.strictObject({ type: z.literal('remove'), id: z.string().min(1) }),
  z.strictObject({ type: z.literal('session-gone'), sessionId: z.string().min(1) }),
])
const llmProviderSchema = z.strictObject({ id: z.string().min(1), name: z.string() })
const nativeAgentPresetListSchema = z.strictObject({
  default: z.string().nullable(),
  presets: z.array(z.strictObject({
    id: z.string().min(1), name: z.string(), description: z.string().optional(),
    source: z.enum(['profile', 'system', 'user']),
    status: z.enum(['ready', 'needs-migration', 'invalid']), problem: z.string().optional(),
  })),
})
const nativeAgentPresetDocumentSchema = z.strictObject({
  id: z.string().min(1), source: z.enum(['profile', 'system', 'user']),
  status: z.enum(['ready', 'needs-migration', 'invalid']), name: z.string(),
  description: z.string().optional(), content: z.string().optional(), problem: z.string().optional(),
})
const configurableModelProviderSchema = z.strictObject({
  provider: z.string(), displayName: z.string(), settingsNs: z.string(), settingsPath: z.array(z.string()),
  declared: z.boolean().optional(), error: z.string().optional(),
})
const discoveredModelSchema = z.strictObject({
  id: z.string().min(1), name: z.string().optional(), contextWindow: z.number().optional(), maxTokens: z.number().optional(),
  tokenPrices: z.strictObject({
    input: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER), output: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
    cacheRead: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    cacheWrite: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  }).optional(),
})
const settingsEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('settings/document-updated'), namespace: z.string(),
    revision: z.number().int().nonnegative().refine(Number.isSafeInteger),
  }),
  z.strictObject({ type: z.literal('credentials/reference-updated'), ref: z.string() }),
  z.strictObject({ type: z.literal('llm/adapters-updated') }),
  z.strictObject({ type: z.literal('agent-presets/updated') }),
  z.strictObject({ type: z.literal('accounts/changed'), key: z.string() }),
])
const listItemSchema = z.strictObject({
  header: z.unknown(), titleProjection: z.unknown(),
  titleActions: z.strictObject({ rename: z.boolean(), refresh: z.boolean() }).optional(),
  updatedAt: z.number().int().nonnegative().refine(Number.isSafeInteger), blank: z.boolean(),
  running: z.boolean(), completed: z.boolean(), runningSubagentCount: z.number().int().nonnegative().refine(Number.isSafeInteger),
  pendingInteraction: z.strictObject({ kind: z.enum(['approval', 'plan-review', 'question']) }).optional(),
  workspaceId: z.string().min(1).optional(), hasActiveSchedule: z.boolean(),
})
const listFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('baseline'), items: z.array(listItemSchema) }),
  z.strictObject({ type: z.literal('upsert'), item: listItemSchema }),
  z.strictObject({ type: z.literal('remove'), sessionId: z.string().min(1) }),
])
const searchPageSchema = z.strictObject({
  items: z.array(z.strictObject({
    sessionId: z.string().min(1), title: z.string(), workspaceId: z.string().min(1).optional(),
    cwd: z.string().optional(), snippet: z.string().optional(),
  })),
  cursor: z.string().optional(),
})
const authorizationFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('notice'), notice: z.strictObject({
    message: z.string(), url: z.string().optional(), code: z.string().optional(),
  }) }),
  z.strictObject({ type: z.literal('prompt'), promptId: z.string(), prompt: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('text'), message: z.string(), placeholder: z.string().optional() }),
    z.strictObject({ kind: z.literal('secret'), message: z.string(), placeholder: z.string().optional() }),
    z.strictObject({ kind: z.literal('select'), message: z.string(), options: z.array(z.strictObject({
      id: z.string(), label: z.string(), description: z.string().optional(),
    })) }),
  ]) }),
  z.strictObject({ type: z.literal('prompt-closed'), promptId: z.string() }),
  z.strictObject({ type: z.literal('settled'), settlement: z.enum(['authorized', 'cancelled', 'failed']),
    code: z.string().optional(), message: z.string().optional() }),
])

function scheduleJob(value: unknown): NativeScheduledJob {
  const job = scheduledJobSchema.parse(value)
  const { nextRunAt, lastRunAt, ...metadata } = job
  return { ...metadata, sessionId: job.sessionId as SessionId,
    ...(nextRunAt === undefined ? {} : { nextRunAt }), ...(lastRunAt === undefined ? {} : { lastRunAt }) }
}

function scheduleFrame(value: unknown): NativeScheduleFrame {
  const frame = scheduleFrameSchema.parse(value)
  switch (frame.type) {
    case 'baseline': return { type: 'baseline', jobs: frame.jobs.map(scheduleJob) }
    case 'upsert': return { type: 'upsert', job: scheduleJob(frame.job) }
    case 'remove': return frame
  }
}

function sessionJob(value: unknown): NativeSessionJob {
  const job = sessionJobSchema.parse(value)
  const { detail, finishedAt, ...rest } = job
  return {
    ...rest,
    sessionId: job.sessionId as SessionId,
    ...(detail === undefined ? {} : { detail }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
  }
}

function sessionJobsFrame(value: unknown): NativeSessionJobsFrame {
  const frame = sessionJobsFrameSchema.parse(value)
  switch (frame.type) {
    case 'baseline': return { type: 'baseline', jobs: frame.jobs.map(sessionJob) }
    case 'upsert': return { type: 'upsert', job: sessionJob(frame.job) }
    case 'remove': return frame
    case 'session-gone': return { type: 'session-gone', sessionId: frame.sessionId as SessionId }
  }
}

function header(value: unknown): SessionHeader {
  const data = fields(value)
  if (typeof data.id !== 'string' || data.id.length === 0 || data.version !== SESSION_FORMAT_VERSION
    || typeof data.createdAt !== 'number' || !Number.isSafeInteger(data.createdAt) || data.createdAt < 0
    || typeof data.isSeeded !== 'boolean') throw new TypeError('invalid native Session header')
  return data as unknown as SessionHeader
}

function listItem(value: unknown): NativeSessionListItem {
  const data = listItemSchema.parse(value)
  const projection = fields(data.titleProjection)
  const titleProjection: NativeSessionTitleProjection = projection.status === 'resolved' && typeof projection.title === 'string'
    && projection.title.length > 0 ? { status: 'resolved', title: projection.title }
    : projection.status === 'absent' ? { status: 'absent' }
      : projection.status === 'unavailable' ? { status: 'unavailable' }
        : (() => { throw new TypeError('invalid native Session title projection') })()
  return {
    header: header(data.header), titleProjection,
    ...data.titleActions === undefined ? {} : { titleActions: data.titleActions },
    updatedAt: data.updatedAt, blank: data.blank, running: data.running, completed: data.completed,
    runningSubagentCount: data.runningSubagentCount,
    ...data.pendingInteraction === undefined ? {} : { pendingInteraction: data.pendingInteraction },
    ...data.workspaceId === undefined ? {} : { workspaceId: data.workspaceId as Branded<'WorkspaceId'> },
    hasActiveSchedule: data.hasActiveSchedule,
  }
}

function listFrame(value: unknown): NativeSessionListFrame {
  const frame = listFrameSchema.parse(value)
  if (frame.type === 'baseline') return { type: 'baseline', items: frame.items.map(listItem) }
  if (frame.type === 'upsert') return { type: 'upsert', item: listItem(frame.item) }
  return { type: 'remove', sessionId: frame.sessionId as SessionId }
}

const pluginInventorySchema = z.strictObject({ entries: z.array(z.strictObject({
  id: z.string(), name: z.string(), scope: z.string(),
  state: z.enum(['planned', 'activating', 'ready', 'draining', 'failed', 'disposed']),
  failure: z.enum(['activation', 'cleanup']).optional(),
})) }) as unknown as z.ZodType<NativePluginInventory>
const nativeCommandCatalogSchema = z.strictObject({ commands: z.array(z.strictObject({
  definitionId: z.string().optional(), name: z.string().min(1), description: z.string().min(1),
  input: z.strictObject({ hint: z.string(), attachments: z.boolean().optional() }).optional(),
})) }) as unknown as z.ZodType<{ readonly commands: readonly CommandDescriptor[] }>
const workspaceFileStatSchema = z.strictObject({
  absolutePath: z.string().min(1), version: z.string().min(1),
  bytes: z.number().int().refine(Number.isSafeInteger).nonnegative().optional(),
})
const workspaceDirectoryListingSchema = z.strictObject({
  path: z.string(),
  entries: z.array(z.strictObject({
    name: z.string(), type: z.enum(['file', 'directory', 'other']),
    size: z.number().int().refine(Number.isSafeInteger).nonnegative().optional(),
  })),
  truncated: z.boolean(),
})
const fileReferenceCandidateSchema = z.strictObject({
  path: z.string().min(1), kind: z.enum(['file', 'directory']),
})
/** One `@`-mention reply: ranked candidates, empty when the Host installs no Provider. */
const fileReferenceSearchReplySchema = z.strictObject({
  candidates: z.array(fileReferenceCandidateSchema),
})
const workspaceFileTextSchema = workspaceFileStatSchema.extend({
  offset: z.number().int().refine(Number.isSafeInteger).positive(), text: z.string(),
  lines: z.number().int().refine(Number.isSafeInteger).nonnegative(), eof: z.boolean(),
}) as z.ZodType<WorkspaceFileText>
const workspaceFileBytesSchema = workspaceFileStatSchema.extend({
  offset: z.literal(0), data: z.string(), eof: z.literal(true),
}) as z.ZodType<WorkspaceFileBytes>
const workspaceFileWatchFrameSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ready') }),
  z.strictObject({ kind: z.literal('change'), change: z.union([
    z.strictObject({ absolutePath: z.string().min(1), version: z.string().min(1) }),
    z.strictObject({ absolutePath: z.string().min(1), absent: z.literal(true) }),
  ]) }),
]) as z.ZodType<WorkspaceFileWatchFrame>
const messageFeedbackItemSchema = z.strictObject({
  messageId: z.string().min(1), rating: z.enum(['positive', 'negative']), note: z.string().optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(), version: z.uuid(),
  createdAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).refine(item => item.updatedAt >= item.createdAt) as unknown as z.ZodType<MessageFeedbackItem>
const feedbackSessionMissingSchema = z.strictObject({ code: z.literal('session-not-found'), sessionId: z.string().min(1) })
const feedbackConflictSchema = z.strictObject({ code: z.literal('version-conflict'), current: messageFeedbackItemSchema.nullable() })
const feedbackTargetMissingSchema = z.strictObject({ code: z.literal('target-not-found'), sessionId: z.string().min(1), messageId: z.string().min(1) })
const feedbackMutationErrorSchema = z.discriminatedUnion('code', [feedbackSessionMissingSchema,
  feedbackConflictSchema, feedbackTargetMissingSchema, z.strictObject({ code: z.literal('note-blank') }),
  z.strictObject({ code: z.literal('note-too-large'), maxBytes: z.number().int().positive(), actualBytes: z.number().int().positive() })])

function feedbackReply<T>(
  value: unknown,
  success: z.ZodType<T>,
): { readonly ok: true; readonly value: T } | {
  readonly ok: false
  readonly error: z.infer<typeof feedbackMutationErrorSchema>
} {
  const data = fields(value)
  if (data.ok === true) return z.strictObject({ ok: z.literal(true), value: success }).parse(value)
  return z.strictObject({ ok: z.literal(false), error: feedbackMutationErrorSchema }).parse(value)
}

function resolveApiUrl(endpoint: string): URL {
  const pageLocation = Reflect.get(globalThis, 'location') as unknown
  const origin = typeof pageLocation === 'object' && pageLocation !== null
    && 'origin' in pageLocation && typeof pageLocation.origin === 'string' && pageLocation.origin !== 'null'
    ? pageLocation.origin : 'http://dsh.internal'
  return new URL(`/api/${endpoint}`, origin)
}


const nativeSubagentChildSchema = z.strictObject({
  kind: z.literal('child'),
  id: z.string().min(1),
  activity: z.enum(['running', 'inactive']),
  hasChildren: z.boolean(),
  mode: z.literal('one-shot'),
  label: z.string().optional(),
})
const nativeSubagentContinuableSchema = z.strictObject({
  kind: z.literal('child'),
  id: z.string().min(1),
  activity: z.enum(['running', 'inactive']),
  hasChildren: z.boolean(),
  mode: z.literal('continuable'),
  label: z.string(),
})
const nativeSubagentDiagnosticSchema = z.strictObject({
  kind: z.literal('diagnostic'),
  id: z.string().min(1),
  reason: z.enum(['corrupt', 'unsupported', 'unavailable']),
})
const nativeSubagentCatalogSchema = z.strictObject({
  parentAvailable: z.boolean(),
  entries: z.array(z.discriminatedUnion('kind', [
    z.discriminatedUnion('mode', [nativeSubagentChildSchema, nativeSubagentContinuableSchema]),
    nativeSubagentDiagnosticSchema,
  ])),
})

function decodeSubagentCatalog(value: unknown): NativeSubagentCatalog {
  const parsed = nativeSubagentCatalogSchema.parse(value)
  return {
    parentAvailable: parsed.parentAvailable,
    entries: parsed.entries.map((entry) => {
      if (entry.kind === 'diagnostic') return { kind: 'diagnostic', id: entry.id as SessionId, reason: entry.reason }
      if (entry.mode === 'one-shot') {
        return { kind: 'child', id: entry.id as SessionId, activity: entry.activity, hasChildren: entry.hasChildren,
          mode: 'one-shot', ...entry.label === undefined ? {} : { label: entry.label } }
      }
      return { kind: 'child', id: entry.id as SessionId, activity: entry.activity, hasChildren: entry.hasChildren,
        mode: 'continuable', label: entry.label }
    }),
  }
}

function subagentFollowDetails(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

async function nativeSubagentFollowError(response: Response): Promise<Error> {
  try {
    const data = fields(JSON.parse(await response.text()))
    if (typeof data.code === 'string' && typeof data.message === 'string') {
      return new NativeSessionRpcError(data.code, data.message, subagentFollowDetails(data.details))
    }
  } catch {
    // Non-JSON bodies stay generic HTTP failures.
  }
  return new Error(`native subagent follow: invalid response HTTP ${response.status}`)
}


const nativeFleetSettingsSchema = z.strictObject({
  maxLayers: z.number().int().min(1).max(4),
  maxAgents: z.number().int().min(0),
  allowManagement: z.boolean(),
})

function nativeFleetSettingsState(value: unknown): NativeFleetSettingsState {
  const data = z.strictObject({
    defaults: nativeFleetSettingsSchema,
    override: nativeFleetSettingsSchema.optional(),
    active: z.number().int().min(0),
    archived: z.array(z.string().min(1)).optional(),
  }).parse(value)
  return {
    defaults: data.defaults,
    ...(data.override === undefined ? {} : { override: data.override }),
    active: data.active,
    ...(data.archived === undefined ? {} : { archived: data.archived.map(id => id as SessionId) }),
  }
}

function decodeReply(endpoint: string, value: unknown, addressedHistory = false, historyAfterSeq?: number): unknown {
  if (endpoint === 'session/file-upload') {
    const receipt = z.strictObject({ receiptId: z.string().min(1), name: z.string(), bytes: z.number().int().nonnegative() }).parse(value)
    return { ...receipt, receiptId: brandString<NativeSessionFileReceiptId>(receipt.receiptId) }
  }
  if (endpoint === 'feedback/session-record') {
    const reply = z.union([
      z.strictObject({ ok: z.literal(true), value: z.strictObject({ recorded: z.literal(true) }) }),
      z.strictObject({ ok: z.literal(false), error: feedbackSessionMissingSchema }),
    ]).parse(value)
    return reply
  }
  if (endpoint === 'feedback/message-list') {
    return feedbackReply(value, z.strictObject({ items: z.array(messageFeedbackItemSchema) }))
  }
  if (endpoint === 'feedback/message-put') {
    return feedbackReply(value, messageFeedbackItemSchema)
  }
  if (endpoint === 'feedback/message-delete') {
    return feedbackReply(value, z.strictObject({ absent: z.literal(true) }))
  }
  if (endpoint === 'agent-presets/list') return nativeAgentPresetListSchema.parse(value)
  if (endpoint === 'agent-presets/read') return nativeAgentPresetDocumentSchema.parse(value)
  if (endpoint === 'agent-presets/copy' || endpoint === 'agent-presets/delete') {
    if (fields(value).updated !== true) throw new TypeError('invalid native Agent preset write acknowledgement')
    return undefined
  }
  if (endpoint === 'agent-presets/can-open-directory') {
    if (typeof value !== 'boolean') throw new TypeError('invalid native Agent preset directory capability')
    return value
  }
  if (endpoint === 'agent-presets/open-directory') {
    const data = fields(value)
    if (data.opened === true) return { opened: true }
    if (data.opened === false && typeof data.path === 'string') return { opened: false, path: data.path }
    throw new TypeError('invalid native Agent preset directory response')
  }
  if (endpoint === 'models/providers') {
    if (!Array.isArray(value)) throw new TypeError('native model provider list must be an array')
    return value.map(item => llmProviderSchema.parse(item))
  }
  if (endpoint === 'models/configurable-providers') {
    if (!Array.isArray(value)) throw new TypeError('native configurable model provider list must be an array')
    return value.map(item => configurableModelProviderSchema.parse(item))
  }
  if (endpoint === 'models/discover') {
    if (!Array.isArray(value)) throw new TypeError('native discovered model list must be an array')
    return value.map(item => discoveredModelSchema.parse(item))
  }
  if (endpoint === 'settings/describe') {
    return settingsDescription(value)
  }
  if (endpoint === 'settings/mutate') return settingsDescriptor(value)
  if (endpoint === 'plugins/inventory') return pluginInventorySchema.parse(value)
  if (endpoint === 'settings/open-document') {
    if (fields(value).opened !== true) throw new TypeError('invalid native settings document open reply')
    return { opened: true }
  }
  if (endpoint === 'credentials/describe') {
    const data = fields(value)
    return Object.fromEntries(Object.entries(data).map(([ref, info]) => [ref, credentialInfo(info)]))
  }
  if (endpoint === 'credentials/set' || endpoint === 'credentials/unset') {
    if (fields(value).updated !== true) throw new TypeError('invalid native credential write acknowledgement')
    return undefined
  }
  if (endpoint === 'authorization/list') {
    if (!Array.isArray(value)) throw new TypeError('native authorization list must be an array')
    return value.map(item => authorizationEntrySchema.parse(item))
  }
  if (endpoint === 'accounts/list') {
    if (!Array.isArray(value)) throw new TypeError('native account list must be an array')
    return value.map(item => accountSummarySchema.parse(item))
  }
  if (endpoint === 'accounts/usage') return accountUsageSchema.parse(value)
  if (endpoint === 'accounts/balance' || endpoint === 'accounts/deepseek-api-balance') return accountBalanceSchema.parse(value)
  if (endpoint === 'accounts/sign-out') {
    if (fields(value).updated !== true) throw new TypeError('invalid native account sign-out acknowledgement')
    return undefined
  }
  if (endpoint === 'session/model-controls') return nativeModelControlsSchema.parse(value)
  if (endpoint === 'session/mode-controls') return nativeModeControlsSchema.parse(value)
  if (endpoint === 'session/permission-controls') return nativePermissionControlsSchema.parse(value)
  if (endpoint === 'session/select-plan-mode') return nativePlanModeSelectionSchema.parse(value)
  if (endpoint === 'session/commands') return nativeCommandCatalogSchema.parse(value)
  if (endpoint === 'session/files/list') return workspaceDirectoryListingSchema.parse(value)
  if (endpoint === 'session/files/stat') return workspaceFileStatSchema.parse(value)
  if (endpoint === 'session/files/read') return workspaceFileTextSchema.parse(value)
  if (endpoint === 'session/files/read-all' || endpoint === 'session/files/read-related') {
    return workspaceFileBytesSchema.parse(value)
  }
  if (endpoint === 'session/files/search') return fileReferenceSearchReplySchema.parse(value)
  if (endpoint === 'session/list') {
    if (!Array.isArray(value)) throw new TypeError('native Session list must be an array')
    return value.map(listItem)
  }
  if (endpoint === 'session/search') {
    const page = searchPageSchema.parse(value)
    return { items: page.items.map(item => ({
      sessionId: item.sessionId as SessionId, title: item.title,
      ...item.workspaceId === undefined ? {} : { workspaceId: item.workspaceId as Branded<'WorkspaceId'> },
      ...item.cwd === undefined ? {} : { cwd: item.cwd },
      ...item.snippet === undefined ? {} : { snippet: item.snippet },
    })), ...page.cursor === undefined ? {} : { cursor: page.cursor } }
  }
  if (endpoint === 'session/queue' || endpoint === 'session/steer') return submissionAcknowledgement(value)
  if (endpoint === 'session/dequeue') {
    const data = fields(value)
    if (Object.keys(data).length !== 1 || typeof data.requestId !== 'string' || data.requestId.length === 0) {
      throw new TypeError('invalid native Session dequeue acknowledgement')
    }
    return undefined
  }
  if (endpoint === 'session/submission/edit') return submissionEditResult(value)
  if (endpoint === 'session/submission/promote') return submissionPromotionResult(value)
  if (endpoint === 'session/submissions') {
    const data = fields(value)
    if (Object.keys(data).length !== 2 || !Array.isArray(data.submissions)
      || typeof data.throughSeq !== 'number' || !Number.isSafeInteger(data.throughSeq) || data.throughSeq < -1) {
      throw new TypeError('invalid native Session submissions snapshot')
    }
    return { throughSeq: data.throughSeq === -1 ? -1 : SessionSeq(data.throughSeq),
      submissions: data.submissions.map(pendingSubmission) }
  }
  const data = fields(value)
  switch (endpoint) {
    case 'session/command': {
      const result = fields(data.result)
      if (typeof data.commandId !== 'string' || data.commandId.length === 0
        || result.kind !== 'success' && result.kind !== 'error'
        || result.text !== undefined && typeof result.text !== 'string'
        || result.kind === 'error' && typeof result.text !== 'string'
        || result.sourceEventSeq !== undefined && (typeof result.sourceEventSeq !== 'number'
          || !Number.isSafeInteger(result.sourceEventSeq) || result.sourceEventSeq < 0)) {
        throw new TypeError('invalid native Session command result')
      }
      return data
    }
    case 'session/answer-human':
      if (data.answered !== true) throw new TypeError('invalid native human answer acknowledgement')
      break
    case 'authorization/begin':
      if (typeof data.attemptId !== 'string') throw new TypeError('invalid native authorization attempt')
      break
    case 'authorization/answer':
      if (data.answered !== true) throw new TypeError('invalid native authorization answer acknowledgement')
      return undefined
    case 'authorization/decline':
      if (data.declined !== true) throw new TypeError('invalid native authorization decline acknowledgement')
      return undefined
    case 'authorization/cancel':
      if (data.cancelled !== true) throw new TypeError('invalid native authorization cancellation acknowledgement')
      return undefined
    case 'session/rename-title':
    case 'session/refresh-title':
      if (data.changed !== true) throw new TypeError('invalid native Session title acknowledgement')
      break
    case 'session/select-model':
    case 'session/select-preset':
      if (data.changed !== true) throw new TypeError('invalid native Session selection acknowledgement')
      break
    case 'session/select-permission':
      if (data.changed !== true) throw new TypeError('invalid native permission selection acknowledgement')
      break
    case 'session/fork': {
      const parsed = z.strictObject({ sessionId: z.string().min(1).max(256) }).parse(data)
      return { sessionId: parsed.sessionId as SessionId }
    }
    case 'fleet/settings':
    case 'fleet/settings-update':
      return nativeFleetSettingsState(data)
    case 'subagents/list':
      return decodeSubagentCatalog(data)
    case 'subagents/prompt': {
      const parsed = z.strictObject({ messageId: z.string().min(1) }).parse(data)
      return { messageId: brandString<NativeSubagentMessageId>(parsed.messageId) }
    }
    case 'subagents/interruptByParent': {
      z.strictObject({ accepted: z.literal(true) }).parse(data)
      return { accepted: true }
    }
    case 'session/context-overview': return z.strictObject({ items: z.array(z.strictObject({
      sessionId: z.string().min(1), summary: nativeContextSummarySchema.optional(),
    })).max(NATIVE_CONTEXT_OVERVIEW_PAGE) }).parse(data).items.map(({ sessionId, summary }) => ({
      sessionId: sessionId as SessionId, ...summary === undefined ? {} : { summary },
    }))
    case 'session/context': return nativeContextSchema.parse(data)
    case 'session/context-detail': return nativeContextDetailSchema.parse(data)
    case 'session/history': {
      const afterSeq = data.afterSeq === undefined ? undefined : historyAfterSeq
      if (!Array.isArray(data.events) || typeof data.inheritedEventCount !== 'number'
        || !Number.isSafeInteger(data.inheritedEventCount) || data.inheritedEventCount < 0
        || data.afterSeq !== afterSeq
        || data.inheritedEventCount > (afterSeq ?? -1) + 1 + data.events.length) throw new TypeError('invalid native Session history')
      return { header: header(data.header), inheritedEventCount: data.inheritedEventCount,
        ...afterSeq === undefined ? {} : { afterSeq },
        ...addressedHistory ? { mode: z.enum(['one-shot', 'continuable']).parse(data.mode) } : {},
        events: data.events.map((value: unknown, index: number) => parseSessionEvent(value, index + (afterSeq ?? -1) + 1)) }
    }
    case 'session/start':
      if (typeof data.admissionId !== 'string' || data.admissionId.length === 0) throw new TypeError('invalid native Session admission')
      break
    case 'session/attach':
      if (data.admissionId !== null && (typeof data.admissionId !== 'string' || data.admissionId.length === 0)) {
        throw new TypeError('invalid native Session admission')
      }
      break
    case 'session/create':
      if (typeof data.sessionId !== 'string' || data.sessionId.length === 0) throw new TypeError('invalid native Session identity')
      break
    case 'session/archive':
      if (data.archived !== true) throw new TypeError('invalid native Session archive acknowledgement')
      return undefined
    case 'session/prompt':
    case 'session/await':
      if (typeof data.exitCode !== 'number' || !Number.isSafeInteger(data.exitCode)
        || data.answer !== undefined && typeof data.answer !== 'string') throw new TypeError('invalid native Session result')
      break
    case 'session/cancel':
      if (typeof data.cancelled !== 'boolean') throw new TypeError('invalid native Session cancellation')
      break
    case 'session/status':
      if (data.status !== 'idle' && data.status !== 'running' && data.status !== 'unknown') throw new TypeError('invalid native Session status')
      break
    default: throw new Error('unsupported native Session reply')
  }
  return data
}

function followFrame(value: unknown): NativeSessionFollowFrame {
  const data = fields(value)
  if (data.type === 'baseline' && typeof data.sessionId === 'string' && data.sessionId.length > 0
    && typeof data.fromSeq === 'number' && Number.isSafeInteger(data.fromSeq) && data.fromSeq >= -1
    && typeof data.throughSeq === 'number' && Number.isSafeInteger(data.throughSeq) && data.throughSeq >= data.fromSeq
    && Object.keys(data).length === 4) {
    return { type: 'baseline', sessionId: data.sessionId as SessionId, fromSeq: data.fromSeq, throughSeq: data.throughSeq }
  }
  if (data.type === 'submission-update' && (data.status === 'accepted' || data.status === 'rejected' || data.status === 'settled')
    && typeof data.requestId === 'string' && data.requestId.length > 0 && Object.keys(data).length === 3) {
    return { type: 'submission-update', status: data.status, requestId: brandSubmissionRequestId(data.requestId) }
  }
  if (data.type === 'title-updated' && Object.keys(data).length === 1) return { type: 'title-updated' }
  if (data.type === 'human' && Object.keys(data).length === 2) return { type: 'human', prompt: nativeWebHumanSchema.parse(data.prompt) as NativeWebHumanPrompt }
  if (data.type === 'human-removed' && typeof data.id === 'string' && data.id.length > 0 && Object.keys(data).length === 2) return { type: 'human-removed', id: data.id as NativeWebHumanId }
  if (data.type === 'event' && Object.keys(data).length === 2) {
    const event = fields(data.event)
    if (typeof event.seq !== 'number') throw new TypeError('native Session follow: event has no sequence')
    return { type: 'event', event: parseSessionEvent(event, event.seq) }
  }
  if (data.type === 'text' && typeof data.text === 'string' && Object.keys(data).length === 2) return { type: 'text', text: data.text }
  if ((data.type === 'text-start' || data.type === 'settled') && Object.keys(data).length === 1) return { type: data.type }
  throw new TypeError('native Session follow: invalid frame')
}

function submissionAcknowledgement(value: unknown): NativeSubmissionAcknowledgement {
  const data = fields(value)
  if (typeof data.requestId !== 'string' || data.requestId.length === 0
    || data.placement !== 'queued' && data.placement !== 'steering' || data.status !== 'accepted'
    || Object.keys(data).length !== 3) throw new TypeError('invalid native Session pending submission')
  return { requestId: brandSubmissionRequestId(data.requestId), placement: data.placement, status: 'accepted' }
}

function pendingSubmission(value: unknown): NativePendingSubmission {
  const data = fields(value)
  if (typeof data.requestId !== 'string' || data.requestId.length === 0
    || data.placement !== 'queued' && data.placement !== 'steering' || data.status !== 'accepted'
    || Object.keys(data).length !== 4) throw new TypeError('invalid native Session pending submission')
  const message = parseSessionEvent({ type: 'user/message', seq: 0, time: 0, data: data.message, surfaceOp: 'append' }, 0)
  if (message.type !== 'user/message' || message.data.id !== data.requestId) {
    throw new TypeError('native Session pending submission identity does not match its message')
  }
  return { requestId: brandSubmissionRequestId(data.requestId), placement: data.placement, status: 'accepted', message: message.data }
}

function submissionEditResult(value: unknown): NativeSubmissionEditResult {
  const data = fields(value)
  if (Object.keys(data).length !== 2 || typeof data.requestId !== 'string' || data.requestId.length === 0
    || data.outcome !== 'updated' && data.outcome !== 'stale') {
    throw new TypeError('invalid native Session submission edit result')
  }
  return { requestId: brandSubmissionRequestId(data.requestId), outcome: data.outcome }
}

function submissionPromotionResult(value: unknown): NativeSubmissionPromotionResult {
  const data = fields(value)
  if (Object.keys(data).length !== 2 || typeof data.requestId !== 'string' || data.requestId.length === 0
    || data.outcome !== 'promoted' && data.outcome !== 'stale' && data.outcome !== 'not-promotable') {
    throw new TypeError('invalid native Session submission promotion result')
  }
  return { requestId: brandSubmissionRequestId(data.requestId), outcome: data.outcome }
}

const AUTHORIZATION_HEARTBEAT_HEADER = 'X-RSH-Authorization-Heartbeat-Ms'
const authorizationIdleTimeoutSchema = z.number().int().min(1).max(2_147_483_647).default(60_000)

function ignoreCancelFailure(): void {
  /* Cancellation cleanup is best-effort after the caller has already left or the response was rejected. */
}

function resolveAuthorizationIdleTimeoutMs(value: unknown): number {
  const parsed = authorizationIdleTimeoutSchema.safeParse(value)
  if (!parsed.success) throw new TypeError('native Session Client: invalid authorization idle timeout')
  return parsed.data
}

function objectConfig(input: unknown): Record<string, unknown> {
  const data = fields(input)
  if (Object.keys(data).some(key => key !== 'maxFollowBufferChars' && key !== 'authorizationIdleTimeoutMs')
    || typeof data.maxFollowBufferChars !== 'number'
    || !Number.isSafeInteger(data.maxFollowBufferChars) || data.maxFollowBufferChars < 1) throw new TypeError('native Session Client: invalid follow parser capacity')
  resolveAuthorizationIdleTimeoutMs(data.authorizationIdleTimeoutMs)
  return data
}

/** Create a lifecycle Consumer without another transport or Session cache.
 * @param rpc - selected Connection's generic RPC caller.
 * @param config - explicit SSE parser capacity.
 * @param installationSignal - optional installation cancellation.
 * @returns typed Session operations; Host failures reject the call.
 */
export function createNativeSessionClient(
  rpc: ClientConnectionRpc, config: NativeSessionClientConfig, installationSignal?: AbortSignal,
): NativeSessionClient {
  const authorizationIdleTimeoutMs = resolveAuthorizationIdleTimeoutMs(config.authorizationIdleTimeoutMs)
  const admissions = new Map<SessionId, { readonly admissionId: NativeSessionAdmissionId }>()
  const shutdown = new AbortController()
  const lifetime = installationSignal === undefined ? shutdown.signal : AbortSignal.any([installationSignal, shutdown.signal])
  const pendingPrompts = new Set<Promise<unknown>>()
  const pendingFollows = new Set<Promise<void>>()
  const pendingListFollows = new Set<Promise<void>>()
  const pendingUploads = new Set<Promise<unknown>>()
  type SettingsEvent = z.infer<typeof settingsEventSchema>
  type SettingsSubscriber = {
    push(event: SettingsEvent): void
    fail(error: unknown): void
    finish(): void
  }
  type SettingsHub = {
    subscribers: Set<SettingsSubscriber>
    abort: AbortController
    done: boolean
  }
  let settingsHub: SettingsHub | undefined
  const pendingSettings = new Set<Promise<void>>()
  function runSettingsHub(
    owned: SettingsHub,
    responseOperation: NonNullable<ClientConnectionRpc['response']>,
  ): void {
    const accepted = AbortSignal.any([lifetime, owned.abort.signal])
    const task = (async () => {
      try {
        const response = await responseOperation('/api', 'native-session/settings-events', {}, accepted)
        if (accepted.aborted) {
          if (response.body !== null) await response.body.cancel()
          return
        }
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          throw new Error(`native settings events: invalid response HTTP ${response.status}`)
        }
        const body = response.body
        const reader = body.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
          .getReader()
        const cancelRead = (): void => { void reader.cancel() }
        accepted.addEventListener('abort', cancelRead, { once: true })
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const event = settingsEventSchema.parse(JSON.parse(value.data))
            for (const subscriber of owned.subscribers) subscriber.push(event)
          }
          for (const subscriber of owned.subscribers) subscriber.finish()
        } finally {
          accepted.removeEventListener('abort', cancelRead)
        }
      } catch (error: unknown) {
        if (!accepted.aborted) {
          for (const subscriber of owned.subscribers) subscriber.fail(error)
        }
      } finally {
        owned.done = true
        if (settingsHub === owned) settingsHub = undefined
      }
    })()
    pendingSettings.add(task)
    void task.finally(() => { pendingSettings.delete(task) })
  }
  function attachSettings(
    subscriber: SettingsSubscriber,
    responseOperation: NonNullable<ClientConnectionRpc['response']>,
  ): () => void {
    let owned = settingsHub
    if (owned === undefined) {
      owned = { subscribers: new Set(), abort: new AbortController(), done: false }
      settingsHub = owned
      owned.subscribers.add(subscriber)
      runSettingsHub(owned, responseOperation)
    } else {
      owned.subscribers.add(subscriber)
    }
    return () => {
      owned.subscribers.delete(subscriber)
      if (owned.subscribers.size === 0 && !owned.done) {
        owned.abort.abort()
        settingsHub = undefined
      }
    }
  }
  async function call<T>(endpoint: string, payload: object, signal?: AbortSignal, useLifetime = true): Promise<T> {
    const accepted = !useLifetime ? signal : signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
    const result = await rpc.call('/api', endpoint, payload, accepted)
    if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
    const history = endpoint === 'session/history' ? payload as { address?: unknown; afterSeq?: number } : undefined
    return decodeReply(endpoint, result.value, history?.address !== undefined, history?.afterSeq) as T
  }
  type TurnResult = { readonly exitCode: number; readonly answer?: string }
  function trackPrompt<T>(pending: Promise<T>): Promise<T> {
    pendingPrompts.add(pending)
    const settled = (): void => { pendingPrompts.delete(pending) }
    void pending.then(settled, settled)
    return pending
  }
  async function runTurn(
    sessionId: SessionId, admissionId: NativeSessionAdmissionId, signal: AbortSignal | undefined,
    observe: ((frame: NativeSessionFollowFrame) => void) | undefined,
    onFollowError: ((error: unknown) => void) | undefined, lastSeq: number, detach: AbortSignal | undefined,
  ): Promise<TurnResult> {
    const detachSignal = detach === undefined ? lifetime : AbortSignal.any([lifetime, detach])
    const owner = { admissionId }
    admissions.set(sessionId, owner)
    let cancellation: Promise<unknown> | undefined
    let turnSettled = false
    const wasTurnSettled = (): boolean => turnSettled
    let followFailure: unknown
    const following = new AbortController()
    const cancel = (): void => {
      following.abort(signal?.reason)
      if (!turnSettled) {
        cancellation ??= call('session/cancel', { sessionId, admissionId }, undefined, false)
        // Settlement reports cancellation failures after the original turn's response has drained.
        void cancellation.then(() => undefined, () => undefined)
      }
    }
    const detachFollow = (): void => { following.abort(detachSignal.reason) }
    signal?.addEventListener('abort', cancel, { once: true })
    detachSignal.addEventListener('abort', detachFollow, { once: true })
    if (signal?.aborted) cancel()
    if (detachSignal.aborted) detachFollow()
    let followComplete = false
    const isFollowComplete = (): boolean => followComplete
    let followWork: Promise<void> | undefined
    const responseOperation = rpc.response
    try {
      if (observe !== undefined && responseOperation !== undefined) {
        const activeFollow = (async () => {
          try {
            const response = await responseOperation('/api', 'native-session/follow', { sessionId, admissionId }, following.signal)
            if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
              throw new Error(`native Session follow: invalid response HTTP ${response.status}`)
            }
            let terminal = false
            let baseline: Extract<NativeSessionFollowFrame, { type: 'baseline' }> | undefined
            const events = response.body.pipeThrough(new TextDecoderStream())
              .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
            let nextSeq: number | undefined
            for await (const { data } of events) {
              const frame = followFrame(JSON.parse(data))
              if (terminal) throw new Error('native Session follow: output after settlement')
              if (baseline === undefined) {
                if (frame.type !== 'baseline' || frame.sessionId !== sessionId || frame.fromSeq !== lastSeq) {
                  throw new Error('native Session follow: first frame does not match the admitted Session cursor')
                }
                baseline = frame
                nextSeq = frame.fromSeq + 1
              } else if (frame.type === 'baseline') throw new Error('native Session follow: duplicate baseline')
              if (frame.type === 'event') {
                if (nextSeq === undefined || frame.event.seq !== nextSeq) throw new Error('native Session follow: event sequence gap')
                nextSeq = frame.event.seq + 1
              }
              if (frame.type === 'settled') {
                if (nextSeq === undefined || nextSeq - 1 < baseline.throughSeq) {
                  throw new Error('native Session follow: settled before baseline history completed')
                }
                terminal = true
              }
              observe(frame)
            }
            if (!terminal) throw new Error('native Session follow: EOF before settlement')
          } catch (error: unknown) {
            if (!wasTurnSettled() && !detachSignal.aborted && !signal?.aborted) {
              followFailure = error
              following.abort(error)
            }
            else {
              try { onFollowError?.(error) }
              catch (callbackError: unknown) { console.error('native Session follow error observer failed:', callbackError) }
            }
          }
        })().finally(() => { followComplete = true })
        followWork = activeFollow
        pendingFollows.add(activeFollow)
        void activeFollow.then(() => { pendingFollows.delete(activeFollow) })
      }

      const settlementWork = call<TurnResult>('session/await', { sessionId, admissionId }, detachSignal, false)
        .then((value) => { turnSettled = true; return { status: 'fulfilled' as const, value } },
          (reason: unknown) => {
            if (detachSignal.aborted) return { status: 'detached' as const, reason: detachSignal.reason as unknown }
            turnSettled = true
            return { status: 'rejected' as const, reason }
          })
      if (followWork !== undefined) {
        const first = await Promise.race([followWork.then(() => 'follow' as const), settlementWork.then(() => 'settlement' as const)])
        if (first === 'follow') await followWork
      }
      const settlement = await settlementWork
      if (isFollowComplete() && followWork !== undefined) await followWork
      if (settlement.status === 'detached') throw settlement.reason
      const controls = await Promise.allSettled(cancellation === undefined ? [] : [cancellation])
      const errors: unknown[] = [settlement, ...controls].flatMap(outcome => outcome.status === 'rejected'
        ? [outcome.reason as unknown] : [])
      if (followFailure !== undefined) errors.unshift(followFailure)
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) throw new AggregateError(errors, 'native Session settlement and cancellation failed')
      if (settlement.status === 'rejected') throw settlement.reason
      return settlement.value
    } finally {
      if (admissions.get(sessionId) === owner) admissions.delete(sessionId)
      signal?.removeEventListener('abort', cancel)
      if (followWork === undefined || isFollowComplete()) detachSignal.removeEventListener('abort', detachFollow)
      else void followWork.then(() => { detachSignal.removeEventListener('abort', detachFollow) })
    }
  }
  async function runPrompt(
    sessionId: SessionId, input: { readonly text: string; readonly images?: readonly NativeImageUpload[] }
      | { readonly content: readonly NativeSessionInputPart[] }, resume: boolean,
    signal?: AbortSignal, observe?: (frame: NativeSessionFollowFrame) => void,
    onFollowError?: (error: unknown) => void, lastSeq = -1, detach?: AbortSignal, onAccepted?: () => void,
  ): Promise<TurnResult> {
    const detachSignal = detach === undefined ? lifetime : AbortSignal.any([lifetime, detach])
    detachSignal.throwIfAborted()
    signal?.throwIfAborted()
    if (observe !== undefined && (!Number.isSafeInteger(lastSeq) || lastSeq < -1)) {
      throw new TypeError('native Session Client: invalid follow cursor')
    }
    if (observe !== undefined && rpc.response === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
    const { admissionId } = await call<{ admissionId: NativeSessionAdmissionId }>('session/start', { sessionId, resume,
      follow: observe !== undefined, ...observe === undefined ? {} : { lastSeq },
      ...'content' in input ? { content: input.content } : { text: input.text, ...input.images === undefined ? {} : { images: input.images } } },
    detachSignal, false)
    onAccepted?.()
    return runTurn(sessionId, admissionId, signal, observe, onFollowError, lastSeq, detach)
  }
  async function attach(
    sessionId: SessionId, lastSeq: number, observe: (frame: NativeSessionFollowFrame) => void,
    signal?: AbortSignal, onFollowError?: (error: unknown) => void, detach?: AbortSignal,
  ): Promise<TurnResult | undefined> {
    const detachSignal = detach === undefined ? lifetime : AbortSignal.any([lifetime, detach])
    detachSignal.throwIfAborted()
    if (!Number.isSafeInteger(lastSeq) || lastSeq < -1) throw new TypeError('native Session Client: invalid follow cursor')
    if (rpc.response === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
    const { admissionId } = await call<{ admissionId: NativeSessionAdmissionId | null }>(
      'session/attach', { sessionId, lastSeq }, detachSignal, false)
    if (admissionId === null) return undefined
    return runTurn(sessionId, admissionId, signal, observe, onFollowError, lastSeq, detach)
  }
  return {
    sessionFeedbackRecord: (request, signal) => call<SessionFeedbackRecordResult>('feedback/session-record', request, signal),
    messageFeedbackList: (request, signal) => call<MessageFeedbackListResult>('feedback/message-list', request, signal),
    messageFeedbackPut: (request, signal) => call<MessageFeedbackPutResult>('feedback/message-put', request, signal),
    messageFeedbackDelete: (request, signal) => call<MessageFeedbackDeleteResult>('feedback/message-delete', request, signal),
    agentPresetsList: signal => call('agent-presets/list', {}, signal),
    agentPresetRead: (id, signal) => call('agent-presets/read', { id }, signal),
    async agentPresetCopy(from, id, name, signal) {
      await call('agent-presets/copy', { from, id, ...(name === undefined ? {} : { name }) }, signal)
    },
    async agentPresetDelete(id, signal) { await call('agent-presets/delete', { id }, signal) },
    agentPresetsCanOpenDirectory: signal => call('agent-presets/can-open-directory', {}, signal),
    agentPresetOpenDirectory: (id, signal) => call('agent-presets/open-directory', { id }, signal),
    settingsDescribe: signal => call('settings/describe', {}, signal),
    async settingsOpenDocument(signal) {
      await call('settings/open-document', {}, signal)
      return { opened: true }
    },
    pluginInventoryList: signal => call('plugins/inventory', {}, signal),
    async modelCatalog(signal) {
      return (await call<NativeModelControls>('session/model-controls', {}, signal)).catalog
    },
    settingsMutate: (namespace, ops, expectedRevision, signal) =>
      call('settings/mutate', { ns: namespace, ops, expectedRevision }, signal),
    modelsListProviders: signal => call('models/providers', {}, signal),
    modelsListConfigurableProviders: signal => call('models/configurable-providers', {}, signal),
    modelsDiscover: (settingsNs, request, signal) => call('models/discover', { settingsNs, request }, signal),
    credentialsDescribe: (refs, signal) => call('credentials/describe', { refs }, signal),
    async credentialsSet(ref, value, signal) { await call('credentials/set', { ref, value }, signal) },
    async credentialsUnset(ref, signal) { await call('credentials/unset', { ref }, signal) },
    authorizationList: signal => call('authorization/list', {}, signal),
    accountsList: signal => call('accounts/list', {}, signal),
    accountsUsage: (key, signal) => call('accounts/usage', { key }, signal),
    deepseekApiBalance: signal => call('accounts/deepseek-api-balance', {}, signal),
    accountsBalance: (key, signal) => call('accounts/balance', { key }, signal),
    async accountsSignOut(key, signal) { await call('accounts/sign-out', { key }, signal) },
    authorizationBegin: (key, method, signal) => call('authorization/begin', { key, ...(method === undefined ? {} : { method }) }, signal),
    async *authorizationFrames(key, attemptId, signal) {
      const responseOperation = rpc.response
      if (responseOperation === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
      const accepted = AbortSignal.any([lifetime, signal])
      if (accepted.aborted) return
      const stop = new AbortController()
      const streamSignal = AbortSignal.any([accepted, stop.signal])
      let timedOut = false
      let awaitingRead = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let cancelReader: (() => Promise<void>) | undefined
      const isAborted = (): boolean => accepted.aborted
      const isTimedOut = (): boolean => timedOut
      const clear = (): void => {
        if (timer === undefined) return
        clearTimeout(timer)
        timer = undefined
      }
      const onAbort = (): void => {
        awaitingRead = false
        clear()
        stop.abort(accepted.reason)
        void cancelReader?.()
      }
      accepted.addEventListener('abort', onAbort, { once: true })
      try {
        const response = await responseOperation('/api', 'native-session/authorization', { key, attemptId }, streamSignal)
        if (isAborted()) {
          stop.abort(accepted.reason)
          if (response.body !== null) await response.body.cancel().catch(ignoreCancelFailure)
          return
        }
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          stop.abort()
          if (response.body !== null) await response.body.cancel().catch(ignoreCancelFailure)
          throw new Error(`native authorization frames: invalid response HTTP ${response.status}`)
        }
        const declared = response.headers.get(AUTHORIZATION_HEARTBEAT_HEADER)
        let heartbeatMs: number | undefined
        if (declared !== null) {
          if (!/^[1-9][0-9]*$/u.test(declared)) {
            stop.abort()
            await response.body.cancel().catch(ignoreCancelFailure)
            throw new Error('native authorization frames: invalid heartbeat header')
          }
          heartbeatMs = Number(declared)
          if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs >= authorizationIdleTimeoutMs) {
            stop.abort()
            await response.body.cancel().catch(ignoreCancelFailure)
            throw new Error('native authorization frames: heartbeat interval must be shorter than the idle timeout')
          }
        }
        const touch = (): void => {
          if (!awaitingRead || heartbeatMs === undefined) return
          clear()
          timer = setTimeout(() => {
            timer = undefined
            awaitingRead = false
            timedOut = true
            stop.abort(new Error('native authorization frames: idle timeout'))
            void cancelReader?.()
          }, authorizationIdleTimeoutMs)
        }
        const rawBody = heartbeatMs === undefined
          ? response.body
          : response.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
            transform(chunk, controller) {
              if (chunk.byteLength > 0) touch()
              controller.enqueue(chunk)
            },
          }))
        const reader = rawBody.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
          .getReader()
        cancelReader = () => reader.cancel().catch(ignoreCancelFailure)
        for (;;) {
          if (isAborted()) return
          awaitingRead = true
          touch()
          const { done, value } = await reader.read()
          awaitingRead = false
          clear()
          if (isAborted()) return
          if (isTimedOut()) throw new Error('native authorization frames: idle timeout')
          if (done) return
          const frame = authorizationFrameSchema.parse(JSON.parse(value.data)) as AuthorizationFrame
          yield frame
          if (frame.type === 'settled') return
        }
      } catch (error: unknown) {
        if (isAborted()) return
        if (isTimedOut()) throw new Error('native authorization frames: idle timeout')
        throw error
      } finally {
        awaitingRead = false
        clear()
        accepted.removeEventListener('abort', onAbort)
        stop.abort()
        await cancelReader?.()
      }
    },
    async *settingsEvents(signal) {
      const responseOperation = rpc.response
      if (responseOperation === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
      const accepted = AbortSignal.any([lifetime, signal])
      if (accepted.aborted) return
      const queue: SettingsEvent[] = []
      let waiter: (() => void) | undefined
      const status: { closed: boolean; failure?: Error } = { closed: false }
      const isAborted = (): boolean => accepted.aborted
      const wake = (): void => {
        const current = waiter
        waiter = undefined
        current?.()
      }
      const subscriber: SettingsSubscriber = {
        push(event) {
          queue.push(event)
          wake()
        },
        fail(error) {
          status.failure = error instanceof Error ? error : new Error(String(error))
          status.closed = true
          wake()
        },
        finish() {
          status.closed = true
          wake()
        },
      }
      const detach = attachSettings(subscriber, responseOperation)
      accepted.addEventListener('abort', () => { subscriber.finish() }, { once: true })
      try {
        while (true) {
          if (isAborted()) return
          const next = queue.shift()
          if (next !== undefined) {
            yield next
            continue
          }
          if (status.closed) {
            if (status.failure !== undefined) throw status.failure
            return
          }
          await new Promise<void>((resolve) => { waiter = resolve })
        }
      } finally {
        detach()
      }
    },
    async authorizationAnswer(key, attemptId, promptId, value, signal) {
      await call('authorization/answer', { key, attemptId, promptId, value }, signal)
    },
    async authorizationDecline(key, attemptId, promptId, signal) {
      await call('authorization/decline', { key, attemptId, promptId }, signal)
    },
    async authorizationCancel(key, attemptId, signal) {
      await call('authorization/cancel', { key, attemptId }, signal)
    },
    async image(sessionId, image, signal) {
      const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
      accepted.throwIfAborted()
      if (rpc.response === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
      const response = await rpc.response('/api', 'native-session/image', { sessionId, attachmentId: image.attachmentId }, accepted)
      if (!response.ok || response.headers.get('content-type') !== image.mediaType
        || response.headers.get('content-length') !== String(image.bytes)) throw new Error(`native Session image: invalid response HTTP ${response.status}`)
      const blob = await response.blob()
      accepted.throwIfAborted()
      if (blob.size !== image.bytes) throw new Error('native Session image: byte length mismatch')
      return blob
    },
    async close() {
      shutdown.abort(new Error('native Session Client disposed'))
      while (
        pendingPrompts.size > 0 || pendingFollows.size > 0 || pendingListFollows.size > 0
        || pendingUploads.size > 0 || pendingSettings.size > 0
      ) {
        await Promise.allSettled([
          ...pendingPrompts, ...pendingFollows, ...pendingListFollows, ...pendingUploads, ...pendingSettings,
        ])
      }
    },
    async answerHuman(sessionId, id, answer, signal) {
      const admissionId = admissions.get(sessionId)?.admissionId
      if (admissionId === undefined) throw new Error('native Session Client: human answer has no owned turn')
      await call('session/answer-human', { sessionId, admissionId, id, answer }, signal)
    },
    list: signal => call('session/list', {}, signal),
    async *follow(signal) {
      const responseOperation = rpc.response
      if (responseOperation === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
      const following = new AbortController()
      const accepted = AbortSignal.any([lifetime, signal, following.signal])
      const completed = Promise.withResolvers<void>()
      pendingListFollows.add(completed.promise)
      const finish = (): void => {
        following.abort()
        completed.resolve(undefined)
        pendingListFollows.delete(completed.promise)
      }
      accepted.addEventListener('abort', finish, { once: true })
      if (accepted.aborted) finish()
      try {
        const response = await responseOperation('/api', 'native-session/list-follow', {}, accepted)
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          throw new Error(`native Session list follow: invalid response HTTP ${response.status}`)
        }
        const frames = response.body.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
        for await (const { data } of frames) yield listFrame(JSON.parse(data))
      } catch (error: unknown) {
        if (!accepted.aborted) throw error
      } finally {
        accepted.removeEventListener('abort', finish)
        finish()
      }
    },
    search: (query, cursor, signal) => call('session/search', { query, ...(cursor === undefined ? {} : { cursor }) }, signal),
    async archive(sessionId, signal) { await call('session/archive', { sessionId }, signal) },
    async renameTitle(sessionId, title, signal) { await call('session/rename-title', { sessionId, title }, signal) },
    async refreshTitle(sessionId, signal) { await call('session/refresh-title', { sessionId }, signal) },
    modelControls: signal => call('session/model-controls', {}, signal),
    modeControls: (sessionId, signal) => call('session/mode-controls', { sessionId }, signal),
    selectPlanMode: (sessionId, active, signal) => call('session/select-plan-mode', { sessionId, active }, signal),
    permissionControls: (sessionId, signal) => call('session/permission-controls', { sessionId }, signal),
    async selectPermissionPreset(sessionId, preset, signal) {
      await call('session/select-permission', { sessionId, preset }, signal)
    },
    async selectModel(sessionId, request, signal) {
      await call('session/select-model', { sessionId, ...request }, signal)
    },
    async selectPreset({ id, ...request }, signal) {
      await call('session/select-preset', { sessionId: id, ...request }, signal)
    },
    executeCommand: (sessionId, line, signal) => call('session/command', { sessionId, line }, signal),
    commands: async (sessionId, signal) => (await call<{ readonly commands: readonly CommandDescriptor[] }>(
      'session/commands', { sessionId }, signal)).commands,
    fleetSettings: (sessionId, signal) => call('fleet/settings', sessionId === undefined ? {} : { sessionId }, signal),
    fleetSettingsUpdate(sessionId, settings, signal) {
      if (settings === null && sessionId === undefined) {
        throw new TypeError('native Session Client: Fleet defaults cannot be cleared')
      }
      return call('fleet/settings-update', {
        ...(sessionId === undefined ? {} : { sessionId }),
        settings: settings === null ? null : nativeFleetSettingsSchema.parse(settings),
      }, signal)
    },
    create: signal => call('session/create', {}, signal),
    history: (sessionId, signal, afterSeq) => call('session/history', {
      sessionId, ...afterSeq === undefined ? {} : { afterSeq },
    }, signal),
    contextInsights: (sessionId, signal, page) => call('session/context', { sessionId, ...page }, signal),
    contextOverview: (sessionIds, signal) => call('session/context-overview', { sessionIds }, signal),
    subagentContext: (address, signal, page) => call('session/context', { address: { kind: 'subagent', ...address }, ...page }, signal),
    subagentContextDetail: (address, request, signal) => call('session/context-detail', { address: { kind: 'subagent', ...address }, ...request }, signal),
    contextDetail: (sessionId, request, signal) => call('session/context-detail', { sessionId, ...request }, signal),
    fork: (sessionId, atSeq, signal) => call('session/fork', { sessionId, ...atSeq === undefined ? {} : { atSeq } }, signal),
    subagentsList: (parentSessionId, signal) => call('subagents/list', { parentSessionId }, signal),
    subagentPrompt: (request, signal) => call('subagents/prompt', request, signal),
    subagentInterrupt: (parentSessionId, childSessionId, signal) => call('subagents/interruptByParent', {
      parentSessionId, childSessionId, mode: 'continuable',
    }, signal),
    subagentHistory: (address, signal) => call('session/history', { address: { kind: 'subagent', ...address } }, signal),
    async *subagentFollow(address, lastSeq, signal) {
      const completed = Promise.withResolvers<void>()
      pendingFollows.add(completed.promise)
      try {
        const responseOperation = rpc.response
        if (responseOperation === undefined) throw new Error('native Session Client: selected carrier has no Fetch response operation')
        const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
        const response = await responseOperation('/api', 'native-session/subagent-follow', {
          parentSessionId: address.parentSessionId, childSessionId: address.childSessionId, mode: address.mode, lastSeq,
        }, accepted)
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          throw await nativeSubagentFollowError(response)
        }
        const frames = response.body.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
        try {
          for await (const { data } of frames) yield followFrame(JSON.parse(data))
        } catch (error: unknown) {
          if (!accepted.aborted) throw error
        }
      } finally {
        pendingFollows.delete(completed.promise)
        completed.resolve()
      }
    },
    uploadFile(sessionId, file, signal) {
      const uploading = (async () => {
        const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
        accepted.throwIfAborted()
        const query = new URLSearchParams({ sessionId })
        if (file.name !== undefined) query.set('name', file.name)
        const endpoint = `native-session/file-upload?${query.toString()}`
        const headers = { 'content-type': 'application/octet-stream' }
        const request: RequestInit & { duplex?: 'half' } = { method: 'POST', headers, body: file.data, signal: accepted,
          ...(file.data instanceof ReadableStream ? { duplex: 'half' as const } : {}) }
        const uploadFetch = (globalThis as NativeFileUploadGlobal).__RSH_FILE_UPLOAD__?.fetch
        let response: Response
        if (uploadFetch !== undefined) {
          response = await uploadFetch(resolveApiUrl(endpoint), request)
        } else {
          const responseOperation = rpc.response
          if (responseOperation === undefined) throw new Error('native Session Client: selected carrier has no streaming Fetch operation')
          response = await responseOperation('/api', endpoint, undefined, accepted, {
            method: 'POST', headers, body: file.data, ...(file.data instanceof ReadableStream ? { duplex: 'half' } : {}),
          })
        }
        if (!response.ok) throw new Error(`native Session file upload failed with HTTP ${String(response.status)}`)
        const envelope = fields(await response.json())
        if (envelope.ok === false) {
          const failure = fields(envelope.error)
          if (typeof failure.code !== 'string' || typeof failure.message !== 'string') {
            throw new TypeError('native Session file upload returned an invalid failure')
          }
          throw new NativeSessionRpcError(failure.code, failure.message,
            typeof failure.details === 'object' && failure.details !== null ? failure.details : {})
        }
        if (envelope.ok !== true) throw new TypeError('native Session file upload returned an invalid result')
        return decodeReply('session/file-upload', envelope.value) as NativeSessionFileReceipt
      })()
      pendingUploads.add(uploading)
      const settled = (): void => { pendingUploads.delete(uploading) }
      void uploading.then(settled, settled)
      return uploading
    },
    queue: (sessionId, prompt, requestId, signal) =>
      call('session/queue', { sessionId, prompt, requestId }, signal),
    steer: (sessionId, prompt, requestId, signal) =>
      call('session/steer', { sessionId, prompt, requestId }, signal),
    queueContent: (sessionId, content, requestId, signal) =>
      call('session/queue', { sessionId, content, requestId }, signal),
    steerContent: (sessionId, content, requestId, signal) =>
      call('session/steer', { sessionId, content, requestId }, signal),
    editSubmission: (sessionId, requestId, text, signal) =>
      call('session/submission/edit', { sessionId, requestId, text }, signal),
    promoteSubmission: (sessionId, requestId, signal) =>
      call('session/submission/promote', { sessionId, requestId }, signal),
    async dequeue(sessionId, requestId, signal) {
      await call('session/dequeue', { sessionId, requestId }, signal)
    },
    async submissions(sessionId, signal) {
      return call<NativeSubmissionsSnapshot>('session/submissions', { sessionId }, signal)
    },
    prompt(sessionId, text, resume, signal, observe, images, onFollowError, lastSeq, detach, onAccepted) {
      return trackPrompt(runPrompt(sessionId, { text, ...(images === undefined ? {} : { images }) }, resume,
        signal, observe, onFollowError, lastSeq, detach, onAccepted))
    },
    promptContent(sessionId, content, resume, signal, observe, onFollowError, lastSeq, detach, onAccepted) {
      return trackPrompt(runPrompt(sessionId, { content }, resume, signal, observe, onFollowError, lastSeq, detach,
        onAccepted))
    },
    attach(sessionId, lastSeq, observe, signal, onFollowError, detach) {
      return trackPrompt(attach(sessionId, lastSeq, observe, signal, onFollowError, detach))
    },
    cancel: (sessionId, signal) => call('session/cancel', { sessionId }, signal),
    status: (sessionId, signal) => call('session/status', { sessionId }, signal),
  }
}

function createNativeScheduleClient(rpc: ClientConnectionRpc, config: NativeSessionClientConfig,
  lifetime: AbortSignal): NativeScheduleClient {
  const request = async (endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown> => {
    const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
    const result = await rpc.call('/api', endpoint, payload, accepted)
    if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
    return result.value
  }
  const savedSchedule = z.strictObject({ id: z.string().min(1) })
  const scheduledRunSession = z.strictObject({ sessionId: z.string().min(1).transform(id => id as SessionId) })
  /**
   * Apply one change and return the resulting list.
   *
   * Every endpoint answers with the whole projected list, so the caller never
   * has to reconstruct Host state locally after a mutation.
   */
  const change = async (endpoint: string, id: string, signal: AbortSignal | undefined) => {
    const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
    const result = await rpc.call('/api', endpoint, { id }, accepted)
    if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
    if (!Array.isArray(result.value)) throw new TypeError(`invalid native schedules after ${endpoint}`)
    return result.value.map(scheduleJob)
  }
  return {
    manage: {
      options: async signal => scheduleOptionsSchema.parse(await request('schedules/options', {}, signal)),
      detail: async (id, signal) => scheduleDetailsSchema.parse(await request('schedules/detail', { id }, signal)),
      create: async (owner, draft, signal) => savedSchedule.parse(await request('schedules/create', { owner, draft }, signal)).id,
      edit: async (id, revision, draft, signal) => savedSchedule.parse(await request('schedules/edit', { id, revision, draft }, signal)).id,
      openRun: async (id, runId, signal) => scheduledRunSession.parse(await request('schedules/open-run', { id, runId }, signal)).sessionId,
    },
    async list(signal) {
      const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
      const result = await rpc.call('/api', 'schedules/list', {}, accepted)
      if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
      if (!Array.isArray(result.value)) throw new TypeError('invalid native schedules list')
      return result.value.map(scheduleJob)
    },
    pause: (id, signal) => change('schedules/pause', id, signal),
    resume: (id, signal) => change('schedules/resume', id, signal),
    delete: (id, signal) => change('schedules/delete', id, signal),
    async *follow(signal) {
      const accepted = AbortSignal.any([lifetime, signal])
      const responseOperation = rpc.response
      if (responseOperation === undefined) throw new Error('native schedule Client: selected carrier has no Fetch response operation')
      try {
        const response = await responseOperation('/api', 'schedules/follow', {}, accepted)
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          throw new Error(`native schedules follow: invalid response HTTP ${response.status}`)
        }
        const events = response.body.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
        for await (const { data } of events) yield scheduleFrame(JSON.parse(data))
        if (!accepted.aborted) throw new Error('native schedules follow: stream ended')
      } catch (error: unknown) {
        if (!accepted.aborted) throw error
      }
    },
  }
}

function createNativeSessionJobsClient(rpc: ClientConnectionRpc, config: NativeSessionClientConfig,
  lifetime: AbortSignal): NativeSessionJobsClient {
  return {
    async list(signal) {
      const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
      const result = await rpc.call('/api', 'session/jobs/list', {}, accepted)
      if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
      if (!Array.isArray(result.value)) throw new TypeError('invalid native session jobs list')
      return result.value.map(sessionJob)
    },
    async *follow(signal) {
      const accepted = AbortSignal.any([lifetime, signal])
      const responseOperation = rpc.response
      if (responseOperation === undefined) throw new Error('native session jobs Client: selected carrier has no Fetch response operation')
      try {
        const response = await responseOperation('/api', 'session/jobs/follow', {}, accepted)
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          throw new Error(`native session jobs follow: invalid response HTTP ${response.status}`)
        }
        const events = response.body.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
        for await (const { data } of events) yield sessionJobsFrame(JSON.parse(data))
        if (!accepted.aborted) throw new Error('native session jobs follow: stream ended')
      } catch (error: unknown) {
        if (!accepted.aborted) throw error
      }
    },
  }
}

function createNativeWorkspaceFilesClient(rpc: ClientConnectionRpc, config: NativeSessionClientConfig,
  lifetime: AbortSignal): NativeWorkspaceFilesClient {
  async function call<T>(endpoint: string, payload: object, signal?: AbortSignal): Promise<T> {
    const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
    const result = await rpc.call('/api', endpoint, payload, accepted)
    if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
    return decodeReply(endpoint, result.value) as T
  }
  return {
    list: (sessionId, path, signal) => call('session/files/list', { sessionId, path }, signal),
    stat: (sessionId, path, signal) => call('session/files/stat', { sessionId, path }, signal),
    read: (sessionId, path, range, signal) => call('session/files/read', { sessionId, path, range }, signal),
    readAll: (sessionId, path, signal) => call('session/files/read-all', { sessionId, path }, signal),
    readRelated: (sessionId, path, relativePath, signal) =>
      call('session/files/read-related', { sessionId, path, relativePath }, signal),
    async *follow(sessionId, signal) {
      const accepted = AbortSignal.any([lifetime, signal])
      const responseOperation = rpc.response
      if (responseOperation === undefined) throw new Error('native Workspace Files Client: selected carrier has no Fetch response operation')
      try {
        const response = await responseOperation('/api', 'native-session/files-follow', { sessionId }, accepted)
        if (!response.ok || response.body === null || response.headers.get('content-type') !== 'text/event-stream') {
          throw new Error(`native Workspace Files follow: invalid response HTTP ${response.status}`)
        }
        const frames = response.body.pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: config.maxFollowBufferChars, onError: 'terminate' }))
        for await (const { data } of frames) yield workspaceFileWatchFrameSchema.parse(JSON.parse(data))
        if (!accepted.aborted) throw new Error('native Workspace Files follow: stream ended')
      } catch (error: unknown) {
        if (!accepted.aborted) throw error
      }
    },
  }
}

/** Native `@`-mention search Client; shares the Connection Provider's transport. */
function createNativeFileReferencesClient(rpc: ClientConnectionRpc, lifetime: AbortSignal): NativeFileReferencesClient {
  return {
    async search(sessionId, query, signal) {
      const accepted = signal === undefined ? lifetime : AbortSignal.any([lifetime, signal])
      const result = await rpc.call('/api', 'session/files/search', { sessionId, query }, accepted)
      if (!result.ok) throw new NativeSessionRpcError(result.error.code, result.error.message, result.error.details)
      return fileReferenceSearchReplySchema.parse(result.value).candidates
    },
  }
}

/** Native browser installation that shares the Connection Provider's owned transport. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-client-native-session', targets: ['client'],
  requires: ['clientConnection'], provides: ['clientNativeSession', 'clientNativeSchedule', 'clientNativeWorkspace', 'clientNativeDirectoryPicker',
    'clientNativeWorkspaceFiles', 'clientNativeSessionJobs', 'clientNativeFileReferences', 'clientNativeSourceControl'],
  resolve(input) {
    const fields = objectConfig(input)
    const config: NativeSessionClientConfig = {
      maxFollowBufferChars: fields.maxFollowBufferChars as number,
      authorizationIdleTimeoutMs: resolveAuthorizationIdleTimeoutMs(fields.authorizationIdleTimeoutMs),
    }
    return (context) => {
      const rpc = context.require('clientConnection').rpc
      const client = createNativeSessionClient(rpc, config, context.signal)
      const schedules = createNativeScheduleClient(rpc, config, context.signal)
      const sessionJobs = createNativeSessionJobsClient(rpc, config, context.signal)
      const workspaceFiles = createNativeWorkspaceFilesClient(rpc, config, context.signal)
      const fileReferences = createNativeFileReferencesClient(rpc, context.signal)
      const clients = createNativeWorkspaceClients(rpc, config.maxFollowBufferChars, context.signal)
      context.own(() => client.close())
      context.own(() => clients.workspace.close())
      context.provide('clientNativeSession', client)
      context.provide('clientNativeSchedule', schedules)
      context.provide('clientNativeSessionJobs', sessionJobs)
      context.provide('clientNativeWorkspaceFiles', workspaceFiles)
      context.provide('clientNativeSourceControl', createNativeSourceControlClient(rpc, context.signal))
      context.provide('clientNativeFileReferences', fileReferences)
      context.provide('clientNativeWorkspace', clients.workspace)
      context.provide('clientNativeDirectoryPicker', clients.directoryPicker)
    }
  },
}
