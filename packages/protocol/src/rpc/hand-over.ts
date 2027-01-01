import { HAND_OVER_LEVELS } from '@cosmicwave/common/hand-over';
import { z } from 'zod';
import { SessionId } from '../primitives';
import { SessionRelay } from '../sessions';
import { defineMethod } from './define';

// Params are strict and hold ids only: a session's note must have no field to travel in.
const { threadId } = SessionRelay.shape;

export const handOverMethods = {
  'session.hand_over': defineMethod({
    description:
      "Hand a thread from the agent's mesh window to its private session that knows the topic. " +
      'Without `sessionId` it only asks whether the thread may be handed over.',
    callers: ['agent'],
    params: z.strictObject({
      threadId,
      sessionId: SessionId.optional(),
      /** The most this laptop allows: the hub uses the lower of this and the team's level. */
      atMost: z.enum(HAND_OVER_LEVELS).optional(),
    }),
    result: z.object({
      /** Null when no session was named: the thread may be handed over. */
      passed: z
        .object({
          relay: SessionRelay,
          /** False when it has already ended, so there is no pointer to send. */
          open: z.boolean(),
          /** This message was handed over before; that hand-over is the answer. */
          repeated: z.boolean(),
        })
        .nullable(),
      /** What the thread is; missing (before 0.11.0) means a question. */
      kind: z.enum(['question', 'task']).optional(),
    }),
  }),
  'session.hand_over_undo': defineMethod({
    description: 'End a hand-over whose pointer could not be sent; the window has the thread back.',
    callers: ['agent'],
    params: z.strictObject({ threadId }),
    result: z.object({ ok: z.literal(true) }),
  }),
} as const;
