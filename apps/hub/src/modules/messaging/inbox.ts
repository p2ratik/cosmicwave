import { MAX_PEEK_SENDERS, type RpcResult } from '@cosmicwave/protocol';
import { threadKey } from '../../core/ids';
import type { MessageRow } from './messages.repo';
import type { MessagingServiceImpl } from './messaging.service';
import type { UnreadThread } from './reads.repo';

type OtherSession = RpcResult<'inbox.get'>['otherSessions'][number];

/** Sessionless callers may take anything; a session only if the hub says so. */
export function mayTakeUnowned(
  messaging: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
): boolean {
  return sessionId === null || messaging.deps.mayTakeUnowned(participantId, sessionId);
}

/** What a read says of a thread handed to the session, if anything; worked out before it is noted. */
export function handedMarks(
  messaging: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
  threadId: number,
): { answerOnly?: true; handedTask?: true } {
  if (sessionId === null) return {};
  const { handOvers } = messaging;
  return {
    ...(handOvers.answerOnly(participantId, sessionId, threadId) && { answerOnly: true }),
    ...(handOvers.handedTask(participantId, sessionId, threadId) && { handedTask: true }),
  };
}

/** Those of the threads whose task this session has taken on. */
function underWay(
  { handOvers }: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
  entries: UnreadThread[],
): Set<number> {
  if (sessionId === null) return new Set();
  const ids = entries.map((entry) => entry.threadId);
  return new Set(ids.filter((id) => handOvers.underWay(participantId, sessionId, id)));
}

/** Tells the hand-overs what this session was shown, and whether messages lie below it. */
export function notePage(
  messaging: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
  threadId: number,
  rows: MessageRow[],
): void {
  const [first, last] = [rows[0], rows.at(-1)];
  if (sessionId === null || !first || !last) return;
  const seq = messaging.messages.recent(threadId, 1, first.seq)[0]?.seq;
  const readTo = messaging.reads.cursor(threadId, participantId) ?? 0;
  const below = seq === undefined ? null : { seq, readTo };
  messaging.handOvers.read(participantId, sessionId, threadId, last.seq, below);
}

/**
 * The participant's unread threads this session may read: its own and the unowned
 * ones it may take (the rest only count as `waiting`), in `unreadThreads` order. Threads owned by the agent's other sessions are
 * only named (`otherSessions`) and stay unread. Without a session, every thread. A thread handed to a
 * private session waits for that session's answer: nobody gets it here, that session's own inbox
 * leaves it out altogether (a pointer brings it), and the others only name it. The thread of a task
 * that session has taken on is in its inbox: a cancel must arrive with no window running too.
 * `questions`: the selected threads this session holds only as a teammate's question, which its read
 * leaves unread. `tasks`: those of a task under way, whose read the hand-overs mark.
 */
function selectUnread(
  messaging: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
): {
  unread: UnreadThread[];
  otherSessions: OtherSession[];
  waiting: number;
  questions: Set<number>;
  tasks: Set<number>;
} {
  const otherSessions: OtherSession[] = [];
  const questions = new Set<number>();
  let waiting = 0;
  const mayTake = mayTakeUnowned(messaging, participantId, sessionId);
  const entries = messaging.reads.unreadThreads(participantId);
  const tasks = underWay(messaging, participantId, sessionId, entries);
  const unread = entries.filter((entry) => {
    const owner = messaging.ownerOf(entry.threadId, participantId);
    if (sessionId === null && !owner?.handedOver) return true;
    if (owner !== null && owner.sessionId === sessionId) {
      if (owner.question) questions.add(entry.threadId);
      return !owner.handedOver || tasks.has(entry.threadId);
    }
    if (owner === null) {
      if (mayTake) return true;
      waiting += 1;
      return false;
    }
    const { sessionId: holder, liveness } = owner;
    otherSessions.push({ threadId: threadKey(entry.threadId), sessionId: holder, liveness });
    return false;
  });
  return { unread, otherSessions, waiting, questions, tasks };
}

/**
 * Unread threads for a participant: those needing it first, then FYI ones
 * (every unread message is status), each group most recent first. Each has its
 * unread count and newest `perThread` unread messages. Returned threads are marked
 * read up to their latest message; the rest stay unread for the next call, and so does the thread of a
 * task this session has taken on when it has more unread messages than are returned. While the
 * mesh is paused a session's read marks nothing read and the result says `paused: true`.
 * A closed asker's thread read by the mesh window carries its push's `released` marker,
 * and what the read hands over counts as that push (`releasedRead`).
 */
export function readInbox(
  messaging: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
  limit: number,
  perThread: number,
): RpcResult<'inbox.get'> {
  return messaging.ctx.db.transaction(() => {
    const { unread, otherSessions, waiting, questions, tasks } = selectUnread(
      messaging,
      participantId,
      sessionId,
    );
    const paused = sessionId !== null && messaging.deps.control.isPaused();
    const picked = unread.slice(0, limit);
    const threads = picked.map((entry) => {
      const marks = handedMarks(messaging, participantId, sessionId, entry.threadId);
      const rows = messaging.reads.unreadMessages(entry.threadId, participantId, perThread);
      const messages = rows.map((row) => messaging.toMessage(row));
      if (tasks.has(entry.threadId)) {
        notePage(messaging, participantId, sessionId, entry.threadId, rows);
      } else if (!paused && !questions.has(entry.threadId)) {
        // A private session marks a teammate's question read by replying (record-claims.ts).
        messaging.reads.advance(
          entry.threadId,
          participantId,
          messaging.messages.maxSeq(entry.threadId),
        );
      }
      // After the advance, so the hub's notice stays unread, as after a push.
      const handed = paused ? [] : messages;
      const released =
        sessionId && messaging.releasedRead(participantId, sessionId, entry.threadId, handed);
      return {
        thread: messaging.summary(entry.threadId),
        unread: entry.unread,
        messages: released ? messages.map((m) => ({ ...m, released })) : messages,
        fyi: entry.actions === 0,
        ...marks,
      };
    });
    return {
      threads,
      remainingThreads: unread.length - picked.length,
      otherSessions,
      waiting,
      paused,
    };
  });
}

/** What `readInbox` would return for this session, as counts and sender ids; marks nothing read. */
export function peekInbox(
  messaging: MessagingServiceImpl,
  participantId: string,
  sessionId: string | null,
): RpcResult<'inbox.peek'> {
  const { unread, waiting } = selectUnread(messaging, participantId, sessionId);
  const mine = new Set(unread.map((entry) => entry.threadId));
  const senders = messaging.reads.unreadSenders(participantId).filter((s) => mine.has(s.threadId));
  return {
    threads: unread.length,
    actions: unread.filter((entry) => entry.actions > 0).length,
    from: [...new Set(senders.map((s) => s.senderId))].slice(0, MAX_PEEK_SENDERS),
    external: senders.some((s) => s.external === 1),
    waiting,
  };
}
