import type { RpcParams, RpcResult } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';
import { SessionsRepo } from '../sessions/sessions.repo';

let h: HandOverHub;
beforeEach(async () => {
  h = await createHandOverHub();
});
afterEach(() => h.hub.stop());

const key = (t: number) => `thr-${t}`;
const read = (t: number, session: string | null, page: Partial<RpcParams<'thread.get'>> = {}) =>
  h.call('thread.get', { threadId: key(t), ...page }, { session }) as Promise<
    RpcResult<'thread.get'>
  >;
const inbox = (session: string) =>
  h.call('inbox.get', {}, { session }) as Promise<RpcResult<'inbox.get'>>;
const peek = (session: string) =>
  h.call('inbox.peek', {}, { session }) as Promise<RpcResult<'inbox.peek'>>;
const listed = async (session: string) => (await inbox(session)).threads.map((x) => x.thread.id);
/** How far an agent has read in the thread. */
const cursor = (t: number, agent = 'bob-agent') =>
  h.db.get<{ seq: number }>(
    'SELECT last_read_seq AS seq FROM thread_participants WHERE thread_id = $t AND participant_id = $agent',
    { t, agent },
  )?.seq;
/** How far the thread's newest hand-over says its session has read. */
const noted = () => h.rows().at(-1)?.read_seq;
/** A thread whose question the window got and handed to the private session `p`. */
const handed = async () => {
  const t = h.thread();
  const q = h.ask(t);
  h.messaging.markRead('bob-agent', [q.id]);
  await h.handOver(t, { sessionId: h.p });
  return { t, q };
};
const status = (t: number) => h.ask(t, { kind: 'reply', deliveryClass: 'status' });

describe('messages that wait for the session their thread is handed to', () => {
  it("the window's thread and inbox leave them unread, and so does the session's thread", async () => {
    const { t, q } = await handed();
    const next = h.ask(t);
    expect((await read(t, h.w)).messages.at(-1)?.id).toBe(next.id);
    const seen = await inbox(h.w);
    expect(seen.threads).toEqual([]);
    expect(seen.otherSessions).toEqual([{ threadId: key(t), sessionId: h.p, liveness: 'live' }]);
    expect(await peek(h.w)).toMatchObject({ threads: 0, actions: 0, waiting: 0, from: [] });
    expect((await read(t, h.p)).messages.at(-1)?.id).toBe(next.id);
    expect(cursor(t)).toBe(q.seq);
    expect(noted()).toBe(next.seq);
  });

  it("the session's inbox and peek leave them out, while a question under its own thread stays in", async () => {
    const { t, q } = await handed();
    h.ask(t);
    const own = h.thread();
    h.sessions.take('bob-agent', h.p, own);
    const under = h.thread('conversation', own);
    h.ask(under);
    const seen = await inbox(h.p);
    expect(seen.threads.map((x) => x.thread.id)).toEqual([key(under)]);
    expect([seen.otherSessions, seen.waiting, seen.remainingThreads]).toEqual([[], 0, 0]);
    expect(await peek(h.p)).toMatchObject({ threads: 1, actions: 1 });
    expect([cursor(t), cursor(under)]).toEqual([q.seq, 0]);
  });

  it('stay unread though the session owns the thread itself', async () => {
    const { t, q } = await handed();
    const next = h.ask(t);
    // Not by `take`, which ends the hand-over: a resumed conversation gets back what it owned.
    new SessionsRepo(h.db).setOwner(t, 'bob-agent', h.p, h.clock.now().toISOString());
    await read(t, h.p);
    expect(await listed(h.p)).toEqual([]);
    expect(cursor(t)).toBe(q.seq);
    expect(noted()).toBe(next.seq);
  });

  it("are named, not listed, in another private session's inbox, and its read notes nothing", async () => {
    const { t, q } = await handed();
    h.ask(t);
    const other = await h.session();
    await read(t, other);
    expect(await inbox(other)).toMatchObject({
      threads: [],
      otherSessions: [{ threadId: key(t), sessionId: h.p }],
    });
    expect([cursor(t), noted()]).toEqual([q.seq, 0]);
  });

  it('reading while paused is remembered, and marks nothing', async () => {
    const { t, q } = await handed();
    const next = h.ask(t);
    h.hub.services.control.pause('aheen', null);
    await read(t, h.p);
    expect([cursor(t), noted()]).toEqual([q.seq, next.seq]);
  });

  it('are not passed by a status item reported as shown', async () => {
    const { t, q } = await handed();
    const first = status(t);
    const second = status(t);
    for (const session of [h.w, h.p]) {
      await h.call('messages.seen', { messageIds: [second.id] }, { session });
    }
    expect(cursor(t)).toBe(q.seq);
    await h.undo(t);
    await h.call('messages.seen', { messageIds: [first.id, second.id] });
    expect(cursor(t)).toBe(second.seq);
  });

  it("change nothing for a teammate's reading in the same thread", async () => {
    const { t } = await handed();
    h.messaging.addParticipants(t, ['carol-agent']);
    const c = h.activate(await h.session('carol-agent'), 'carol-agent');
    h.sessions.take('carol-agent', c, t);
    const next = h.ask(t);
    const as = { caller: 'carol-agent', session: c };
    const seen = (await h.call('inbox.get', {}, as)) as RpcResult<'inbox.get'>;
    expect(seen.threads.map((x) => x.thread.id)).toEqual([key(t)]);
    expect(cursor(t, 'carol-agent')).toBe(next.seq);
    const last = h.ask(t);
    await h.call('thread.get', { threadId: key(t) }, as);
    expect(cursor(t, 'carol-agent')).toBe(last.seq);
    expect(noted()).toBe(0);
  });

  it('are read as ever once the hand-over ended, and a late read of the session is still noted', async () => {
    const { t, q } = await handed();
    const next = h.ask(t);
    await h.undo(t);
    await read(t, h.p);
    expect([cursor(t), noted()]).toEqual([q.seq, next.seq]);
    expect(await listed(h.w)).toEqual([key(t)]);
    expect(cursor(t)).toBe(next.seq);
  });
});

describe('how far the session is noted to have read', () => {
  it('reading an older page does not count as reading the newest', async () => {
    const { t, q } = await handed();
    const [second, third] = [h.ask(t), h.ask(t)];
    await read(t, h.p, { beforeId: second.id });
    // Up to where that page ends: the line that said the question was passed on.
    expect(noted()).toBeGreaterThanOrEqual(q.seq);
    expect(noted()).toBeLessThan(second.seq);
    await read(t, h.p, { beforeId: third.id });
    expect(noted()).toBe(second.seq);
  });

  it('of more messages than a page, the newest page alone counts for nothing', async () => {
    const { t } = await handed();
    const more = Array.from({ length: 6 }, () => h.ask(t));
    const page = (beforeId?: string) => read(t, h.p, { limit: 3, ...(beforeId && { beforeId }) });
    await page();
    expect(noted()).toBe(0);
    // Now the older ones, back to the first.
    await page(more[3]?.id);
    expect(noted()).toBe(0);
    await page(more[0]?.id);
    expect(noted()).toBeLessThan(more[0]?.seq ?? 0);
    // What it was shown above a gap is not remembered: it counts when it is read again in order.
    await page(more[3]?.id);
    expect(noted()).toBe(more[2]?.seq);
    await page();
    expect(noted()).toBe(more[5]?.seq);
  });

  it('in a long thread, what this agent had read and answered before is no gap', async () => {
    const t = h.thread();
    const old = [h.ask(t), h.ask(t), h.ask(t)];
    h.messaging.post({ threadId: t, senderId: 'bob-agent', kind: 'reply', body: 'done' });
    const q = h.ask(t);
    h.messaging.markRead(
      'bob-agent',
      [...old, q].map((m) => m.id),
    );
    await h.handOver(t, { sessionId: h.p });
    const { messages } = await read(t, h.p, { limit: 2 });
    expect(messages[0]?.id).toBe(q.id);
    expect(noted()).toBeGreaterThan(q.seq);
  });

  it('a question the window had read but nobody answered is a gap', async () => {
    const t = h.thread();
    const [missed, q] = [h.ask(t), h.ask(t)];
    h.messaging.markRead('bob-agent', [missed.id, q.id]);
    await h.handOver(t, { sessionId: h.p });
    const { messages } = await read(t, h.p, { limit: 2 });
    expect(messages[0]?.id).toBe(q.id);
    expect(noted()).toBe(0);
    await read(t, h.p);
    expect(noted()).toBeGreaterThan(q.seq);
  });

  it('a message this agent has not read is a gap, though something was said after it', async () => {
    const t = h.thread();
    const missed = h.ask(t);
    h.messaging.post({ threadId: t, senderId: 'bob-agent', kind: 'reply', body: 'crossed it' });
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await read(t, h.p, { limit: 2 });
    expect([cursor(t), noted()]).toEqual([0, 0]);
    const { messages } = await read(t, h.p);
    expect(messages[0]?.id).toBe(missed.id);
    expect(noted()).toBeGreaterThan(missed.seq);
  });

  // `system` only skips the limits.
  const answered = (t: number) =>
    h.messaging.post({
      threadId: t,
      senderId: 'bob-agent',
      kind: 'reply',
      body: 'done',
      system: true,
    });
  const amongOthers = (t: number, count: number) => {
    for (let i = 0; i < count; i++) h.ask(t, { to: ['carol-agent'], system: true });
  };
  /** The window read all of the thread, and handed its newest question over. */
  const passNewest = async (t: number) => {
    const q = h.ask(t, { system: true });
    h.messaging.markRead('bob-agent', [q.id]);
    await h.handOver(t, { sessionId: h.p });
    return q;
  };

  it('what others said to each other below the page is no gap', async () => {
    const t = h.thread();
    h.ask(t);
    answered(t);
    amongOthers(t, 35);
    const q = await passNewest(t);
    const { messages } = await read(t, h.p, { limit: 30 });
    expect(messages.map((m) => m.id)).toContain(q.id);
    expect(noted()).toBeGreaterThan(q.seq);
  });

  it('an older question nobody answered, below what others said, is a gap until it is shown', async () => {
    const t = h.thread();
    h.ask(t);
    answered(t);
    h.ask(t);
    amongOthers(t, 35);
    const q = await passNewest(t);
    await read(t, h.p, { limit: 30 });
    expect(noted()).toBe(0);
    await read(t, h.p, { limit: 200 });
    expect(noted()).toBeGreaterThan(q.seq);
  });

  it('an open question the session was shown on an earlier page is no gap', async () => {
    const t = h.thread();
    h.ask(t);
    const after = h.ask(t, { to: ['carol-agent'] });
    amongOthers(t, 35);
    const q = await passNewest(t);
    await read(t, h.p, { beforeId: after.id });
    expect(noted()).toBeLessThan(after.seq);
    await read(t, h.p, { limit: 30 });
    expect(noted()).toBeGreaterThan(q.seq);
  });

  it('in a thread longer than the hub looks back, an old open question is a gap', async () => {
    const t = h.thread();
    h.ask(t);
    amongOthers(t, 210);
    await passNewest(t);
    await read(t, h.p, { limit: 200 });
    expect(noted()).toBe(0);
  });

  it('in such a thread, an answer within the part looked at shows that nothing older is open', async () => {
    const t = h.thread();
    h.ask(t);
    amongOthers(t, 100);
    answered(t);
    amongOthers(t, 110);
    const q = await passNewest(t);
    await read(t, h.p, { limit: 30 });
    expect(noted()).toBeGreaterThan(q.seq);
  });

  it('in such a thread, an answer older than that part is not seen, so the page counts for nothing', async () => {
    const t = h.thread();
    h.ask(t);
    answered(t);
    amongOthers(t, 210);
    await passNewest(t);
    await read(t, h.p, { limit: 200 });
    expect(noted()).toBe(0);
  });
});
