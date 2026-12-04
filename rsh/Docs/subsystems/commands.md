# Human Commands

English | [中文](commands.zh.md)

The human-command registry service from [`dsh-commands`](../../Modules/Official/interaction/commands). Interactive adapters use it to discover and directly execute plugin-owned commands for an exact agent without creating a model message. The [command Agent Note](../../../.agents/notes/implemented/feature/2026-07-19-plugin-command-registration.md) owns dispatch and lifecycle rationale; the [package README](../../Modules/Official/interaction/commands/README.md) owns composition and limitations.

Source: [registry](../../Modules/Official/interaction/commands/src/native.ts), [shared declarations](../../Modules/Official/interaction/commands/src/facts.ts), and [parser](../../Modules/Official/interaction/commands/src/parse.ts).

## Input metadata

The service exposes one optional unstructured-input descriptor: a hint plus an attachment-acceptance flag. Command availability follows plugin composition: every adapter consuming the registry sees every effective definition.

```ts type-equiv
/** Immutable metadata for a command's optional unstructured input. */
interface CommandInputDescriptor {
  /** Placeholder shown before the user supplies free-form input. */
  readonly hint: string
  /**
   * Whether composer attachments may accompany an invocation. Absent or
   * false = the executor rejects an invocation carrying attachments and capable
   * composers refuse the submission before dispatch. A declaring command's
   * handler receives the admitted durable blocks and owns every further
   * grammar decision, including rejecting sub-commands that cannot use them.
   */
  readonly attachments?: boolean
}
```

## Definition

`NativeCommandDefinition` is the plugin-authored registration. The registry validates and freezes a detached effective definition.

```ts type-equiv
/** Scoped command definition; the handler never implicitly sends input to a model. */
interface NativeCommandDefinition extends CommandDescriptor {
  readonly recordInput?: boolean
  /**
   * Run one directly admitted human command.
   * @param invocation - exact owner and durable invocation identity.
   * @returns direct UI outcome, after domain effects finish.
   */
  handler(invocation: NativeCommandInvocation): Promise<CommandResult> | CommandResult
}
```

## Invocation and result

The adapter owns cancellation and passes the exact target agent. `rawInput` begins immediately after the parsed name and retains the adapter-delivered separator and suffix. Results are direct UI outcomes, not tool results or session events.

```ts type-equiv
/** Handler input admitted only through the Program's explicit human command entry. */
interface NativeCommandInvocation {
  readonly commandId: CommandId
  readonly agent: NativeAgent
  readonly owner: NativeActiveSessionOwner
  readonly rawInput: string
  /** Blocks already admitted by the Program's selected attachment service. */
  readonly attachments: readonly (ImageBlock | FileBlock)[]
  readonly signal: AbortSignal
}
```

```ts type-equiv
/** Expected command outcome rendered directly by the dispatching UI. */
type CommandResult =
  | {
    readonly kind: 'success'
    readonly text?: string
    /** Earlier authoritative domain event that owns a richer presentation. */
    readonly sourceEventSeq?: SessionSeq
  }
  | { readonly kind: 'error'; readonly text: string }
```

`sourceEventSeq` is optional and success-only. When present, it names an earlier non-command event in the receiving session log; `command/done` persists the same reference so a client can combine the command lifecycle with that domain projection without parsing `text` or relying on adjacent rows.

## Discovery and parsing views

Adapters receive handler-free immutable descriptors after scope resolution. `parseCommand()` returns `ParsedCommand` before registry resolution; syntax-valid input can still name an unavailable command.

```ts type-equiv
/** Handler-free immutable command view returned to UI adapters. */
interface CommandDescriptor {
  /** Stable plugin-owned identity; absent for definitions without identity-based client behavior. */
  readonly definitionId?: CommandDefinitionId
  /** Lowercase command name without the leading slash. */
  readonly name: string
  /** Human-readable summary used in discovery UI. */
  readonly description: string
  /** Optional free-form input hint advertised to capable clients. */
  readonly input?: CommandInputDescriptor
}
```

```ts type-equiv
/** Syntactically valid slash command before registry resolution. */
interface ParsedCommand {
  /** Lowercase command name without the leading slash. */
  readonly name: string
  /** Exact text following the command name. */
  readonly rawInput: string
}
```

## Session records

Dispatch persists `command/run` before the handler starts and writes the paired `command/done` after settlement. The diagnostic installer checks duplicate identifiers, outcomes without a pending run, and references that do not name an earlier domain event. A process interruption may leave a run without an outcome. Such prefixes remain readable.
