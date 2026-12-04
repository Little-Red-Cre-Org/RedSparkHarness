# Agent Note: Native Web transport and Typert retirement

Status: implemented

English | [中文](2026-12-03-native-web-transport-and-typert-retirement.zh.md)

## Problem

The Web and Desktop assemblies select the Native Connection and renderer. The Cordis browser adapters and Typert compiler pass kept a second package and artifact graph alive after the shipped profiles stopped mounting it.

## Decision

Publish the Native Host, browser Connection and renderer entries. The renderer owns observable slot state and React mounting. An installation owns deferred slot registrations as Native effects, so cancellation closes admission before asynchronous cleanup. Web and Desktop share the Host registry while owning separate physical carriers.

The build consumes TypeScript outputs directly. Only Native Program profiles install runtime services. The dependency constraints reject retired framework references in manifests, npm aliases, and the resolved lockfile.

The web tool catalog reads the search and fetch schemas from the Native tool registry. Shipped profiles record each DeepSeek search request before dispatch. The same Native composition exercises HTTP retrieval, tool deadlines, and spilling oversized results.

Native replay reads historical request and Session fixtures through the model provider. Scheduler and webhook registration use the selected Program’s root execution authority. The Workspace Provider owns the same v2 domain and can register its cache check with the Native invariant registry.

The Native skill registry resolves skills in the selected Agent scope. The filesystem provider discovers and reads workspace files through the selected filesystem. Request-context providers record catalog replacements and manual invocation messages. Skill and Archify replays cover automatic routing, manual invocation, and cold Session recovery.

The model-facing terminal tools register directly in the Native tool registry. The Native terminal registry checks session ownership, and background sends publish output to the Native Jobs Provider.

The Native PTY backend uses the Session append guard to retain its allocation-time sandbox mode. Confirmed cleanup releases the guard. Real Bash tests cover persistent state and mutation attempts while a terminal is opening or in use.

The terminal registry preserves the original cancellation reason and reports backend rollback failures during Agent release. Persistent Bash and PowerShell read exit status through the Native terminal registry and release the prior PTY after command cancellation or tool removal.

The Native hook protocol registers a Session append guard for observed invocations and results. Headless announces the opening Session before preparing request context, and the Codex bridge consumes each Session's hook guidance after durable acceptance. The Claude Code bridge observes the child owner’s attach and detach and delivers startup context in the child’s first accepted request. It also observes remote child notifications without acquiring a remote writer.

The OpenTelemetry Provider serializes durable feedback prefixes by Session and applies scoped redaction before SDK handoff. Its process disable switches skip transport setup. A stalled collector reaches the SDK shutdown deadline and reports a warning without failing Host teardown.

The Native tool registry awaits result observers after the owning writer accepts the result. The delivery tool records declarations from successful accepted calls, including PTC and external broker calls. The Native editor uses the selected filesystem and observation policy for all four commands. Its SDK replay covers create, view, and unique replacement.

The Native todo tool and Client fold share the released todo event. The diagnostic companion checks attached Session owners without imposing the current parallel-work setting on historical lists.

The Native compaction service, Basic Provider, result pruner and `/compact` command share the released Session events. The diagnostic replays inherited transactions, recognizes orphan starts retired by `session/end-seed` and validates new writes through the selected Session owner.

Native guard policies own cooperative tool deadlines and repeat-call notices. A Session search uses the same deadline signal to authorize workspace ancestry and returns only after the in-flight authorization settles.

The Bash and PowerShell command tools, local and confined Providers, and managed environment use Native installation services. Background commands require both the selected Jobs registry and its matching controls. The subprocess Provider retains each process until it settles, including when a shell installation is replaced.

Permission presets record the selection and changed sandbox and approval values in one Session batch. The `/permission` command and Web controls use the same checks. Stored preset identifiers remain readable when the current configuration no longer offers a preset.

File completion uses the exact active Agent and Session to locate the working directory. Conversation statistics and the turn outline register as projection definitions and retain their checkpoint schemas.

The Native Program owns the durability barriers for model dispatch, top-level tool dispatch and turn settlement. Interrupted Sessions recover from stored requests and tool intent.

Native Web serves Session ZIP files through its authenticated download route. Preflight reads the root log. The browser GET streams descendants and attachments as needed.

The Session query tools derive workspace authority from the exact caller Session. The tool catalog reads the schemas from the Native registry.

The Native SQLite Provider composes exact reads with the ranked index and retains cursor generation and source-change checks. Compatibility Loader fixtures use exact queries without an index.

The Native exact reader uses one selection path for raw event traces and validated observation leases. Detached observations retain immutable events and check persistence revisions before reuse. Published Session histories keep their format and interrupted turns close in memory.

The Native question tool sends the exact executing Agent and Session to the selected answerer. Message feedback rechecks the active Session writer after durable preflight. A provider request can retry a rejected feedback suffix, and later requests send only events beyond the accepted watermark.

DeepSeek request extensions share one scoped Native registry. Package metadata comes from selected installations. The Session-log contributor validates the exact active owner and flushes the accepted watermark before consuming the response stream.

The Native token meter supplies the replay estimator to compaction and registers usage, pressure, and breakdown folds when the Session projection registry is selected. Metering reads released logs with the same fold and pricing rules.

Native spill storage owns accepted writes and its startup sweep until release. The policy bounds the final tool text and the durable program-dispatch copy. A program receives its complete result while the Session writer waits for the durable copy.

The Native PTC preset selects tool presentation through its standing composition and registers the code transport in that scope. The separate Cordis preset installer is retired.

The Native instruction Provider preserves the durable baseline and accepts filesystem observations after result acceptance. A touch accepted while an earlier preparation reads files is retained for the next request. An aborted preparation returns its captured touches for retry.

Native Session titles retain the same persisted event, eligibility rules, normalized titles and client projection. Diagnostics validate citations against the accepted prefix, including human messages earlier in the same append batch.

Claude Code registers a Native external driver for the selected provider scope. The official Agent SDK tests use the managed Native subprocess owner and retain readiness, cancellation, failure diagnostics and workspace read coverage.

The MCP client reserves its server namespace in the Native tool scope until the connection and accepted calls finish closing. The registry enforces the advertised numeric and array-count bounds. Images enter durable storage after the recorded Session route confirms image input. The memory examples load through Native JSON overlays.

The Native DeepSeek Provider validates the proposed route, model catalog, and policy settings before installation replacement. Each stream reads its credential at request time and prepares request extensions under the existing Session owner.

The Native job controls read, wait on, and cancel work under the exact Agent owner. The tool catalog reads the registered schemas. The Cordis job registry and control installer are retired. Loader fixtures keep foreground one-shot and continuable delegation. Native profiles keep Agent-owned background jobs.

The pi-ai Native Provider publishes its catalog, sign-in flows, and model stream together. External settings edits use the same profile checks as managed writes. A failed edit leaves the accepted routes and retry policies active. Comment-only YAML continues to load as an empty settings document.

The Native authorization Provider publishes the exact attempt id at settlement. A diagnostics listener checks that the released key no longer belongs to that attempt.

The Native credential definition and file backend remain the sources of credential identities and storage. The Provider captures the launch environment during installation, so admitted writes can drain under the file lock during shutdown.

The Native settings file Provider preserves untouched sections and YAML comments under the existing writer lock. It reconciles the document at watcher readiness and drains admitted work on shutdown.

## Alternatives considered

**Retain the Typert generator in the package build.** A documentation reader needs the type graph for remaining Cordis services and events. Runtime codec and Remote export generation retain packages and CI preparation that serve no shipped application.

**Keep the Cordis browser adapter to exercise registration lifetime.** Native resource-owner tests exercise registration disposal and cancellation directly. Built Web and Desktop tests exercise the application wiring.

## Consequences

The [Web transport](../../../../rsh/Docs/api-gateway.md) is the current public interface. Clients using the supported profiles keep the existing request and Session formats. The [Typert Gateway decision](2026-08-02-typert-remote-method-calls.md) records the retired protocol.

The Native user question registry and plan-mode plugin own human review and accepted-step selection. Plan-mode reopening restores the latest durable boolean and rejects malformed persisted mode values. Application transports retain their existing question and answer protocol.

The terminal Goal command dispatches through the Native command registry. The exact active owner accepts objective attachments for the next turn after the Goal mutation commits. The model-facing Goal tools read the exact live Session’s open turn. They authorize direct human operations and permit terminal reports from the exact admitted autonomous round.

The Native Goal service and round driver check existing events and restore durable state. Append validation receives earlier candidates in the same batch, so it can check Goal creation and the first round together. A rejected batch publishes no events.

Shipped presets register persona prefixes and suffixes directly in the Native prompt registry. Scope shadowing, strict variable interpolation, complete prompts and runtime-context suppression follow the installation lifetime.

The Native model executor resolves retries from the selected provider. It persists the schedule before waiting and the start event before the next request. Local HTTP tests cover refused connections, interrupted streams, empty responses, timeouts and exhausted retry budgets.

The Native Host owns settings registration, resolution, and persistence. Retained Loader fixtures read preset and default route configuration directly from their installation entries. Web edits update revisioned namespaces, with external file changes and accepted notifications governed by the owner lifecycle.

The attachment API and local Provider use Native installation scopes for image admission, verbatim file storage, and model-request variants. Filesystem search dispatches through the Native tool registry, which scopes schemas and guidance. Capped results retain the existing formatted spill references.

The Native command service persists paired run and outcome events for the exact Agent and root Session. Optional diagnostics validate resident logs and prospective batches, accept interrupted runs, and reject duplicate completions.

Session-local Schedule uses the exact Native root owner for tool admission, timer delivery, and writer flushes. Its optional projection and append diagnostics both validate only the owned suffix after the inherited event count. Checkpoint version 2 and Schedule event version 1 remain readable.

Native file tools require the scoped observation policy for guarded mutations. The local and sandboxed Providers retain atomic commits, target revalidation, and cancellation during shutdown. The Native Host owns Provider admission and teardown.

Native process sandboxing owns runner selection and grant cleanup. Filesystem and process Consumers read the same explicit Session sandbox-mode fold. Approval records keep their original event names and Native Programs write their configured approval decisions through the sole Session writer.

The Native Workflow and Ralph tools use the selected Workflow Provider. The parent records the run start before accepting member notices, including synchronous callbacks during Provider admission. Optional Session diagnostics validate resident prefixes and prospective records, including batches, and accept interrupted runs.

The CLI runs Native profiles. ACP, SDK and Codex subprocesses use the selected Native adapters. The local subprocess Provider owns command, terminal and connection lifetimes. Process-exit tests inspect managed ranges in real child processes.

The Native Program owns active Session lifecycle and appends through the selected JSONL writer. The JSONL backend retains generation migration, crash recovery, and dual write leases. The Subagent protocol reads released catalog events while Native discovery follows persisted Session lineage and descriptors.

Resident turn admission uses the accepted event prefix owned by its exclusive writer. Each successful flush extends that prefix. Cold admission still validates the stored history. Release checks verify the two Native CLI closures and the exact CLI version installed by the SDK consumer.
