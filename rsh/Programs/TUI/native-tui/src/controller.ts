/** Terminal conversation admission, cancellation and durable observation without Ink resources. */
import type { NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import { SessionId } from '@redspark/rsh-session/native'
import type { UserMessage } from '@redspark/rsh-llm/native'
import type { SessionEvent } from '@redspark/rsh-session/types'
import type { TerminalInteraction, TerminalState } from './presentation.ts'
import { resolveNativeTuiArgs, type Config } from './config.ts'
import { terminalCopy } from './locale.ts'
import type { TerminalModelOperations, TerminalModelState } from './models.ts'
import type { NativeModelSelectionRequest } from '@redspark/rsh-native-model-selection/types'
import { applyModelSelectionProjection, type ModelSelectionProjectionState } from '@redspark/rsh-native-model-execution/model-selection'
import { UserQuestionError } from '@redspark/rsh-user-questions/native'
import { TerminalHumanInteraction, type TerminalHumanPrompt } from './human.ts'
import type { TerminalPresetOperations, TerminalPresetState } from './presets.ts'
import type { NativeAgentPresetSelectionRequest } from '@redspark/rsh-agent-presets/selection'
import type { CommandDescriptor, CommandExecution } from '@redspark/rsh-commands/native'

/** Human command operations routed through the selected root Session owner. */
export interface TerminalCommandOperations {
  /**
   * @param id - selected Session.
   * @param signal - command-list cancellation.
   * @returns visible command metadata.
   */
  list(id: SessionId, signal: AbortSignal): Promise<readonly CommandDescriptor[]>
  /**
   * @param id - selected Session.
   * @param line - exact human input.
   * @param signal - command cancellation.
   * @returns settled result when a command matches.
   */
  dispatch(id: SessionId, line: string, signal: AbortSignal): Promise<CommandExecution | undefined>
}

/** Installed Native manual-skill Consumer used only after command lookup misses. */
export interface TerminalSkillInvocationOperations {
  /**
   * Check manual invocation availability.
   * @param name - slash command Skill.
   * @param id - selected Session.
   * @param signal - lookup cancellation.
   * @returns current manual-consumer availability.
   */
  canInvoke(name: string, id: SessionId, signal: AbortSignal): Promise<boolean>
}

/** Internal operations backed by one selected native executor and persistence authority. */
export interface TerminalExecution {
  readonly models?: TerminalModelOperations | undefined
  readonly presets?: TerminalPresetOperations | undefined
  readonly commands?: TerminalCommandOperations | undefined
  readonly skillInvocations?: TerminalSkillInvocationOperations | undefined
  /** @param signal - browser cancellation. @returns stored Session identities in this workspace. */
  sessions(signal: AbortSignal): Promise<readonly SessionId[]>
  readonly turn: NativeHeadlessApplication['executeRootTurn']
  /**
   * @param id - exact Session identity.
   * @param resume - open existing history instead of creating a Session.
   * @param signal - accepted operation cancellation.
   * @returns completion after the executor releases maintenance ownership.
   */
  open(id: SessionId, resume: boolean, signal: AbortSignal): Promise<void>
  /**
   * @param id - exact existing Session identity.
   * @param signal - accepted read cancellation.
   * @returns detached durable events from the selected authority.
   */
  history(id: SessionId, signal: AbortSignal): Promise<readonly SessionEvent[]>
}

const completedAssistantEvents = new Set(['assistant/message', 'assistant/attempt'])

interface QueuedMessage { readonly kind: 'message'; readonly message: UserMessage }
interface PendingSkillRoute {
  readonly kind: 'skill-route'
  readonly ready: Promise<UserMessage | undefined>
  readonly resolve: (message: UserMessage | undefined) => void
}
type QueuedInput = QueuedMessage | PendingSkillRoute

/** The terminal owns input admission and observations; the selected executor owns every durable write. */
export class TerminalController implements TerminalInteraction {
  /** Pending presentation owner; Providers retain the Agent and Session audit authority. */
  readonly human: TerminalHumanInteraction
  private readonly shutdown = new AbortController()
  private readonly queue: QueuedInput[] = []
  private readonly listeners = new Set<() => void>()
  private readonly commandDrains = new Set<Promise<void>>()
  private readonly skillLookups = new Set<AbortController>()
  private readonly routeDrains = new Set<Promise<void>>()
  private selectedId: SessionId
  private state: TerminalState = { events: [], chunks: [], busy: false, queued: 0 }
  private active: AbortController | undefined
  private draining: Promise<void> | undefined
  private cancelling: Promise<void> | undefined
  private closing: Promise<void> | undefined
  private closed = false
  private maintenance = false
  private modelProjection: ModelSelectionProjectionState = { lastUsed: null, pending: null }
  private lifetime: AbortSignal
  private failure: Error | undefined
  private finish!: () => void
  private readonly done = new Promise<void>((resolve) => { this.finish = resolve })
  private skillLookupEpoch = 0

  /**
   * @param execution - selected executor operations and history observation.
   * @param ownerSignal - native installation cancellation.
   * @param config - resolved terminal settings.
   * @param id - explicit fresh Session identity.
   */
  constructor(private readonly execution: TerminalExecution, private readonly ownerSignal: AbortSignal,
    protected readonly config: Config, id: SessionId) {
    this.selectedId = id
    this.lifetime = AbortSignal.any([ownerSignal, this.shutdown.signal])
    this.human = new TerminalHumanInteraction(config.maxPendingHumanRequests, terminalCopy(config.locale),
      (human) => {
        if (human !== undefined) this.cancelSkillLookups(new Error(terminalCopy(config.locale).modelBusy))
        if (human !== undefined && this.maintenance) this.active?.abort(new Error(terminalCopy(config.locale).modelBusy))
        this.publish({ human })
      })
  }

  /** @returns the current immutable renderer observation. */
  snapshot(): TerminalState { return this.state }

  /**
   * @param id - existing active Session identity supplied by an answerer authority.
   * @returns whether the open terminal owns this selected Session presentation.
   */
  ownsSession(id: SessionId): boolean { return !this.closed && !this.ownerSignal.aborted && id === this.selectedId }

  /**
   * @param value - human response for the currently displayed request.
   * @param expected - exact renderer observation; stale answers refuse.
   */
  answerHuman(value: string, expected: TerminalHumanPrompt): void { this.human.answer(value, expected) }

  /**
   * @param listener - renderer state notification.
   * @returns disposal withdrawing only this renderer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(update: Partial<TerminalState>): void {
    this.state = { ...this.state, ...update, queued: this.queue.length }
    for (const listener of this.listeners) {
      try { listener() } catch (error: unknown) { console.error('native-tui: renderer notification failed', error) }
    }
  }

  /** Admit one input to this terminal's bounded queue.
   * @param message - identified user input produced by the composer.
   */
  submit(message: UserMessage): void {
    if (this.closed || this.ownerSignal.aborted) throw new Error(terminalCopy(this.config.locale).closed)
    if (this.maintenance || this.cancelling !== undefined) throw new Error(terminalCopy(this.config.locale).modelBusy)
    if (this.queue.length >= this.config.maxQueuedInputs) throw new Error(terminalCopy(this.config.locale).queueFull)
    this.queue.push({ kind: 'message', message })
    this.publish({})
    this.startDrain()
  }

  private startDrain(): void {
    if (this.draining !== undefined) return
    const pending = Promise.resolve().then(() => this.drain())
    this.draining = pending
    const restart = (): void => {
      if (this.draining !== pending) return
      this.draining = undefined
      if (!this.closed && this.queue.length > 0) this.startDrain()
    }
    void pending.then(restart, restart)
  }

  private async drain(): Promise<void> {
    while (!this.closed) {
      const first = this.queue[0]
      if (first === undefined) return
      const message = first.kind === 'message' ? first.message : await first.ready
      if (this.queue[0] !== first) continue
      this.queue.shift()
      this.publish({})
      if (message === undefined) continue
      const controller = new AbortController()
      this.active = controller
      this.publish({ busy: true, chunks: [], error: undefined })
      const signal = AbortSignal.any([controller.signal, this.shutdown.signal, this.ownerSignal])
      try {
        const result = await this.execution.turn({ id: this.selectedId, resume: true, message,
          onEvent: (event) => { this.record(event) }, onChunk: (chunk) => { this.publish({
            chunks: [...this.state.chunks, chunk].slice(-this.config.maxStreamChunks),
          }) },
        }, signal)
        if (result.exitCode !== 0) this.publish({
          error: signal.aborted || result.exitCode === 130
            ? terminalCopy(this.config.locale).cancelled : terminalCopy(this.config.locale).failed,
        })
      } catch (error: unknown) {
        const cancelled = signal.aborted && (error === signal.reason
          || error instanceof UserQuestionError && error.code === 'ASK_ABORTED')
        if (!cancelled) this.failure = new Error(terminalCopy(this.config.locale).failed, { cause: error })
        this.publish({ error: cancelled ? terminalCopy(this.config.locale).cancelled : String(error) })
      } finally {
        this.active = undefined
        this.publish({ busy: this.cancelling !== undefined, chunks: [] })
      }
    }
  }

  private record(event: SessionEvent): void {
    this.modelProjection = applyModelSelectionProjection(this.modelProjection, event)
    const choice = this.modelProjection.pending ?? this.modelProjection.lastUsed
    this.publish({ events: [...this.state.events, event].slice(-this.config.maxTranscriptEvents),
      choice,
      ...completedAssistantEvents.has(event.type) ? { chunks: [] } : {} })
  }

  /** @returns current durable model choice and actual Provider menu facts, while exclusively idle. */
  models(): Promise<TerminalModelState> { return this.modelOperation((models, signal) => models.read(this.selectedId, signal)) }

  /**
   * @param request - complete choice and observed durable revision.
   * @returns the committed selection with current Provider metadata.
   */
  selectModel(request: NativeModelSelectionRequest): Promise<TerminalModelState> {
    return this.modelOperation((models, signal) => models.select(this.selectedId, request, signal))
  }

  /** @returns stored Session identities while terminal input is exclusively idle. */
  sessions(): Promise<readonly SessionId[]> { return this.idleOperation(signal => this.execution.sessions(signal)) }

  /**
   * Restore another stored Session without submitting a model request.
   * @param id - selected persistence identity.
   * @returns completion after its validated history replaces terminal observations.
   */
  selectSession(id: SessionId): Promise<void> {
    return this.idleOperation(async (signal) => {
      await this.execution.open(id, true, signal)
      const events = await this.execution.history(id, signal)
      signal.throwIfAborted()
      if (this.state.human !== undefined) throw new Error(terminalCopy(this.config.locale).modelBusy)
      this.selectedId = id
      this.modelProjection = events.reduce(applyModelSelectionProjection, { lastUsed: null, pending: null })
      this.publish({ events: events.slice(-this.config.maxTranscriptEvents), chunks: [], model: undefined, preset: undefined,
        choice: this.modelProjection.pending ?? this.modelProjection.lastUsed })
    })
  }

  private async modelOperation(
    operation: (models: TerminalModelOperations, signal: AbortSignal) => Promise<TerminalModelState>,
  ): Promise<TerminalModelState> {
    const models = this.execution.models
    return this.idleOperation(async (signal) => {
      if (models === undefined) throw new Error(terminalCopy(this.config.locale).modelUnavailable)
      const model = await operation(models, signal)
      this.modelProjection = { lastUsed: model.state.lastUsed, pending: model.state.next }
      this.publish({ model, choice: model.state.next ?? this.state.choice })
      return model
    })
  }

  /** @returns installed compositions and complete durable selection facts while exclusively idle. */
  presets(): Promise<TerminalPresetState> { return this.presetOperation((presets, signal) => presets.read(this.selectedId, signal)) }

  /** @param request - installed composition and observed revision. @returns committed blank-Session choice. */
  selectPreset(request: Omit<NativeAgentPresetSelectionRequest, 'id'>): Promise<TerminalPresetState> {
    return this.presetOperation((presets, signal) => presets.select(this.selectedId, request, signal))
  }

  /** @returns visible commands for the selected Agent's exact scope. */
  commands(): Promise<readonly CommandDescriptor[]> {
    const commands = this.execution.commands
    if (commands === undefined) return Promise.resolve([])
    this.assertCommandAdmission()
    const id = this.selectedId
    return this.trackCommandDrain(() => commands.list(id, this.lifetime))
  }

  /** Resolve a command immediately, then admit a matching user-invocable Skill at its input position.
   * @param line - complete unmodified terminal input.
   * @param name - parsed slash name, when available.
   * @param message - original identified input for the normal turn queue.
   * @returns the command result, successful Skill admission, unknown notice, or cancellation.
   */
  dispatchSlash(line: string, name: string | undefined, message: UserMessage): Promise<{
    readonly kind: 'command'
    readonly execution: CommandExecution
  } | { readonly kind: 'skill' | 'unknown' } | undefined> {
    const commands = this.execution.commands
    this.assertCommandAdmission()
    const id = this.selectedId
    const route = this.reserveSkillRoute()
    const lookupEpoch = this.skillLookupEpoch
    let admitted = false
    const operation = (async (): Promise<{
      readonly kind: 'command'
      readonly execution: CommandExecution
    } | { readonly kind: 'skill' | 'unknown' } | undefined> => {
      try {
        const command = commands === undefined ? undefined
          : await this.trackCommandDrain(() => commands.dispatch(id, line, this.lifetime))
        if (command !== undefined) return { kind: 'command', execution: command }
        if (!this.isSkillLookupCurrent(undefined, lookupEpoch)) return undefined
        if (route === undefined) throw new Error(terminalCopy(this.config.locale).queueFull)
        if (name === undefined) return { kind: 'unknown' }
        const invocations = this.execution.skillInvocations
        if (invocations === undefined) return { kind: 'unknown' }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, this.lifetime])
        this.skillLookups.add(controller)
        try {
          const available = await invocations.canInvoke(name, id, signal)
          if (!this.isSkillLookupCurrent(id, lookupEpoch, signal)) return undefined
          if (!available) return { kind: 'unknown' }
          if (!this.resolveSkillRoute(route, message)) return undefined
          admitted = true
          return { kind: 'skill' }
        } catch (error: unknown) {
          if (signal.aborted) return undefined
          throw error
        } finally { this.skillLookups.delete(controller) }
      } finally { if (!admitted) this.releaseSkillRoute(route) }
    })()
    const drained = operation.then(() => undefined, () => undefined)
    this.routeDrains.add(drained)
    void drained.then(() => { this.routeDrains.delete(drained) })
    return operation
  }

  private reserveSkillRoute(): PendingSkillRoute | undefined {
    if (this.queue.length >= this.config.maxQueuedInputs) return undefined
    const pending = Promise.withResolvers<UserMessage | undefined>()
    const route: PendingSkillRoute = { kind: 'skill-route', ready: pending.promise, resolve: pending.resolve }
    this.queue.push(route)
    this.publish({})
    this.startDrain()
    return route
  }

  private isSkillLookupCurrent(id: SessionId | undefined, epoch: number, signal?: AbortSignal): boolean {
    return this.skillLookupEpoch === epoch && !this.closed && !this.ownerSignal.aborted
      && this.state.human === undefined && (id === undefined || this.selectedId === id)
      && (signal === undefined || !signal.aborted)
  }

  private resolveSkillRoute(route: PendingSkillRoute, message: UserMessage): boolean {
    if (!this.queue.includes(route)) return false
    route.resolve(message)
    return true
  }

  private releaseSkillRoute(route: PendingSkillRoute | undefined): void {
    if (route === undefined) return
    const index = this.queue.indexOf(route)
    if (index >= 0) {
      this.queue.splice(index, 1)
      route.resolve(undefined)
      this.publish({})
    }
  }

  private clearQueuedInputs(): void {
    for (const input of this.queue.splice(0)) {
      if (input.kind === 'skill-route') input.resolve(undefined)
    }
  }

  private assertCommandAdmission(): void {
    const copy = terminalCopy(this.config.locale)
    if (this.closed || this.ownerSignal.aborted) throw new Error(copy.closed)
    if (this.maintenance || this.cancelling !== undefined) throw new Error(copy.modelBusy)
  }

  private trackCommandDrain<Result>(operation: () => Promise<Result>): Promise<Result> {
    const pending = Promise.resolve().then(operation)
    const drained = pending.then(() => undefined, () => undefined).finally(() => { this.commandDrains.delete(drained) })
    this.commandDrains.add(drained)
    return pending
  }

  private presetOperation(
    operation: (presets: TerminalPresetOperations, signal: AbortSignal) => Promise<TerminalPresetState>,
  ): Promise<TerminalPresetState> {
    return this.idleOperation(async (signal) => {
      const presets = this.execution.presets
      if (presets === undefined) throw new Error(terminalCopy(this.config.locale).presetUnavailable)
      const preset = await operation(presets, signal)
      this.publish({ preset })
      return preset
    })
  }

  private async idleOperation<Result>(operation: (signal: AbortSignal) => Promise<Result>): Promise<Result> {
    const copy = terminalCopy(this.config.locale)
    if (this.closed || this.ownerSignal.aborted) throw new Error(copy.closed)
    if (this.draining !== undefined || this.cancelling !== undefined || this.commandDrains.size > 0
      || this.routeDrains.size > 0 || this.queue.length !== 0 || this.state.human !== undefined) {
      throw new Error(copy.modelBusy)
    }
    const controller = new AbortController()
    this.active = controller
    this.maintenance = true
    this.publish({ busy: true, error: undefined })
    const signal = AbortSignal.any([controller.signal, this.lifetime])
    const pending = Promise.resolve().then(() => operation(signal))
    this.draining = pending.then(() => undefined, () => undefined)
    try {
      return await pending
    } finally {
      this.draining = undefined
      this.active = undefined
      this.maintenance = false
      this.publish({ busy: this.hasHumanCancellation() })
    }
  }

  /** Cancel displayed human work's root epoch or the local turn; admission waits for actual writer drain. */
  cancel(): void {
    this.clearQueuedInputs()
    const reason = new Error(terminalCopy(this.config.locale).cancelled)
    this.cancelSkillLookups(reason)
    if (this.cancelling === undefined) {
      const active = this.active
      const pending = this.human.cancel((cause) => { active?.abort(cause) })
      if (pending !== undefined) {
        let failed = false
        this.cancelling = pending.catch((error: unknown) => {
          failed = true
          this.closed = true
          this.failure = new Error(terminalCopy(this.config.locale).failed, { cause: error })
          this.publish({ error: String(error) })
          this.finish()
        }).finally(() => { this.cancelling = undefined; this.publish({ busy: failed || this.active !== undefined }) })
        this.publish({ busy: true })
      }
    }
    if (this.cancelling === undefined) this.active?.abort(reason)
    this.publish({})
  }

  private hasHumanCancellation(): boolean { return this.cancelling !== undefined }

  private cancelSkillLookups(reason: Error): void {
    this.skillLookupEpoch++
    for (const lookup of this.skillLookups) lookup.abort(reason)
  }

  /** Request ordinary exit; application completion follows asynchronous cleanup. */
  exit(): void { this.finish() }

  /** Open or restore the selected Session before admitting terminal input.
   * @param args - optional explicit --resume Session identity.
   * @param signal - launcher shutdown cancellation.
   * @returns completion after durable Session history is ready.
   */
  async initialize(args: readonly string[], signal: AbortSignal): Promise<void> {
    const [mode, id] = resolveNativeTuiArgs(args)
    this.withdrawLaunch?.()
    const lifetime = AbortSignal.any([signal, this.ownerSignal, this.shutdown.signal])
    this.lifetime = lifetime
    const stop = (): void => { this.finish() }
    lifetime.addEventListener('abort', stop, { once: true })
    try {
      lifetime.throwIfAborted()
      if (id !== undefined) this.selectedId = SessionId(id)
      await this.execution.open(this.selectedId, mode === '--resume', lifetime)
      const events = await this.execution.history(this.selectedId, lifetime)
      this.modelProjection = events.reduce(applyModelSelectionProjection, { lastUsed: null, pending: null })
      this.state = { ...this.state, events: events.slice(-this.config.maxTranscriptEvents),
        choice: this.modelProjection.pending ?? this.modelProjection.lastUsed }
      if (this.execution.models !== undefined) await this.models()
    } catch (error: unknown) {
      lifetime.removeEventListener('abort', stop)
      throw error
    }
    this.withdrawLaunch = () => { lifetime.removeEventListener('abort', stop) }
  }

  private withdrawLaunch: (() => void) | undefined

  /** @returns the terminal's exit request; accepted execution still drains in close(). */
  waitForExit(): Promise<void> { return this.done }

  /** Return status only after accepted execution drains.
   * @param signal - launcher cancellation.
   * @returns ordinary or interrupted process status.
   */
  status(signal: AbortSignal): number {
    if (this.failure !== undefined) {
      throw this.failure
    }
    return signal.aborted || this.ownerSignal.aborted ? 130 : 0
  }

  /** @returns completion after all currently admitted inputs and their follow-up queue drains settle. */
  async settle(): Promise<void> {
    while (this.draining !== undefined || this.cancelling !== undefined || this.commandDrains.size > 0 || this.routeDrains.size > 0) {
      await Promise.all([
        ...(this.draining === undefined ? [] : [this.draining]),
        ...(this.cancelling === undefined ? [] : [this.cancelling]),
        ...this.commandDrains,
        ...this.routeDrains,
      ])
    }
  }

  /** Close input admission and await the selected executor before resource withdrawal.
   * @returns idempotent completion after accepted work drains.
   */
  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing
    this.closed = true
    this.cancel()
    this.human.close()
    this.listeners.clear()
    this.withdrawLaunch?.()
    this.clearQueuedInputs()
    this.shutdown.abort(new Error('native-tui: disposed'))
    this.finish()
    return this.closing = (async () => {
      await this.settle()
    })()
  }
}
