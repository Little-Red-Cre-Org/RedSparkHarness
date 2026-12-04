/** Durable title observations for Session history and offline measurements. */
import { z as zod, type ZodType } from 'zod'
import { SessionSeq } from '@redspark/rsh-session/native'
import type { ProjectionDefinition } from '@redspark/rsh-session-projection/definition'
import type { NativeSessionProjectionOperations } from '@redspark/rsh-session-projection/native'
import { EMPTY_TITLE_INPUT, foldTitleInput } from './facts.ts'
import type { SessionTitleUserMessage, TitleInputState } from './types.ts'

const sessionTitleUserMessageSchema: ZodType<SessionTitleUserMessage> = zod.object({
  seq: zod.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionSeq),
  text: zod.string(),
}).strict()

const titleInputStateSchema: ZodType<TitleInputState> = zod.object({
  first: sessionTitleUserMessageSchema.nullable(),
  count: zod.number().int().nonnegative(),
  lastSeq: zod.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionSeq).nullable(),
}).strict().superRefine((state, context) => {
  const empty = state.first === null && state.lastSeq === null && state.count === 0
  const populated = state.first !== null
    && state.lastSeq !== null
    && state.count > 0
    && state.first.seq <= state.lastSeq
  if (!empty && !populated) {
    context.addIssue({
      code: 'custom',
      message: 'title input state must pair its count with first and last message seqs',
    })
  }
})

const titleViewSchema: ZodType<string | null> = zod.string().min(1).nullable()

/** Latest logged title text and its client view. */
export const titleProjectionDefinition = {
  key: 'title',
  stateVersion: 1,
  stateSchema: titleViewSchema,
  init: () => null,
  apply: (state, event) => (event.type === 'session/title'
    ? event.data.title
    : state),
  wire: {
    viewSchema: titleViewSchema,
    view: state => state,
  },
} satisfies ProjectionDefinition<'title', string | null>

const titleInputProjectionDefinition = {
  key: 'titleInput',
  stateVersion: 3,
  stateSchema: titleInputStateSchema,
  init: () => EMPTY_TITLE_INPUT,
  apply: foldTitleInput,
} satisfies ProjectionDefinition<'titleInput', TitleInputState>

/** Register the latest title and its private input projection.
 * @param projections - selected Session projection registry.
 * @returns disposer for both registrations.
 */
export function registerSessionTitleProjections(projections: Pick<NativeSessionProjectionOperations, 'register'>): () => void {
  const stopTitle = projections.register(titleProjectionDefinition)
  try {
    const stopInput = projections.register(titleInputProjectionDefinition)
    return () => { stopInput(); stopTitle() }
  } catch (error) {
    stopTitle()
    throw error
  }
}
