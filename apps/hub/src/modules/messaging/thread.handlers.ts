import { MeshError } from '@cosmicwave/common';
import type { ReadMessage } from '@cosmicwave/protocol';
import type { Actor, CallContext, RpcHandlerMap } from '../../contracts';
import { internalId } from '../../core/ids';
import { handedMarks, peekInbox, readInbox } from './inbox';
import type { MessageRow } from './messages.repo';
import type { MessagingServiceImpl } from './messaging.service';

type ThreadHandlers = Pick<
  RpcHandlerMap,
  'thread.get' | 'thread.list' | 'thread.close' | 'inbox.get' | 'inbox.peek' | 'messages.seen'
>;

const PAUSED_NOTE = 'The mesh is paused: nothing was marked read.';

/** `me` (or nothing, for agents) means the caller; humans and services default to every thread. */
function listParticipant(requested: string | undefined, actor: Actor): string | null {
  if (requested === 'me') return actor.id;
  if (requested !== undefined) return requested;
  return actor.kind === 'agent' ? actor.id : null;
}

/**
 * The rows as a session's read shows them: the mesh window sees a closed asker's thread marked,
 * and the read hands over the messages still unread for it (none while paused).
 */
function readMessages(
  messaging: MessagingServiceImpl,
  call: CallContext,
  threadId: number,
  rows: MessageRow[],
  paused: boolean,
): ReadMessage[] {
  const messages = rows.map((row) => messaging.toMessage(row));
  if (call.session === null || rows.length === 0) return messages;
  const unread = paused ? [] : messaging.reads.unreadMessages(threadId, call.actor.id, rows.length);
  const handed = unread.map((row) => messaging.toMessage(row));
  const released = messaging.releasedRead(call.actor.id, call.session, threadId, handed);
  return released ? messages.map((m) => ({ ...m, released })) : messages;
}

/**
 * A session only marks what it owns, and never while paused; anyone else just looks. Nobody marks a
 * thread this agent handed to a private session: its messages wait for that session's answer.
 */
function mayMark(
  messaging: MessagingServiceImpl,
  call: CallContext,
  threadId: number,
  paused: boolean,
): boolean {
  const owner = messaging.ownerOf(threadId, call.actor.id);
  if (owner?.handedOver) return false;
  return call.session === null || (owner?.sessionId === call.session && !owner.question && !paused);
}

/** Tells the hand-overs what this session was shown, and whether messages lie below it. */
function notePage(
  messaging: MessagingServiceImpl,
  { actor, session }: CallContext,
  threadId: number,
  rows: MessageRow[],
): void {
  const [first, last] = [rows[0], rows.at(-1)];
  if (session === null || !first || !last) return;
  const seq = messaging.messages.recent(threadId, 1, first.seq)[0]?.seq;
  const readTo = messaging.reads.cursor(threadId, actor.id) ?? 0;
  const below = seq === undefined ? null : { seq, readTo };
  messaging.handOvers.read(actor.id, session, threadId, last.seq, below);
}

export function threadHandlers(messaging: MessagingServiceImpl): ThreadHandlers {
  return {
    /**
     * The team is trusted: anyone may read any thread. A call without a session marks it
     * read; a session does so only for a thread it owns, and not while the mesh is paused. A
     * private session holding a teammate's question marks it by replying, so a question read and
     * left still reaches the mesh window once that session goes. How far a session read is noted for
     * the thread's hand-over to it, if there is one, paused or not. `answerOnly` and `handedTask` are
     * about the whole thread, not this page, and are worked out before this read changes anything.
     * A closed asker's thread read by the mesh window is marked as in `inbox.get`.
     */
    'thread.get': (params, call) => {
      const threadId = internalId('thread', params.threadId);
      const thread = messaging.thread(threadId);
      let beforeSeq: number | null = null;
      if (params.beforeId) {
        beforeSeq = messaging.messages.seqOf(threadId, params.beforeId) ?? null;
        if (beforeSeq === null) {
          throw new MeshError('not_found', `Message ${params.beforeId} not found in this thread`);
        }
      }
      const rows = messaging.messages.recent(thread.id, params.limit, beforeSeq);
      const last = rows.at(-1);
      const paused = call.session !== null && messaging.deps.control.isPaused();
      if (paused) call.notes.push(PAUSED_NOTE);
      const marks = handedMarks(messaging, call.actor.id, call.session, thread.id);
      const mayMarkRead = mayMark(messaging, call, thread.id, paused);
      const messages = readMessages(messaging, call, thread.id, rows, paused);
      // Before the cursor moves: it tells which messages below the page this agent had read.
      notePage(messaging, call, thread.id, rows);
      if (last && mayMarkRead) messaging.reads.advance(thread.id, call.actor.id, last.seq);
      return { thread: messaging.summary(thread.id), messages, ...marks };
    },
    'thread.list': (params, call) => {
      const threads = messaging.threads.list({
        participant: listParticipant(params.participant, call.actor),
        kind: params.kind ?? null,
        openOnly: params.openOnly,
        limit: params.limit,
      });
      return { threads: messaging.summaries(threads) };
    },
    'thread.close': (params, call) => {
      const threadId = internalId('thread', params.threadId);
      messaging.thread(threadId);
      if (call.actor.kind !== 'human' && !messaging.isParticipant(threadId, call.actor.id)) {
        throw new MeshError('forbidden', 'Only participants or humans may close a thread');
      }
      return messaging.closeThread(threadId, call.actor.id);
    },
    /** Says in call notes what the result's `waiting`/`paused` mean, so every plugin version shows it. */
    'inbox.get': (params, call) => {
      const result = readInbox(
        messaging,
        call.actor.id,
        call.session,
        params.limit,
        params.perThread,
      );
      if (result.waiting > 0) {
        call.notes.push(
          `${result.waiting} team thread(s) are waiting for an active session of this agent; this session can't take them right now.`,
        );
      }
      if (result.paused) call.notes.push(PAUSED_NOTE);
      return result;
    },
    /** A pull session's poll (ADR 0008): counts only, nothing marked read. */
    'inbox.peek': (_params, call) => peekInbox(messaging, call.actor.id, call.session),
    /** What the plugin showed (status items ride along unread until then). */
    'messages.seen': (params, call) => {
      messaging.markSeen(call.actor.id, params.messageIds);
      return { ok: true };
    },
  };
}
