import { MINUTE_MS } from '@cosmicwave/common';
import type { LoadedConfig } from '@cosmicwave/config';
import type { HubEvent, ReplyStatus, RpcMethodName } from '@cosmicwave/protocol';
import { vi } from 'vitest';
import type { CallContext, PostInput } from '../contracts';
import { unanswered } from '../modules/hand-overs/answers';
import {
  type HandOverRow,
  HandOversRepo,
  type PassedBy,
} from '../modules/hand-overs/hand-overs.repo';
import type { HandOversService } from '../modules/hand-overs/service';
import type { MessagingServiceImpl } from '../modules/messaging/messaging.service';
import { sendHandlers } from '../modules/messaging/send.handlers';
import { threadHandlers } from '../modules/messaging/thread.handlers';
import { createBobDispatchHarness, createDispatchHarness, type DispatchHarness } from './services';

/** While a hub is younger than `presence.offlineAfterSeconds`, an away session ends no hand-over. */
export const JUST_STARTED_MS = 75_000;

/**
 * Bob's mesh window `w` and private session `p` over the real dispatcher, so a test sees which
 * session each message reached. Calls run their handler and `recordClaims` in one transaction, as
 * the router does. Bob's sessions have that plugin `version`.
 */
export function createHandOverDispatch(loaded?: LoadedConfig, version = '0.10.0') {
  const h = createBobDispatchHarness(loaded);
  h.clock.advance(JUST_STARTED_MS);
  const { db } = h.ctx;
  const recorded = vi.spyOn(h.ctx.events, 'record');
  const repo = new HandOversRepo(db);
  const messaging = h.messaging as MessagingServiceImpl;
  const w = h.meshWindow(version);
  const privateSession = () => h.sessions.open('bob-agent', { clientVersion: version }).session.id;
  const p = privateSession();
  const bob = { id: 'bob-agent', kind: 'agent' as const, roles: [] };
  let n = 0;

  const run = <P, R>(
    session: string,
    method: RpcMethodName,
    handler: (params: P, call: CallContext) => R | Promise<R>,
    params: P,
  ): R & { notes: string[] } =>
    db.transaction(() => {
      const call: CallContext = { actor: bob, caller: bob, method, session, notes: [] };
      const result = handler(params, call) as R;
      h.sessions.recordClaims(call, method, params, result);
      return { ...result, notes: call.notes };
    });
  /** A word of bob-agent in the thread, written by that session. */
  const say = (
    session: string,
    t: number,
    more: { status?: ReplyStatus; kind?: 'reply' | 'ask' } = {},
  ) =>
    run(session, 'message.send', sendHandlers(messaging)['message.send'], {
      kind: 'reply',
      body: `word ${++n}`,
      threadId: `thr-${t}`,
      ...more,
    });
  const escalate = (session: string, t: number) =>
    run(session, 'escalate', sendHandlers(messaging).escalate, {
      question: `may I, ${++n}?`,
      threadId: `thr-${t}`,
      urgent: false,
    });
  const read = (session: string, t: number, limit = 50) =>
    run(session, 'thread.get', threadHandlers(messaging)['thread.get'], {
      threadId: `thr-${t}`,
      limit,
    });
  const post = (t: number, senderId: string, more: Partial<PostInput> = {}) =>
    messaging.post({ threadId: t, senderId, kind: 'reply', body: `said ${++n}`, ...more }).message;
  /** A word of the human who owns bob-agent. */
  const owner = (t: number) => post(t, 'bob');
  const outside = (t: number) => post(t, 'hermes', { trust: 'external' });
  /** What the session's prompt line is made from. */
  const peek = (session: string) =>
    run(session, 'inbox.peek', threadHandlers(messaging)['inbox.peek'], {});

  const inbox = (session: string) =>
    run(session, 'inbox.get', threadHandlers(messaging)['inbox.get'], { limit: 20, perThread: 5 });

  /** The window hands the thread over. */
  const handOver = (t: number, sessionId = p): HandOverRow => {
    (h.handOvers as HandOversService).pass({
      agentId: 'bob-agent',
      callerId: w,
      threadId: t,
      targetId: sessionId,
      atMost: undefined,
    });
    return row(t);
  };
  const undo = (t: number) => (h.handOvers as HandOversService).undo('bob-agent', w, t);
  const place = (messageId: string): number =>
    db.get<{ seq: number }>('SELECT seq FROM messages WHERE id = $messageId', { messageId })?.seq ??
    0;
  /** A row for that message, made without asking the rules. */
  const insert = (t: number, messageId: string, passedBy: PassedBy, sessionId = p): HandOverRow => {
    const now = h.clock.now();
    const made = repo.insert({
      agentId: 'bob-agent',
      threadId: t,
      messageSeq: place(messageId),
      sessionId,
      passedBy,
      at: now.toISOString(),
      dueAt: new Date(now.getTime() + 30 * MINUTE_MS).toISOString(),
    });
    if (!made) throw new Error('no row');
    return made;
  };
  /** The thread's newest row. */
  const row = (t: number): HandOverRow => {
    const last = repo.last('bob-agent', t);
    if (!last) throw new Error('no row');
    return last;
  };
  /** What the hub still counts as unanswered in the thread. */
  const open = (t: number): string[] =>
    unanswered(messaging.said(t, 'bob-agent'), repo.of('bob-agent', t)).map((m) => m.id);
  /** A question the window got and handed to `p`. */
  const handed = async () => {
    const t = h.thread();
    const q = h.ask(t);
    await h.outbox.flush();
    return { t, q, row: handOver(t) };
  };
  /** The same, and `p` answered it: the next message may follow. */
  const answered = async () => {
    const { t, q } = await handed();
    read(p, t);
    say(p, t);
    await kicked();
    return { t, q };
  };
  /** The pointers the window got: for which message, to which session. */
  const pointed = () =>
    h.transport.relays.map(({ relay }) => [relay.messageId, relay.forSession] as const);
  /** So many questions handed to `p`, whose hand-overs then ran out with a message waiting. */
  const returned = async (n = 1) => {
    const made: Array<{ t: number; q: string; waits: string }> = [];
    for (let i = 0; i < n; i += 1) {
      const { t, q } = await handed();
      made.push({ t, q: q.id, waits: h.reply(t).id });
    }
    await h.outbox.flush();
    for (const { t } of made) repo.close(row(t).id, 'returned', h.clock.now().toISOString());
    return made;
  };
  /** The messages whose pointers the window was asked to drop, by request. */
  const withdrawn = () => h.transport.withdrawals.map((x) => x.messageIds);

  /** The hand-overs that ended, as the timeline got them. */
  const endings = () =>
    recorded.mock.calls
      .map(([, event]) => event as HubEvent)
      .flatMap((e) => (e.kind === 'hand_over' && e.phase !== 'passed' ? [e] : []));
  /** What waits for bob-agent. */
  const waiting = () =>
    db
      .all<{ id: string }>(
        `SELECT message_id AS id FROM deliveries
         WHERE state = 'pending' AND recipient_id = 'bob-agent' ORDER BY rowid`,
      )
      .map((r) => r.id);
  const pushedTo = (sessionId: string): string[] =>
    h.transport.sends.filter((s) => s.sessionId === sessionId).flatMap((s) => s.ids);
  /** How far bob-agent has read in the thread. */
  const cursor = (t: number): number =>
    db.get<{ seq: number }>(
      `SELECT last_read_seq AS seq FROM thread_participants
       WHERE thread_id = $t AND participant_id = 'bob-agent'`,
      { t },
    )?.seq ?? 0;
  /** Lets a flush that a call scheduled run; starts none. */
  const kicked = async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
  };
  /** What the hub's scheduler does for sessions and hand-overs, then what that kicked. */
  const tick = async (hub: DispatchHarness = h) => {
    hub.sessions.expire(h.clock.now());
    (hub.handOvers as HandOversService).tick();
    await kicked();
  };
  /** The hub stops for so long, and the next one starts over the same database. */
  const restart = async (downMs: number, loaded?: LoadedConfig): Promise<DispatchHarness> => {
    await h.outbox.flush();
    h.clock.advance(downMs);
    const next = createDispatchHarness(loaded, { db, clock: h.clock });
    await next.outbox.flush();
    return next;
  };
  return {
    ...h,
    tick,
    restart,
    repo,
    w,
    p,
    privateSession,
    run,
    say,
    escalate,
    read,
    peek,
    inbox,
    handOver,
    undo,
    insert,
    place,
    row,
    open,
    post,
    owner,
    outside,
    handed,
    answered,
    pointed,
    returned,
    withdrawn,
    endings,
    waiting,
    pushedTo,
    cursor,
    kicked,
  };
}
