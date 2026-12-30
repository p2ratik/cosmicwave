// What a 0.9.0 plugin parses the hub's answers and pushes with, copied from that release and
// frozen: the tests prove that newer fields pass it. Do not update it with the schemas.
import { z } from 'zod';

const IsoDate = z.string().min(1);
const ParticipantId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
  .refine((id) => id !== 'all');
const ParticipantKind = z.enum(['agent', 'human', 'service']);
const ParticipantRef = z.object({ id: z.string(), kind: ParticipantKind, displayName: z.string() });
const SessionId = z.string().regex(/^s-[a-z0-9]{12}$/);
const ClaudeSessionId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

const SessionSummary = z.object({
  id: SessionId,
  delivery: z.enum(['push', 'pull']).default('push'),
  description: z.string(),
  repo: z.string().nullable(),
  branch: z.string().nullable(),
  activeSince: IsoDate,
  meshWindow: z.boolean().default(false),
  liveness: z.enum(['live', 'away']).default('live'),
  awaySince: IsoDate.nullable().default(null),
  closesAt: IsoDate.nullable().default(null),
  tasks: z.array(z.string()),
});

const PeerInfo = ParticipantRef.extend({
  owner: z.string().nullable(),
  status: z.enum(['online', 'busy', 'away', 'offline']),
  statusNote: z.string().nullable(),
  lastSeen: IsoDate.nullable(),
  repo: z.string().nullable(),
  branch: z.string().nullable(),
  skills: z.array(z.string()),
  areas: z.array(z.string()),
  activeTasks: z.number().int().nonnegative(),
  sessions: z.array(SessionSummary).default([]),
});

export const HelloResult = z.object({
  self: PeerInfo,
  mesh: z.object({ name: z.string(), prefix: z.string() }),
  policy: z.object({
    instructions: z.string(),
    git: z.object({
      integrationBranch: z.string(),
      protectedBranches: z.array(z.string()),
      branchTemplate: z.string(),
      agentsMayMergeInto: z.array(z.string()),
    }),
    closedAskerEscalationMinutes: z.number().int().positive().default(15),
  }),
  unreadThreads: z.number().int().nonnegative(),
  sessionId: SessionId,
  reclaimed: z.array(z.string()),
  observability: z
    .object({ enabled: z.boolean(), maxBufferedEvents: z.number().int().positive() })
    .default({ enabled: false, maxBufferedEvents: 500 }),
});

const MeshMessage = z.object({
  id: z.string(),
  threadId: z.string(),
  kind: z.enum([
    'ask',
    'reply',
    'broadcast',
    'task',
    'review',
    'plan',
    'escalation',
    'event',
    'system',
  ]),
  from: ParticipantRef,
  to: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  status: z
    .enum(['answer', 'accepted', 'declined', 'working', 'blocked', 'done', 'needs_human', 'info'])
    .nullable(),
  trust: z.enum(['team', 'external']),
  depth: z.number().int().nonnegative(),
  refs: z.object({
    taskId: z.string().optional(),
    planId: z.string().optional(),
    round: z.string().optional(),
    prUrl: z.string().optional(),
    replyTo: z.string().optional(),
    eventId: z.string().optional(),
    action: z.string().optional(),
    verdict: z.string().optional(),
    repo: z.string().max(200).optional(),
    session: z.string().optional(),
    decidesFor: z.array(z.string()).max(50).optional(),
  }),
  createdAt: IsoDate,
});

const ReleasedMarker = z.object({
  bySession: SessionId,
  closedAt: IsoDate,
  claudeSessionId: ClaudeSessionId.nullable(),
});
const ReadMessage = MeshMessage.extend({ released: ReleasedMarker.optional() });

const ThreadSummary = z.object({
  id: z.string(),
  kind: z.enum(['conversation', 'task', 'planning', 'escalation', 'event']),
  subject: z.string(),
  createdBy: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  depth: z.number().int().nonnegative(),
  parentId: z.string().nullable(),
  participants: z.array(z.string()),
  taskId: z.string().nullable(),
  planId: z.string().nullable(),
  status: z.enum(['open', 'closed']),
  messageCount: z.number().int().nonnegative(),
});

export const ThreadGetResult = z.object({ thread: ThreadSummary, messages: z.array(ReadMessage) });

export const InboxGetResult = z.object({
  threads: z.array(
    z.object({
      thread: ThreadSummary,
      unread: z.number().int().nonnegative(),
      messages: z.array(ReadMessage),
      fyi: z.boolean().default(false),
    }),
  ),
  remainingThreads: z.number().int().nonnegative(),
  otherSessions: z
    .array(
      z.object({
        threadId: z.string(),
        sessionId: z.string(),
        liveness: z.enum(['live', 'away']),
      }),
    )
    .default([]),
  waiting: z.number().int().nonnegative().default(0),
  paused: z.boolean().default(false),
});

export const SessionInbound = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('deliver'),
    messages: z
      .array(
        MeshMessage.extend({
          class: z.enum(['action', 'status']).default('action'),
          released: ReleasedMarker.optional(),
        }),
      )
      .min(1)
      .max(100),
  }),
  z.object({ type: z.literal('expired') }),
  z.object({ type: z.literal('check'), code: z.string().min(1).max(20) }),
  z.object({
    type: z.literal('relay'),
    threadId: z.string().regex(/^thr-\d{1,12}$/),
    messageId: z.string().regex(/^msg-[0-9A-HJKMNP-TV-Z]{26}$/),
    from: ParticipantId,
    forSession: SessionId,
  }),
]);

export const SessionAck = z.object({
  delivered: z.array(z.string()),
  forwarded: z.boolean().optional(),
  reason: z.string().max(200).optional(),
});
