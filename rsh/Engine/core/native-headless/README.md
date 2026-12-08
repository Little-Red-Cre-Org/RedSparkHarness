---
description: "Native Session execution for explicit filesystem and durable Session profiles."
kind: "package-reference"
---

# @redspark/rsh-native-headless

English | [中文](README.zh.md)

## Summary

`dsh-native-headless` supplies one application to a native `dsh --profile` composition. It sends a user prompt to a selected model, executes workspace-confined UTF-8 file reads and writes, optionally runs TypeScript in a profile-selected worker runtime, records model-visible messages and tool results in a Session log, and settles its writer before returning. A native profile must install filesystem, observation-policy, Session-persistence, model, model-execution, and Agent Providers. A new or recorded Rust Session uses `native/<platform>-<arch>/turn-control.node` and records required-on-read `native-turn/executor`. A missing payload refuses before input is admitted. A Session that already ran without that fact stays on the TypeScript loop.

## Table of Contents

- [Configuration](#configuration)
- [Dev Note](#dev-note)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Configuration

Delegated invocations retain the selected sandbox policy and cannot expand permissions through approvals. Required approval requests record asked and decided facts with policy never and outcome rejected; root requests still use the selected approval answerer. Interrupted transient children repair their turn through the existing owner so accepted-event observers and the durable log receive the same cancellation closers.

Continuation observations expose immutable deployment defaults in the exact authorizing workspace. Module Providers reconstruct durable child route and composition independently of those per-activation budgets; the Program retains residency, pending input and the only writer.

The optional `agentInstructions` Provider prepares workspace instructions before each admitted model request. The application records its returned context as `user/message` before dispatch; stored source facts govern resume reconciliation and accepted filesystem results govern nested discovery.

The optional `requestContexts` service prepares model-facing messages for the exact active Session owner. Headless emits `session/starting` before preparing opening request context, so providers can include the announced Session’s startup guidance. Each step prepares agent instructions, time/tmux context, and request contexts before synchronous admission checks; accepted contributions are appended as `user/message` through the same writer before the request header and context. Headless persists the step once before committing providers or starting the model. Provider visibility uses the tool registrations captured for that turn's model catalog and PTC bindings. A visible provider without an exact active owner fails before inbox input is consumed; rejected or canceled preparation consumes no input and commits no context.

The optional `tmuxContext` Provider prepares the agent's tmux location on the first step of a turn. After preparation, the application checks cancellation and appends any returned message through its sole Session writer before deriving the model request. Committed tmux messages seed the Provider from the loaded Session prefix and update it after each committed event, so an unchanged location remains suppressed after cold restore.

The `./native` entry requires an absolute existing directory in `cwd`, nonempty `provider`, `model`, and `systemPrompt` strings, and an optional positive `maxSteps` (default `4`). Unknown fields fail profile activation. The application accepts a prompt, `--preset <id>` before a fresh prompt, or `--resume <session-id> [prompt]`; each invocation admits one root input through the same Agent execution owner. `--preset` selects that standing preset for the new Session and does not change the saved default. `--resume` rejects `--preset`. Resume refuses a changed workspace or system prompt rather than silently sending history from another profile. A stored prompt continues when it matches the current render, or the exact former root `tools:sdk` render after that section is scoped to its installer; every other difference still fails. Its fixed schema exposes `read_file` and `write_file`; an installed `codeRuntime` adds `run_code`, which accepts `{ "program": string }` and records the runtime's bounded JSON result as its tool outcome. A program failure becomes a `NativeCodeRuntimeError` tool result with a `CODE_RUNTIME_*` error code. Optional `tools` and `promptSections` services add reversible schemas and system text, optional `sandboxPolicy` supplies the current Session policy to fixed writes and `run_code`, and optional `approval` applies its policy before `write_file` or a protected contribution runs. The process-sandbox Provider confines code using that Session policy under `read-only` or `workspace-write` and rejects `danger-full-access`; when the policy restricts the Session, builtin and PTC code Consumers reject non-process Providers. Root and captured-external `read_file` can read exact immutable file references still present in the current Session through its selected attachment Provider; other paths outside `cwd` and every outside write fail with `FS_SANDBOX_DENIED`.

Every `execution/policy` record is required-on-read; a Session cannot be executed by a consumer that does not enforce it. Headless applies its `maxSteps` to each accepted turn and treats optional `maxTokens` as a hard output-token ceiling. Before dispatch, it checks the final selected and prepared generation, so model-selection controls and Provider defaults cannot widen the ceiling. A `session-owner` approval record states a requirement, not proof: on restore, the Program must issue a fresh process-local capability bound to the exact live Agent and Session, or execution fails before model work.

The optional allowedTools list filters builtin and registry schemas in each request and rejects calls outside that list. Prompt sections receive detached names from that same emitted schema snapshot; the assembled system prompt is persisted by the existing Session writer and checked on resume and fork. Resume and fork run that check after the bound `promptToolPreparation` installer applies the admission's tool visibility, and before closers, fork creation, or `session/root-origin` are written. A rejected check removes a registration created for that attempt. Headless puts that port on `rootExecution` and, when its own plugin is installed, also provides `promptToolPreparation`. The task scheduler binds the visible port.

The application flushes the Session JSONL log after each model-visible input, assistant response, and tool outcome. With `timeContext`, it appends the returned source-attributed clock message before deriving each model request. With `approval`, it durably appends `native-approval/asked` before invoking answerers, then durably appends the matching `native-approval/decided` before executing an allowed operation; an un-aborted non-grant becomes an `APPROVAL_*` result error. Cancellation preserves the borrowed signal reason after the decision audit flush; audit or cleanup failures remain errors. Each Session uses one child-scope native Agent derived from its identity. Turns run inside its explicit initiator boundary, and the Program releases the identity after its accepted work drains. On interruption it records partial assistant output, durably records tool bodies that already finished, in call order, and repairs only calls whose outcome is still unknown before closing the turn. The model Provider must supply the native `model` service and the streaming protocol from `dsh-llm`.

Ordinary root approvals can remember an exact operation scope through the existing approval service. Headless reads accepted grants through the sole continuation writer, matches the original Session plus tool, frozen parameters, resolved target and cwd, and flushes every decision before tool entry. Fixed `write_file` resolves once before approval and executes that same target. Cold restore of the same Session can reuse the grant; forked or copied history cannot. Deny and exact-owner policies retain precedence, while delegated execution and sandbox escalation cannot create remembered grants.

Before each dispatch, the existing Session writer records the prepared model generation's declared capacity in `request/context`. Route or capacity changes replace that recorded context; missing capacity removes the prior value. No separate catalog lookup or Session format generation is introduced.

The [model-execution Provider](../native-model-execution/README.md) assembles and records each streamed assistant event. The application retains turn and tool ownership.

The application consumes `NativeSessionPersistenceOperations` from `dsh-session-persistence/native`; JSONL is one replaceable Provider. Each turn owns only its selected Session handle and awaits its durability and close. The application does not close or instantiate the persistence service. Changing Provider type ownership does not change model input or logged events.

Accepted-event observers run after the writer flushes; a throwing observer is reported and does not fail persistence or prevent later observers from receiving the event.

Registered tools use the registry's model transport selection and exact Agent scope. Tool-owned events append through the same Session writer; concurrent append callbacks serialize persistence. The application accepts the final result, including presentation metadata, before awaiting result observers, then appends sourced additional messages before another model request. After each recorded tool result, including fixed tools and failures, it asks the registry's settlement policies for contexts and appends them before the tool's own messages. A successful tool conclusion ends the turn only after every call in the current batch settles. Cancellation prevents a removed contribution's late successful result from being accepted. After a PTC sub-call starts, Headless persists its `tool/ptc-dispatch` settlement even when cancellation has begun; PTC starts, new work, and other event writes still require an active signal.

The validated `builtinTools` boolean defaults to `true`. A scope allow list hides a builtin whose name it does not include. Setting it to `false` removes both fixed file schemas and the built-in `{program}` code tool, and dispatches only registry contributions. An opt-in PTC profile selects this value explicitly so its registry-owned `run_code` is the sole transport. Prompt sections receive the exact requesting Agent scope before their rendered text enters the persisted system message.

A delegated child keeps direct, builtin, and program tool names in separate grants. Headless exposes and dispatches a builtin only when its exact name remains in that child's builtin grant and the child's resolved `builtinTools` selection is enabled; a Registry-only contribution with a builtin name stays on the Registry path. Captured external tools use detached schema and program snapshots. After the broker durably accepts a tool result and settlement, Headless reads referenced image bytes through its captured attachments Provider; disposal waits for accepted tool bodies and image reads to finish.

Read-only mode keeps eligible Registry tools available to ordinary model requests under their Registry and execution policies. Delegated direct-tool names remain limited to `read_file`, and program bindings retain their separate grant.

`sessionExecution` routes child turns and continuations through the same executor. `activeSessions` publishes the exact current Agent, Session and writer; Consumers retain that owner to keep a root resident, or append through idle maintenance without starting a model turn. `executeSessionOperation` admits `shared-read` work behind other idle reads instead of refusing with `native-agent: Agent is busy`; the default remains exclusive. After asynchronous model and instruction preparation, the Program runs admission commit checks, then synchronously removes exact selected inbox inputs and appends the step and model-visible input events; stale inputs are canceled alone and other pending messages remain queued. Resume and forks retain historical preset selection; preset removal cancels and drains its exact leases. An `AbortError` counts as expected cancellation only when its `cause` is the exact reason of an aborted signal; execution and cleanup failures remain errors.

The active owner edits a pending message by replacing its complete content with text blocks while retaining id, source and position. It promotes a queued message through one durable `agent/inbox/moved` event. When asynchronous instruction or context preparation observes a changed eligible snapshot, Headless keeps those inputs pending and repeats input-dependent preparation before the synchronous claim check.

The Program lists continuation candidates from its selected persistence corpus. It limits paths to the initiating Session's workspace, preserves each physical parent link, and requires delegation depth to increase while traversing. Each inspection returns the immediate physical parent's depth; the subagent consumer checks stored logical depth before opening or sending to that child. An unreadable intermediate yields a diagnostic for its candidate without hiding healthy sibling paths. The existing Agent registry supplies resident status without loading a cold child.

`rootExecution` exposes branded immutable routes, maintenance, execution, [exact root cancellation](../native-session-execution/README.md#execution-ownership), settlement, closed-turn forks, staged file receipts and optional recoverable deletion. Staged uploads use the selected attachment Provider; the Host resolves them into durable FileBlocks only for the exact attached root owner. Model requests project those logged blocks to `projectFilesToText` handles using the Provider's file path converted to the selected filesystem's execution-world path; initial and rebuilt requests use the same projection. Exact active root owners also provide the Program-bound turn interruption described in [Session execution ownership](../native-session-execution/README.md#execution-ownership). Dynamic `workspaceRoutes` requires an explicit positive `maxRoutes` and nonempty absolute `allowedRoots`; selection validates the existing Workspace directory against the same filesystem. `trusted: true` bypasses `allowedRoots`, while protected system directories remain forbidden. The selected sandbox policy resolves its workspace root from each Session `cwd`, so Workspace routes keep writes inside their own directories. Workspace records and global archive ids use the shared v2 storage domain. Route release retires idle Agents with no live Session owner and preserves their durable logs; active work and pending admissions still block withdrawal. While a route retires, callers cannot resolve or select it; failed retirement keeps it selected and selectable again. Deletion never cancels a task to delete its log. Application disposal attempts every execution and retained epoch close, waits for all of them, and aggregates failures after identity and preset cleanup. A root-notice wake rejected with the same object as that execution's disposal reason is expected cancellation and is omitted from cleanup failures. Every other rejection, including a different `{ kind: 'disposed' }` object, still fails disposal with `native-headless: Agent cleanup failed`.

One-shot teardown attempts writer closure even when an active-owner observer rejects, preserving execution and cleanup failures together. Agent admission owns borrowed preset leases before lifecycle announcement; failed or cancelled announcement releases them. Resident children persist that selected preset in their creation header and validate restored facts before module preparation.

With `modelSelection` selected, root steps capture durable intent before header construction. The executor resolves actual Provider defaults and dispatch together; their controls supply the persisted header and the model request. Route changes add a persisted model-change notice; delegated invocations keep their explicit configuration.

An explicit `createNativeHeadlessApplication` authority can supply a live `defaultModelSelection` callback for root routes. With `modelSelection` selected, a durable `model/selection` event wins; otherwise the latest Session request header supplies the provider/model route, and the callback supplies that route only when history has none. Prior resolved request controls do not become explicit model-selection controls; other controls follow the current request and prepared Provider defaults. Delegated invocations keep their explicit configuration. See [model selection](../../llm/native-model-selection/README.md) for its precedence.

For external Responses capture, Headless binds the current admitted model step to the operation. It reuses that prepared Provider generation when the requested provider and model match; a changed route is prepared once from its selected provider, model, reasoning effort and parent `maxTokens` ceiling. Nested capture receives the exact generation selected for its outer external operation, not a later active model step.

Root `prepareMessage` takes priority over `message`. Preparation runs under the existing execution owner after effective next-model selection and before inbox admission. It returns identified input without access to the Session writer; rejection or cancellation admits no user input.

Root cancellation closes and drains an already retained epoch even when the initial turn fails or the settlement signal is already aborted. Execution and epoch-cleanup failures are reported together; the original execution failure remains observable.

<a id="durability-checkpoints"></a>

### Durability checkpoints

The Native Program flushes the complete request before model dispatch, `tool/call` before top-level tool dispatch, and the final Session events before reporting turn settlement. A failed write blocks the affected model request or tool call. After interruption, recovery closes incomplete steps and turns and records a dispatched tool without a result as outcome unknown. A resident Session uses the exclusive writer’s accepted events to admit its next turn.

## Dev Note

No invariant companion is published: the application has no independent in-process observation of its own state. Session persistence and filesystem Providers retain their own validation.

Continuation input to a busy recipient uses its actual active owner as soon as that owner attaches. A queued idle fallback and live inbox admission claim the message once; selecting the live owner cancels and drains the still-queued fallback. Admission failures preserve their original causes.

For owner-only tool approval, the Program supplies a capability for the exact live Agent and Session. Headless persists the request and its decision and refuses when the capability is missing or the Session policy rejects.

## Model Experience

### System prompt

#### What the model sees

The model receives the configured `systemPrompt` followed by registered prompt sections before the user message. A visible complete section replaces that base prompt. A visible runtime-context suppressor omits the system-prompt snapshot. When the snapshot is included, its approval sentence uses the latest `approval/policy` event on that Session, or the installed approval policy when the Session has none.

##### Profile prompt

```markdown
<configured systemPrompt>
```

#### Token effect

System text is sent on each step, and retained messages add request tokens on later steps and resume.

#### KV Cache effect

An unchanged prompt prefix can reuse a provider cache; a changed configuration or prompt section changes it from its first differing token.

### Tool operations

#### What the model sees

The model receives fixed `read_file` and `write_file` schemas, `run_code` when `codeRuntime` is installed, plus the mode-selected schemas in the optional `tools` registry. File content, bounded code results, fixed-tool errors, and registered-tool results become one tool-result message before the next request.

#### Token effect

Schemas are sent on each step and tool results remain in later-step and resumed requests.

#### KV Cache effect

Adding, removing, or changing an operation schema changes the request prefix from its first differing token.

### Time context

#### What the model sees

When `timeContext` is installed and its refresh interval is due, the application appends one source-attributed user message with the current time, the open turn's browser-zone policy, and elapsed time before sending the request.

#### Token effect

The reading is retained in later-step and resumed requests until compaction shadows it; a positive refresh interval reduces how often new readings are appended.

#### KV Cache effect

The reading is appended after existing history and does not change the reusable prefix before it.

## Known Limitations and Deferred Work

- Fixed file tools, `run_code`, and registered tools run serially. This package does not implement the SDK protocol or Web UI; the native SDK and Web compositions provide those interfaces.
- Native model Providers and broader capability adapters live in separate packages.
- This composition imports the Cordis-free `./native` Session and persistence entries and creates no Cordis Context. Their packages retain Cordis adapters for compatibility, with Cordis as an optional peer dependency.

Other native Programs reuse resolveNativeHeadlessConfig and createNativeHeadlessApplication without providing another application launcher. Programs with mandatory Session ownership pass the selected execution and active ownership services explicitly; a Program that requires Workspace routes also passes its Workspace registry. A caller whose Context requires `attachments` passes that service explicitly; otherwise the factory reads the optional service from its Context.
