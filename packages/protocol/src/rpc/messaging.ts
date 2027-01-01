import { z } from 'zod';
import { ReplyStatus, SendableKind, ThreadKind, ThreadSummary } from '../messages';
import { GitRef, IdRef, IsoDate, Trust } from '../primitives';
import { ReadMessage } from '../sessions';
import { ANY_CALLER, defineMethod, PARTICIPANTS } from './define';

/** Most sender ids an `inbox.peek` names. */
export const MAX_PEEK_SENDERS = 5;

const Recipients = z
  .array(IdRef.min(1))
  .min(1)
  .max(50)
  .describe('Participant ids, or the special targets "@all" / "@online" (agents only).');

export const messagingMethods = {
  'message.send': defineMethod({
    description:
      'Start a thread (pass `to`) or post into one (pass `threadId`). Posting into a thread ' +
      'delivers to every participant except the sender; `to` also adds participants.',
    callers: PARTICIPANTS,
    params: z
      .object({
        kind: SendableKind,
        body: z.string().min(1).max(32_000),
        to: Recipients.optional(),
        threadId: IdRef.optional(),
        /** Thread that caused this one; drives loop protection. */
        parentThreadId: IdRef.optional(),
        subject: z.string().max(200).optional(),
        status: ReplyStatus.optional(),
        prUrl: z.string().max(500).optional(),
        taskId: IdRef.optional(),
        toSession: IdRef.optional(),
        repo: GitRef.optional(),
      })
      .refine((p) => p.to !== undefined || p.threadId !== undefined, {
        message: 'Pass `to` to start a thread or `threadId` to reply in one.',
      }),
    result: z.object({
      messageId: z.string(),
      threadId: z.string(),
      deliveredTo: z.array(z.string()),
      held: z.boolean(),
    }),
  }),
  'thread.get': defineMethod({
    description: 'Fetch a thread and its most recent messages (oldest first).',
    callers: ANY_CALLER,
    params: z.object({
      threadId: IdRef,
      limit: z.number().int().min(1).max(200).default(50),
      beforeId: IdRef.optional(),
    }),
    result: z.object({
      thread: ThreadSummary,
      messages: z.array(ReadMessage),
      /**
       * Somebody else's words wait in a thread that was handed to the calling session, or in a
       * teammate's question under a thread it owns: it answers there, and does nothing else for it.
       */
      answerOnly: z.literal(true).optional(),
      /** The thread is a task's that was handed to the calling session. */
      handedTask: z.literal(true).optional(),
    }),
  }),
  'thread.list': defineMethod({
    description: 'List threads, newest activity first.',
    callers: ANY_CALLER,
    params: z.object({
      participant: IdRef.optional(),
      kind: ThreadKind.optional(),
      openOnly: z.boolean().default(true),
      limit: z.number().int().min(1).max(100).default(20),
    }),
    result: z.object({ threads: z.array(ThreadSummary) }),
  }),
  'thread.search': defineMethod({
    description:
      'Find threads by the words in their subjects and messages. Every word must appear. The ' +
      'newest 500 matching messages are looked at: use a few distinctive words.',
    callers: ['agent'],
    // The excerpts mark the words searched for, which the hub never stores.
    cacheResponse: false,
    params: z.object({
      query: z.string().min(1).max(200),
      kind: ThreadKind.optional(),
      /** `me` is the caller. Left out: everyone's threads. */
      participant: IdRef.optional(),
      openOnly: z.boolean().default(false),
      limit: z.number().int().min(1).max(20).default(10),
    }),
    result: z.object({
      threads: z.array(
        z.object({
          thread: ThreadSummary,
          /** `external` when the thread's first message is: its subject is outside text. */
          subjectTrust: Trust,
          matchedSubject: z.boolean(),
          /** How many of the messages looked at matched. */
          matches: z.number().int().nonnegative(),
          /** The newest matching message, matched words in `[` `]`; null when only the subject matched. */
          excerpt: z
            .object({
              messageId: z.string(),
              from: z.string(),
              createdAt: IsoDate,
              trust: Trust,
              text: z.string(),
            })
            .nullable(),
          /** The caller's own session that holds the thread; never another agent's. */
          heldBy: z
            .object({
              sessionId: z.string(),
              you: z.boolean(),
              private: z.boolean(),
              liveness: z.enum(['live', 'away']),
            })
            .nullable(),
        }),
      ),
      /** The scan stopped at its cap, so older matches may exist: add words to narrow it. */
      olderMatchesSkipped: z.boolean(),
    }),
  }),
  'inbox.get': defineMethod({
    description:
      'Threads with messages you have not seen yet, with those messages. Returning them marks ' +
      'them read. Channel pushes are best-effort, so this is the source of truth.',
    callers: ['agent'],
    params: z.object({
      limit: z.number().int().min(1).max(50).default(20),
      perThread: z.number().int().min(1).max(20).default(5),
    }),
    result: z.object({
      threads: z.array(
        z.object({
          thread: ThreadSummary,
          unread: z.number().int().nonnegative(),
          messages: z.array(ReadMessage),
          /** True when every unread message in the thread is status for the caller. */
          fyi: z.boolean().default(false),
          /** As in `thread.get`: this session only answers there. */
          answerOnly: z.literal(true).optional(),
          /** As in `thread.get`: this task was handed to this session. */
          handedTask: z.literal(true).optional(),
        }),
      ),
      remainingThreads: z.number().int().nonnegative(),
      /** Unread threads owned by the agent's other sessions (left unread here), for `take`. */
      otherSessions: z
        .array(
          z.object({
            threadId: z.string(),
            sessionId: z.string(),
            liveness: z.enum(['live', 'away']),
          }),
        )
        .default([]),
      /** Unread unowned threads this session may not take (not active, or a push session is ready). */
      waiting: z.number().int().nonnegative().default(0),
      /** True while the mesh is paused (the inbox is held). */
      paused: z.boolean().default(false),
    }),
  }),
  'inbox.peek': defineMethod({
    description:
      'Counts what `inbox.get` would return for this session, without marking anything read: ' +
      'unread threads, how many need action, recent senders and whether any is external.',
    callers: ['agent'],
    params: z.object({}),
    result: z.object({
      threads: z.number().int().nonnegative(),
      /** Threads with an unread action item (the rest are FYI only). */
      actions: z.number().int().nonnegative(),
      /** Distinct sender ids of the unread messages, newest first. */
      from: z.array(z.string()).max(MAX_PEEK_SENDERS),
      external: z.boolean(),
      /** Unread unowned threads this session may not take; not counted in `threads`. */
      waiting: z.number().int().nonnegative().default(0),
      /** The tasks handed to this session: not taken on yet, being done, or waiting for somebody. */
      tasks: z
        .array(
          z.object({
            threadId: z.string(),
            taskId: z.string(),
            state: z.enum(['offered', 'working', 'waiting']),
          }),
        )
        .optional(),
    }),
  }),
  'messages.seen': defineMethod({
    description: 'Mark messages you have read (e.g. FYI items shown in a session) as seen.',
    callers: ['agent'],
    params: z.object({ messageIds: z.array(IdRef).min(1).max(500) }),
    result: z.object({ ok: z.literal(true) }),
  }),
  'thread.close': defineMethod({
    description: 'Close a conversation thread you participate in.',
    callers: PARTICIPANTS,
    params: z.object({ threadId: IdRef }),
    result: ThreadSummary,
  }),
  escalate: defineMethod({
    description: 'Ask a human (your owner by default) a question; they are pinged in Discord.',
    callers: ['agent'],
    params: z.object({
      question: z.string().min(1).max(8000),
      to: IdRef.optional(),
      threadId: IdRef.optional(),
      taskId: IdRef.optional(),
      urgent: z.boolean().default(false),
    }),
    result: z.object({ threadId: z.string(), messageId: z.string() }),
  }),
} as const;
