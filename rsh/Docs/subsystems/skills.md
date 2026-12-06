# Skills

English | [中文](skills.zh.md)

The Native `skills` service merges local, bundled, and runtime Skill contributions. [dsh-skill](../../Modules/Official/skill/skill/README.md) owns the registry, [dsh-skill-filesystem](../../Modules/Official/skill/skill-filesystem/README.md) scans local roots, and [dsh-tool-skill](../../Modules/Official/skill/tool-skill/README.md) records the session catalog and registers the model-facing loader.

See the [Native registry](../../Modules/Official/skill/skill/src/native.ts), [filesystem provider](../../Modules/Official/skill/skill-filesystem/src/native.ts), and [Skill tool](../../Modules/Official/skill/tool-skill/src/native.ts).

## Provider registry

`skills` combines local, embedded, remote, or other providers. Registration is synchronous; remote initialization and discovery belong in awaited `list()`. Provider objects, options, and candidates are borrowed readonly, while semantic fields are validated.

Reads include registrations visible from the selected Agent scope and its ancestors. A nearer layer wins duplicate names. Rank and registration order resolve duplicates within a layer. Completed discovery caches are keyed by scope and working directory.

Within one layer, duplicate names resolve by rank, provider order, then local order; summaries sort by name. A rejected `list()` is logged and omitted from an incomplete observation, while an explicit incomplete observation contributes usable candidates without making the result cacheable; malformed candidates fail fast. Each provider factory receives a registration-scoped control whose `invalidate()` clears completed catalogs only while that exact registration remains active and whose signal aborts on failed registration or disposal. An in-flight discovery retries once when its provider generation changes; a second change returns the latest candidates incomplete and uncached. Provider and runtime mutations emit the unfiltered `skills/change` invalidation event; it carries no diff, so consumers refetch `snapshot()` with their own lookup options.

An array returned by `SkillProvider.list()` is complete-discovery shorthand. `SkillProviderObservation` lets a provider expose candidates that remain directly loadable while reporting that the observation is not authoritative.

```ts type-equiv
/** Provider candidates plus whether the current discovery is authoritative. */
interface SkillProviderObservation {
  /** Candidates available from the current provider discovery. */
  readonly candidates: readonly SkillCandidate[]
  /** Whether discovery completed and these candidates may be cached. */
  readonly complete: boolean
}
```

```ts type-equiv
/** Provider interface for one source of skills, such as local directories or a remote registry. */
interface SkillProvider {
  /** Unique provider name in the registry. */
  readonly name: string
  /**
   * Discover candidates on demand. Registration is synchronous; defer asynchronous initialization,
   * authentication, and discovery until this method is awaited by the registry.
   * Stop promptly when `options.signal` is aborted. Returning an array asserts that discovery is
   * complete; return an observation with `complete: false` whenever a required source could not be
   * fully read.
   * @param options - lookup options; `cwd` selects workspace-sensitive skills and `signal` cancels work.
   * @returns candidates or an explicit completeness observation.
   */
  readonly list: (
    options: SkillLookupOptions,
  ) => Promise<
    readonly SkillCandidate[] | SkillProviderObservation
  >
  /** Load the winning candidate's full definition on demand.
   * @param candidate - the winning candidate originally returned by this provider.
   * @param options - lookup options.
   * @returns the full skill body, or `undefined` if it is no longer loadable.
   */
  readonly get: (candidate: SkillCandidate, options: SkillLookupOptions) => Promise<SkillDefinition | undefined>
}
```

```ts type-equiv
/** Registration-scoped lifecycle and invalidation capability borrowed by one provider. */
interface SkillProviderControl {
  /** Aborts if registration fails or when the exact provider registration is disposed. */
  readonly signal: AbortSignal
  /** Invalidates completed catalogs only while the exact registration remains active. */
  readonly invalidate: () => void
}
```

## Native host service

`dsh-skill` provides a Native Host service under the `skills` key. Native providers and runtime contributions register against a `NativeScope`; reads select an Agent scope and include entries visible from its ancestry. `NativeSkillLookupOptions` adds that required scope to the shared cwd and cancellation options. Removing a provider aborts its registration signal and drains its outstanding calls.

```ts type-equiv
/** Lookup context for one dynamic Agent scope. */
interface NativeSkillLookupOptions extends SkillLookupOptions {
  /** Agent scope whose local and ancestor skills are visible. */
  readonly scope: NativeScope
}
```

```ts type-equiv
/** Native skill catalog and provider registration service. */
interface NativeSkills {
  /**
   * Register one provider in a Native scope.
   * @param scope - registration scope within this Provider realm.
   * @param create - provider factory receiving its exact lifecycle and invalidation control.
   * @returns exact idempotent removal that aborts and drains this registration's provider work.
   */
  registerProvider(scope: NativeScope, create: (control: SkillProviderControl) => SkillProvider): () => Promise<void>
  /**
   * Register an in-memory skill in a Native scope.
   * @param scope - registration scope within this Provider realm.
   * @param skill - skill definition; omitted invocation permits both callers and an omitted provider becomes runtime.
   * @returns exact idempotent removal of this skill.
   */
  register(scope: NativeScope, skill: SkillRegistration): () => Promise<void>
  /**
   * List sorted invocation-neutral summaries from the selected scope ancestry.
   * @param options - dynamic scope, optional workspace root, and cancellation.
   * @returns the current winning summaries.
   */
  list(options: NativeSkillLookupOptions): Promise<SkillSummary[]>
  /**
   * Observe the winning catalog and whether every provider completed against a stable registry revision.
   * @param options - dynamic scope, optional workspace root, and cancellation.
   * @returns the current summaries and completeness state.
   */
  snapshot(options: NativeSkillLookupOptions): Promise<SkillCatalogSnapshot>
  /**
   * Load the winning definition for one skill name.
   * @param name - kebab-case skill name.
   * @param options - dynamic scope, optional workspace root, and cancellation.
   * @returns the full definition, or `undefined` when no provider owns the name.
   */
  get(name: string, options: NativeSkillLookupOptions): Promise<SkillDefinition | undefined>
  /** Close provider admission and drain outstanding list and get operations. @returns completion of registry disposal. */
  dispose(): Promise<void>
}
```

`dsh-tool-skill` supplies `skillInvocations` for manual Native Skill routing. The consumer accepts a lookup only when the caller supplies its exact selected `requestContexts` registry, the consumer installation scope contains the selected Agent scope, and the consumer's exact request-context registration remains the nearest visible winner before and after Skill resolution; an aborted lookup rejects.

```ts type-equiv
/** Lookup request from a Program that can route a manual invocation. */
interface NativeSkillInvocationOptions {
  /** Dynamic Agent scope whose winning Skill body is requested. */
  readonly scope: NativeScope
  /** Session working directory used by the Skill provider. */
  readonly cwd?: string | undefined
  /** Program and request cancellation. */
  readonly signal: AbortSignal
  /** Exact request-context registry captured by the selected Program. */
  readonly requestContexts: NativeRequestContexts
}
```

```ts type-equiv
/** Native capability supplied by the installed manual Skill consumer. */
interface NativeSkillInvocations {
  /**
   * Check whether the installed manual consumer can load and durably prepare this user-invocable Skill.
   * @param name - exact Skill name from the slash command.
   * @param options - selected Agent scope, Session cwd, cancellation, and Program request-context registry.
   * @returns whether the live consumer and exact durable provider can consume this invocation.
   */
  canInvoke(name: string, options: NativeSkillInvocationOptions): Promise<boolean>
}
```

## Local discovery priority

The shipped local provider scans roots in rank order:

| Rank | Source | Root |
|---|---|---|
| 100 | `project-rsh` | `<projectRoot>/.rsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | `custom` | `Config.customSkillDirs` |
| 400 | `user-rsh` | `<rshHome>/skills` |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 600 | `bundled` | `Config.bundledSkillDir` when configured |

The project root is the nearest ancestor containing `.git`, or the current working directory when none exists. The selected filesystem handles workspace discovery and reads. The user RSH root skips its `.system` child. Deployments can expose packaged Skills through a configured bundle root or dedicated provider.

The shipped creation preset adds a second filesystem provider on the `creation` scope with `includeDefaultRoots: false`. Profile expansion sets its `bundledSkillDir` to `presets/creation/skills` inside the installed `@redspark/rsh-agent-presets` package. The standard scope does not include that provider.

`dsh-skill-badge` registers one immutable bundled candidate at `BUNDLED_SKILL_RANK` and exposes its asset directory through `resourceBase`. A Native profile can disable or omit its installation row.

Chokidar watches existing roots for direct bundle/flat-entry additions and removals plus direct skill-entry changes. A missing root is followed one absent path segment at a time from its nearest existing ancestor until Chokidar can attach. Resource files below a bundle are not catalog changes. Model-facing `write` and `edit` observations synchronously invalidate the provider when their target is catalog-relevant, while the host watcher covers IDE, Git, shell, and external-process mutations. Watcher failures make the current observation incomplete without hiding readable candidates from direct loads; project-scoped watchers use a configured bounded LRU.

## Skill identity

Skill names are kebab-case (`^[a-z0-9]+(?:-[a-z0-9]+)*$`). The source label is prompt-visible metadata, not precedence on its own. The local provider accepts directory bundles (`<name>/SKILL.md`) and flat Markdown files (`<name>.md`). Nested recursive `**/SKILL.md` discovery is not supported.

```ts type-equiv
/** Origin bucket for a skill contribution. */
type SkillSource = 'project-rsh' | 'project-agents' | 'runtime' | 'user-rsh' | 'user-agents' | 'custom' | 'bundled' | (string & {})
```

## Summaries, candidates, and complete definitions

`SkillSummary` is the registry's invocation-neutral summary shape. Consumers choose which entries and fields to render; the model session catalog uses only model-invocable `name` and `description`, never the body or absolute file path. `SkillInvocationPolicy` normalizes the two independent invocation controls into positive booleans, and every resolved summary, candidate, and definition carries it without turning arbitrary frontmatter into the domain model.

```ts type-equiv
/** Invocation controls shared by skill discovery consumers. */
interface SkillInvocationPolicy {
  /** Whether model-facing catalogs and loaders include this skill. */
  readonly modelInvocable: boolean
  /** Whether human-facing command catalogs and loaders include this skill. */
  readonly userInvocable: boolean
}
```

```ts type-equiv
/** Invocation-neutral skill metadata returned by a registry lookup. */
interface SkillSummary {
  /** Absolute instruction file path when supplied by the provider; absent for virtual skills. */
  readonly path?: string
  /** Kebab-case identifier used to address the skill. */
  readonly name: string
  /** Short routing description shown by discovery consumers. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Resolved model and user invocation controls. */
  readonly invocation: SkillInvocationPolicy
  /** Discovery source that produced this winning skill. */
  readonly source: SkillSource
  /** Provider that owns this skill body. */
  readonly provider: string
  /** Provider-specific base for relative resources. */
  readonly resourceBase?: SkillResourceBase
}
```

`skills.list()` preserves all four policy combinations. `isModelInvocable(skill)` and `isUserInvocable(skill)` read the corresponding required field. A model-only skill sets `{ modelInvocable: true, userInvocable: false }`, a user-only skill sets `{ modelInvocable: false, userInvocable: true }`, and setting both fields to `false` keeps the skill available only through trusted `skills.get()` callers. The local provider reads the exact kebab-case frontmatter keys `disable-model-invocation` and `user-invocable`, defaults omitted fields to `true`, and projects every parsed skill into this normalized policy.

`SkillCatalogSnapshot` distinguishes authoritative absence from transient provider failure or a catalog that kept changing during discovery. `skills` contains the sorted invocation-neutral summaries collected in that observation; `complete` is true only when every registered provider completed without a concurrent catalog revision. Incomplete snapshots are not cached, allowing each consumer to retain its last-good filtered catalog and retry.

```ts type-equiv
/** One catalog observation plus whether discovery completed within a stable catalog revision. */
interface SkillCatalogSnapshot {
  /** Sorted invocation-neutral summaries collected in this observation. */
  readonly skills: SkillSummary[]
  /** Whether every registered provider completed without a concurrent catalog revision. */
  readonly complete: boolean
}
```

`SkillCandidate` is the provider-to-registry shape. `locator` is opaque provider state; the registry only stores it and gives it back to the winning provider's `get()`.

```ts type-equiv
/** Provider catalog entry used by a registry to merge and later load skills. */
interface SkillCandidate extends SkillSummary {
  /** Lower ranks win duplicate skill names before provider registration order is considered. */
  readonly rank: number
  /** Opaque provider-owned handle passed back to `provider.get()`. */
  readonly locator: unknown
  /** Parsed optional metadata object from provider-specific skill frontmatter. */
  readonly metadata?: Readonly<Record<string, unknown>>
}
```

`SkillDefinition` is the complete parsed result returned by `skills.get()` and used by the `skill` tool. `resourceBase` tells the tool how to render relative-resource guidance for local, URL, or provider-managed skills.

```ts type-equiv
/** Optional provider-specific base used by loaded skill bodies to resolve relative resources. */
type SkillResourceBase =
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'opaque'; readonly description: string }
```

```ts type-equiv
/** Complete parsed skill definition, including the body loaded from a candidate. */
interface SkillDefinition extends SkillSummary {
  /** Markdown instruction body after any provider-specific metadata removal. */
  readonly content: string
  /** Parsed optional metadata object from frontmatter. */
  readonly metadata?: Readonly<Record<string, unknown>>
}
```

Runtime skill inputs may omit invocation controls and the provider label. The registry resolves both defaults once, then uses the same complete definition shape and first-wins collection order as providers. The returned disposer removes the contribution and invalidates discovery caches.

```ts type-equiv
/** Runtime skill contribution accepted by a registry. */
type SkillRegistration = Omit<SkillDefinition, 'invocation' | 'provider'> & {
  /** Invocation controls; omission permits both model and user surfaces. */
  readonly invocation?: SkillInvocationPolicy
  /** Provider label; omission uses the registry-owned runtime provider. */
  readonly provider?: string
}
```

## Lookup and configuration

Callers provide an Agent scope, working directory, and optional cancellation through `NativeSkillLookupOptions`. Discovery and loading use the same working directory and honor caller cancellation and provider removal. Cache hits still check cancellation.

Full definitions are not cached by the registry. Each `get()` calls the winning provider with the selected candidate, so the local provider rereads the current body. A definition whose name no longer matches that candidate is rejected and invalidates the exact provider for rediscovery.

```ts type-equiv
/** Caller context used for cwd-sensitive and abortable provider work. */
interface SkillLookupOptions {
  /** Workspace selector for the current lookup. */
  readonly cwd?: string | undefined
  /** Abort discovery or loading work for the current caller. */
  readonly signal?: AbortSignal | undefined
}
```

The registry keeps up to 128 completed catalogs by default. Set `collectCacheMaxEntries` to a positive integer to change this bound. The [filesystem provider](../../Modules/Official/skill/skill-filesystem/README.md) owns root and watch settings, and the [tool package](../../Modules/Official/skill/tool-skill/README.md) configures the description length.

## Session catalog and tool contract

`dsh-tool-skill` writes a durable user-role `<system-reminder>` on the first complete non-empty observation where the `skill` tool is visible. The catalog contains sorted names and normalized, XML-escaped descriptions.

The request-context provider checks the exact captured tool registration and compares the entries with the latest applicable `skill-catalog` message. A change appends a complete replacement. An empty replacement retires exposed entries, and an incomplete observation preserves the previous view.

The model-facing `skill({ name })` tool validates the kebab-case name, finds the summary in the invocation-neutral catalog, rejects it before loading unless `isModelInvocable` permits access, then rereads the complete definition for the calling agent cwd and rechecks the policy before returning content. It reports an unresolved skill as unknown or no longer available and returns a tool result containing `<skill_content name="...">`, `<skill_resources>`, and `<skill_instructions>`. `resourceBase` resolves explicitly referenced scripts, references, and assets only as needed; the loaded result does not enumerate a skill directory. Body-only edits therefore change later tool calls without producing catalog messages or rewriting earlier tool results.

<a id="automatic-archify-invocation"></a>

## Automatic Archify invocation

[`@redspark/rsh-archify`](../../Modules/Official/skill/archify/README.md) uses this message source for instructions selected from a direct user request to deliver a diagram.

```ts type-equiv
/** Durable source for one host-selected Archify instruction injection. */
interface ArchifyAutoInvocationSource {
  readonly kind: 'archify-auto-invocation'
  /** The Skill body is injected as model instructions. */
  readonly form: 'instructions'
  /** The exact deterministic route that selected Archify. */
  readonly reason: 'diagram-delivery-request'
}
```

## Browser Session catalog

`SkillListRequest` addresses one Session by `sessionId`; `SkillListValue` returns the user-invocable entries with name, description, optional usage guidance, and model-invocation availability. `SessionSkillCatalog` reads the Session cwd and recorded preset without activating an Agent. A live Agent may supply its scoped registry, while a cold Session uses the preset's standing scope.
