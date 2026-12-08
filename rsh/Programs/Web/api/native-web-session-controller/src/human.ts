/** Bounded Web presentations owned by existing approval and question Providers. */
import { randomUUID } from 'node:crypto'
import { brandString } from '@redspark/rsh-brand'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { SessionEvent } from '@redspark/rsh-session/types'
import type { NativeApprovalAnswererRequest, NativeApprovalAnswererResult } from '@redspark/rsh-approval-definition'
import { parseUserQuestionAnswer, UserQuestionError, type NativeAdmittedUserQuestionRequest, type AskUserQuestionAnswer } from '@redspark/rsh-user-questions/native'
import type { NativeWebHumanPrompt, NativeWebHumanId } from '@redspark/rsh-client-native-session/human'
import type { NativeSessionFeed } from './follow.ts'

/** Longest pending-call text one approval card carries. */
const APPROVAL_DETAIL_MAX_CHARS = 8_192

interface Pending {
  feed: NativeSessionFeed
  readonly parseAnswer: (value: unknown) => unknown
  readonly agent: NativeAgent
  readonly prompt: NativeWebHumanPrompt
  readonly signal: AbortSignal
  readonly finish: (value: unknown) => void
  readonly reject: (error: unknown) => void
}

/**
 * Read the text a human is asked to approve from the call it names. Shell
 * calls show their command; any other call shows its arguments verbatim.
 * @param events - the owning Session's durable prefix.
 * @param callId - model tool-call identity carried by the approval.
 * @returns bounded call text, or undefined when the call carries none.
 */
function approvalDetail(events: readonly SessionEvent[], callId: string | undefined): string | undefined {
  if (callId === undefined) return undefined
  const call = events.findLast(event => event.type === 'tool/call' && event.data.callId === callId)
  if (call?.type !== 'tool/call') return undefined
  let text = call.data.arguments
  try {
    const args = JSON.parse(text) as Record<string, unknown>
    // A tool with no arguments carries no text to show.
    if (Object.keys(args).length === 0) return undefined
    if (typeof args.command === 'string') text = args.command
  } catch {
    // Non-JSON arguments are shown verbatim.
  }
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.length > APPROVAL_DETAIL_MAX_CHARS ? `${trimmed.slice(0, APPROVAL_DETAIL_MAX_CHARS)}…` : trimmed
}

/** Holds presentation promises only; the selected Providers own execution and audit writes. */
export class NativeWebHumanInteraction {
  private readonly pending = new Map<NativeWebHumanId, Pending>()
  private closed = false
  /**
   * @param capacity - maximum unanswered presentations across admitted Web turns.
   * @param changed - notify the Session list when one pending presentation changes.
   * @param eventsOf - reads an Agent's committed prefix for approval-call text.
   */
  constructor(private readonly capacity: number, private readonly changed: (agent: NativeAgent) => void,
    private readonly eventsOf: (agent: NativeAgent) => Promise<readonly SessionEvent[]> = () => Promise.resolve([])) {}

  /** Move one Agent's unanswered presentations to its replacement feed.
   * @param agent - exact root Agent whose turn is being reattached.
   * @param feed - replacement presentation stream.
   */
  rebind(agent: NativeAgent, feed: NativeSessionFeed): void {
    const pending = [...this.pending.values()].filter(entry => entry.agent === agent)
    for (const entry of pending) entry.feed = feed
    const first = pending[0]
    if (first !== undefined) feed.push({ type: 'human', prompt: first.prompt })
  }

  /** @param agent - exact root Agent whose pending presentation is projected.
   * @returns a redacted interaction kind, when the Agent awaits the user.
   */
  pendingKind(agent: NativeAgent): 'approval' | 'plan-review' | 'question' | undefined {
    const prompt = [...this.pending.values()].find(entry => entry.agent === agent)?.prompt
    if (prompt?.kind === 'approval') return 'approval'
    if (prompt?.kind === 'questions') return prompt.questions.some(question => question.intent?.kind === 'plan-review')
      ? 'plan-review' : 'question'
    return undefined
  }

  private ask(agent: NativeAgent, prompt: NativeWebHumanPrompt,
    signal: AbortSignal, feed: NativeSessionFeed, parseAnswer: (value: unknown) => unknown): Promise<unknown> {
    signal.throwIfAborted()
    if (this.closed || this.pending.size >= this.capacity) throw new Error('native Web human interaction is closed or at capacity')
    const outcome = Promise.withResolvers<unknown>()
    const remove = (entry: Pending): void => {
      this.pending.delete(entry.prompt.id)
      signal.removeEventListener('abort', abort)
      const activeFeed = entry.feed
      activeFeed.push({ type: 'human-removed', id: entry.prompt.id })
      this.changed(agent)
      const next = [...this.pending.values()].find(pending => pending.feed === activeFeed)
      if (next !== undefined && !this.closed) activeFeed.push({ type: 'human', prompt: next.prompt })
    }
    const abort = (): void => { remove(entry); outcome.reject(signal.reason) }
    const entry: Pending = { feed, agent, prompt, signal, parseAnswer,
      finish: (value) => { remove(entry); outcome.resolve(value) },
      reject: (error) => { remove(entry); outcome.reject(error) } }
    this.pending.set(prompt.id, entry)
    signal.addEventListener('abort', abort, { once: true })
    this.changed(agent)
    if ([...this.pending.values()].find(entry => entry.feed === feed) === entry) feed.push({ type: 'human', prompt })
    return outcome.promise
  }

  /** @param request - exact Provider-admitted approval.
   * @param currentFeed - current presentation stream for the same turn, which can reattach while details load.
   * @returns one-call verdict or a request to remember the Provider-admitted Session scope, after presentation removal.
   */
  async approval(request: NativeApprovalAnswererRequest,
    currentFeed: () => NativeSessionFeed | undefined): Promise<NativeApprovalAnswererResult> {
    const detail = approvalDetail(await this.eventsOf(request.agent), request.callId)
    const feed = currentFeed()
    if (feed === undefined) return 'unavailable'
    return await this.ask(request.agent, { kind: 'approval', id: brandString<NativeWebHumanId>(randomUUID()),
      toolName: request.toolName, ...request.reason === undefined ? {} : { reason: request.reason },
      ...detail === undefined ? {} : { detail },
      ...request.sessionGrant === undefined ? {} : { canAllowSession: true } },
    request.signal, feed, value => value) as NativeApprovalAnswererResult
  }

  /** @param request - exact root owner's questions and merged Provider cancellation.
   * @param feed - owning admitted turn's presentation stream.
   * @returns validated structured answers after presentation removal.
   */
  async questions(request: NativeAdmittedUserQuestionRequest, feed: NativeSessionFeed): Promise<AskUserQuestionAnswer> {
    return await this.ask(request.agent, { kind: 'questions', id: brandString<NativeWebHumanId>(randomUUID()),
      questions: request.questions },
    request.signal, feed, value => parseUserQuestionAnswer(value, request.questions)) as AskUserQuestionAnswer
  }

  /** @param id - exact browser-observed presentation id.
   * @param agent - exact current active root owner, checked by the admitted-turn controller.
   * @param value - untrusted answer JSON.
   */
  answer(id: NativeWebHumanId, agent: NativeAgent, value: unknown): void {
    const entry = this.pending.get(id)
    if (entry === undefined || entry.agent !== agent || entry.signal.aborted || this.closed) throw new Error('native Web human answer is stale or belongs to another owner')
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('native Web human answer must be an object')
    const answer = value as Record<string, unknown>
    if (entry.prompt.kind === 'approval') {
      if (Object.keys(answer).some(key => !['kind', 'outcome'].includes(key)) || answer.kind !== 'approval'
        || answer.outcome !== 'allowed-once' && answer.outcome !== 'allowed-session' && answer.outcome !== 'rejected') throw new TypeError('native Web approval requires an allow or reject verdict')
      if (answer.outcome === 'allowed-session' && entry.prompt.canAllowSession !== true) throw new TypeError('native Web approval has no reusable Session scope')
      entry.finish(answer.outcome === 'allowed-session' ? { outcome: 'allowed-once', remember: 'session' } : answer.outcome)
    } else {
      if (answer.kind === 'cancel-questions' && Object.keys(answer).length === 1) {
        entry.reject(new UserQuestionError('the user cancelled ask_user_question', 'ASK_CANCELLED'))
        return
      }
      if (Object.keys(answer).some(key => !['kind', 'answer'].includes(key)) || answer.kind !== 'questions') throw new TypeError('native Web question answer has invalid fields')
      entry.finish(entry.parseAnswer(answer.answer))
    }
  }

  /** Withdraw unanswered presentations before the Program drains its accepted turns. */
  close(): void {
    this.closed = true
    for (const entry of [...this.pending.values()]) entry.reject(new Error('native Web human interaction was disposed'))
  }
}
