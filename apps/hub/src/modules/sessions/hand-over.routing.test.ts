import type { MeshMessage, RpcResult } from '@cosmicwave/protocol';
import { describe, expect, it, vi } from 'vitest';
import { JUST_STARTED_MS } from '../../testing/hand-over-dispatch';
import { createHandOverHub } from '../../testing/hand-over-hub';
import { createBobDispatchHarness } from '../../testing/services';
import { HandOversRepo } from '../hand-overs/hand-overs.repo';
import { ownerReader } from './readers';
import { type RouteInput, type RouteSession, routeDelivery } from './routing';

/** Bob's mesh window `w` got the question `q` in `t`, and handed it to his private session `p`. */
async function setup() {
  const h = createBobDispatchHarness();
  h.clock.advance(JUST_STARTED_MS);
  const repo = new HandOversRepo(h.ctx.db);
  const w = h.meshWindow('0.10.0');
  const p = h.sessions.open('bob-agent', { clientVersion: '0.10.0' }).session.id;
  const t = h.thread();
  const handOver = (threadId: number, message: MeshMessage) => {
    const { seq } = h.ctx.db.get<{ seq: number }>('SELECT seq FROM messages WHERE id = $id', {
      id: message.id,
    }) ?? { seq: 0 };
    const at = h.clock.now().toISOString();
    const row = repo.insert({
      agentId: 'bob-agent',
      threadId,
      messageSeq: seq,
      sessionId: p,
      passedBy: 'window',
      at,
      dueAt: at,
    });
    if (!row) throw new Error('no row');
    return row;
  };
  const q = h.ask(t);
  await h.outbox.flush();
  const row = handOver(t, q);
  /** A line of the hub's own that asks bob-agent for something. */
  const hubLine = () =>
    h.messaging.post({
      threadId: t,
      senderId: h.messaging.hubId,
      kind: 'system',
      system: true,
      deliveryClass: 'action',
      to: ['bob-agent'],
      body: 'a line of the hub',
    }).message;
  const child = () =>
    h.messaging.createThread({
      kind: 'conversation',
      subject: 'the same topic',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId: t,
    }).id;
  const pushedTo = (sessionId: string) =>
    h.transport.sends.filter((s) => s.sessionId === sessionId).flatMap((s) => s.ids);
  const holder = (threadId = t) => h.sessions.effectiveOwner(threadId, 'bob-agent');
  return { ...h, repo, w, p, t, q, row, handOver, hubLine, child, pushedTo, holder };
}

describe('a thread handed to a private session', () => {
  it("with a row open, a teammate's message and the hub's own line wait for the session", async () => {
    const h = await setup();
    const [r, line] = [h.reply(h.t), h.hubLine()];
    await h.outbox.flush();
    expect(h.pending()).toEqual([r.id, line.id]);
    expect(h.pushedTo(h.w)).toEqual([h.q.id]);
    expect(h.sessions.route('bob-agent', r)).toEqual({
      kind: 'wait',
      reason: `held for ${h.p} (inactive)`,
    });
    expect(h.holder()).toBe(h.p);
    // The window still owns the thread: a hand-over gives it to nobody.
    expect(h.sessions.ownerOf(h.t, 'bob-agent')).toBe(h.w);
  });

  it('what waited goes to the window once the row is closed', async () => {
    const h = await setup();
    const r = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pending()).toEqual([r.id]);
    h.repo.close(h.row.id, 'returned', h.clock.now().toISOString());
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([h.q.id, r.id]);
    expect(h.holder()).toBe(h.w);
  });

  it('a question asked under the thread goes to the window', async () => {
    const h = await setup();
    const child = h.child();
    const asked = h.ask(child);
    const r = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pending()).toEqual([r.id]);
    expect(h.pushedTo(h.w)).toEqual([h.q.id, asked.id]);
    expect(h.holder(child)).toBe(h.w);
  });

  it('the session went away: the next message goes to the window', async () => {
    const h = await setup();
    const waited = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pending()).toEqual([waited.id]);
    h.sessions.unreachable(h.p);
    const next = h.reply(h.t);
    await h.outbox.flush();
    // Between them the hub's own line: the hand-over ended with the session.
    expect(h.pushedTo(h.w)).toEqual([h.q.id, waited.id, expect.any(String), next.id]);
    const forBob =
      "SELECT 1 FROM deliveries WHERE state = 'pending' AND recipient_id = 'bob-agent'";
    expect(h.ctx.db.all(forBob)).toEqual([]);
    expect(h.holder()).toBe(h.w);
  });

  it('the dispatcher sends no second pointer for a handed thread', async () => {
    const h = await setup();
    const r = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pending()).toEqual([r.id]);
    expect(h.transport.relays).toEqual([]);
  });

  it('a row to a session that went away stops no pointer to another that took the thread', async () => {
    const h = await setup();
    const p2 = h.sessions.open('bob-agent', { clientVersion: '0.10.0' }).session.id;
    h.sessions.unreachable(h.p);
    await h.outbox.flush(); // The hub's line about that goes to the window.
    h.sessions.take('bob-agent', p2, h.t);
    const r = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pending()).toContain(r.id);
    expect(h.transport.relays.map(({ relay }) => [relay.messageId, relay.forSession])).toEqual([
      [r.id, p2],
    ]);
  });

  it("holds nothing back from a teammate's agent in the same thread", async () => {
    const h = await setup();
    h.messaging.addParticipants(h.t, ['carol-agent']);
    const c = h.sessions.open('carol-agent', { clientVersion: '0.10.0' }).session.id;
    h.sessions.activate('carol-agent', c, 'security');
    h.sessions.open('carol-agent', { clientVersion: '0.10.0' }); // A private one of hers.
    const r = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pushedTo(c)).toContain(r.id);
    expect(h.pushedTo(h.w)).toEqual([h.q.id]);
  });

  it('tells the readers that the session holds it by a hand-over, not as its owner', async () => {
    const h = await setup();
    const owner = ownerReader(h.sessions);
    const live = { active: false, liveness: 'live', question: true };
    expect(owner(h.t, 'bob-agent')).toEqual({ sessionId: h.p, handedOver: true, ...live });
    const [parent, own] = [h.thread(), h.thread()];
    h.sessions.take('bob-agent', h.p, parent);
    const under = h.messaging.createThread({
      kind: 'conversation',
      subject: 'x',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId: parent,
    }).id;
    h.ask(under);
    expect(owner(under, 'bob-agent')).toEqual({ sessionId: h.p, handedOver: false, ...live });
    h.sessions.take('bob-agent', h.w, own);
    expect(owner(own, 'bob-agent')).toMatchObject({ sessionId: h.w, handedOver: false });
  });

  it('an away session that owns the thread itself holds it as its owner', async () => {
    const h = await setup();
    h.sessions.open('bob-agent', { clientVersion: '0.10.0' }); // Another live private session.
    h.sessions.take('bob-agent', h.p, h.t);
    h.sessions.unreachable(h.p);
    expect(ownerReader(h.sessions)(h.t, 'bob-agent')).toMatchObject({
      sessionId: h.p,
      liveness: 'away',
      question: false,
      handedOver: false,
    });
  });

  it('costs one lookup a routed thread, and none without a private session', async () => {
    const h = await setup();
    const open = vi.spyOn(h.handOvers, 'open');
    const r = h.reply(h.t);
    h.sessions.route('bob-agent', r);
    expect(open).toHaveBeenCalledTimes(1);
    h.sessions.close('bob-agent', h.p);
    h.sessions.route('bob-agent', r);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('is so in the running hub, after a call of the window', async () => {
    const h = await createHandOverHub();
    try {
      const t = h.thread();
      const q = h.ask(t);
      await h.handOver(t, { sessionId: h.p });
      expect(h.sessions.effectiveOwner(t, 'bob-agent')).toBe(h.p);
      expect(h.sessions.route('bob-agent', q)).toMatchObject({ kind: 'wait' });
    } finally {
      await h.hub.stop();
    }
  });
});

describe('thread.search', () => {
  it('names a session that holds a thread itself, and not one it is handed to', async () => {
    const h = await createHandOverHub();
    try {
      const [handed, own] = [h.thread(), h.thread()];
      for (const t of [handed, own]) h.ask(t, { body: 'the walrus' });
      h.sessions.take('bob-agent', h.p, own);
      const heldBy = async () => {
        const found = await h.call('thread.search', { query: 'walrus' });
        const { threads } = found as RpcResult<'thread.search'>;
        return new Map(threads.map((f) => [f.thread.id, f.heldBy?.sessionId ?? null]));
      };
      await h.handOver(handed, { sessionId: h.p });
      expect(await heldBy()).toEqual(
        new Map([
          [`thr-${handed}`, null],
          [`thr-${own}`, h.p],
        ]),
      );
    } finally {
      await h.hub.stop();
    }
  });
});

describe('routeDelivery with handedTo', () => {
  const s = (id: string, over: Partial<RouteSession> = {}): RouteSession => ({
    id,
    active: true,
    liveness: 'live',
    delivery: 'push',
    repo: null,
    activatedAt: '2026-10-21T09:00:00Z',
    meshWindow: false,
    clientVersion: '0.10.0',
    ...over,
  });
  const w = s('w', { meshWindow: true });
  const input = (over: Partial<RouteInput>): RouteInput => ({
    sessions: [w],
    handedTo: 'p',
    threadOwner: null,
    parentOwner: null,
    taskOwner: null,
    picked: null,
    repo: null,
    released: null,
    heldQuestion: false,
    ...over,
  });

  // An open row to an away session: the hub has just started and may not have heard it yet.
  it.each(['live', 'away'] as const)(
    "comes before the thread's own owner and a session the sender picked, the session %s",
    (liveness) => {
      const sessions = [w, s('p', { active: false, liveness })];
      expect(routeDelivery(input({ sessions, threadOwner: 'w', picked: 'w' }))).toEqual({
        kind: 'wait',
        reason: 'held for p (inactive)',
      });
    },
  );

  it.each([
    ['active', [w, s('p')]],
    ['closed', [w]],
  ])('routes exactly as without it once that session is %s', (_how, sessions) => {
    for (const threadOwner of [null, 'w', 'p']) {
      const i = input({ sessions, threadOwner });
      expect(routeDelivery(i)).toEqual(routeDelivery({ ...i, handedTo: null }));
    }
  });
});
