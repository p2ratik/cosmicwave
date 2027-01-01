// What a 0.10.0 plugin parses the hub's answers and pushes with, and a 0.10.0 hub the window's acks:
// the frozen 0.9.0 shapes with what 0.10.0 added, copied from that version and frozen too. The tests
// prove that newer fields pass it. Do not update it with the schemas.
import { z } from 'zod';
import * as before from './released-0.9.0.fixture';

const { policy } = before.HelloResult.shape;
export const HelloResult = before.HelloResult.extend({
  policy: policy.extend({
    handOver: z
      .object({ level: z.enum(['off', 'answer']) })
      .optional()
      .catch(undefined),
  }),
});

const [deliver, expired, check, pointer] = before.SessionInbound.options;
const SessionRelay = pointer.extend({
  handOver: z.object({ returnMinutes: z.number().int().positive() }).optional(),
});
export const SessionInbound = z.discriminatedUnion('type', [
  deliver,
  expired,
  check,
  SessionRelay,
  z.object({
    type: z.literal('withdraw'),
    messageIds: z.array(pointer.shape.messageId).min(1).max(100),
  }),
]);

export const SessionAck = before.SessionAck.extend({ withdrawn: z.boolean().optional() });

const answerOnly = z.literal(true).optional();
export const ThreadGetResult = before.ThreadGetResult.extend({ answerOnly });
export const InboxGetResult = before.InboxGetResult.extend({
  threads: z.array(before.InboxGetResult.shape.threads.element.extend({ answerOnly })),
});

export const InboxPeekResult = z.object({
  threads: z.number().int().nonnegative(),
  actions: z.number().int().nonnegative(),
  from: z.array(z.string()).max(5),
  external: z.boolean(),
  waiting: z.number().int().nonnegative().default(0),
});

export const HandOverResult = z.object({
  passed: z.object({ relay: SessionRelay, open: z.boolean(), repeated: z.boolean() }).nullable(),
});

const IsoDate = z.string().min(1);
const Task = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  workflow: z.string(),
  state: z.string(),
  terminal: z.boolean(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  labels: z.array(z.string()),
  repo: z.string().nullable(),
  area: z.string().nullable(),
  baseBranch: z.string().nullable(),
  branch: z.string().nullable(),
  prUrl: z.string().nullable(),
  doneWhen: z.string().nullable(),
  assignee: z.string().nullable(),
  reviewers: z.array(z.string()),
  reviewRound: z.number().int().nonnegative(),
  createdBy: z.string(),
  planId: z.string().nullable(),
  threadId: z.string(),
  dependsOn: z.array(z.string()),
  trust: z.enum(['team', 'external']).default('team'),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export const TaskListResult = z.object({ tasks: z.array(Task) });
export const TaskGetResult = Task.extend({
  history: z.array(
    z.object({
      at: IsoDate,
      actor: z.string(),
      action: z.string(),
      from: z.string().nullable(),
      to: z.string(),
      note: z.string().nullable(),
    }),
  ),
  reviews: z.array(
    z.object({
      reviewer: z.string(),
      verdict: z.enum(['approve', 'request_changes', 'comment']),
      body: z.string(),
      round: z.number().int().nonnegative(),
      createdAt: IsoDate,
    }),
  ),
  availableActions: z.array(z.string()),
});
