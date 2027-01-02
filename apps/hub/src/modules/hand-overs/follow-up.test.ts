import type { HubEvent } from '@cosmicwave/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

type Harness = ReturnType<typeof createHandOverDispatch>;

/** The hub's own lines in the thread. */
const hubLines = (h: Harness, t: number) =>
  h.messaging.said(t, 'bob-agent').filter((m) => m.from === h.messaging.hubId).length;
/** A question `p` answered, and what the thread held then. */
const answered = async () => {
  const h = createHandOverDispatch();
  const { t, q } = await h.answered();
  return { ...h, t, q };
};
const everywhere = (h: Harness) => h.transport.sends.flatMap((s) => s.ids);

describe('the next messages of a thread go to the session that answered', () => {
  it("the next question goes to the same session, with no push to the window's model but the pointer", async () => {
    const h = await answered();
    const recorded = vi.spyOn(h.ctx.events, 'record');
    const [sends, lines] = [h.transport.sends.length, hubLines(h, h.t)];
    const next = h.reply(h.t);
    await h.outbox.flush();
    expect(h.row(h.t)).toMatchObject({
      passed_by: 'hub',
      message_seq: h.place(next.id),
      session_id: h.p,
      ended: null,
    });
    expect(h.transport.relays).toEqual([
      {
        agentId: 'bob-agent',
        sessionId: h.w,
        relay: {
          type: 'relay',
          threadId: `thr-${h.t}`,
          messageId: next.id,
          from: 'alice-agent',
          forSession: h.p,
          handOver: { returnMinutes: 30 },
        },
      },
    ]);
    const passed = recorded.mock.calls
      .map(([, event]) => event as HubEvent)
      .filter((e) => e.kind === 'hand_over' && e.phase === 'passed');
    expect(passed.slice(1)).toMatchObject([
      { source: 'hub', by: 'hub', phase: 'passed', message: next.id, session: h.p },
    ]);
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    await h.outbox.flush();
    await h.tick();
    expect(h.row(h.t).ended).toBe('answered');
    expect(h.transport.sends).toHaveLength(sends);
    expect(hubLines(h, h.t)).toBe(lines);
    expect(h.waiting()).toEqual([]);
    expect(h.pointed()).toHaveLength(1);
  });

  it('three messages go as one', async () => {
    const h = await answered();
    h.reply(h.t);
    h.ask(h.t);
    const last = h.reply(h.t);
    await h.outbox.flush();
    expect(h.pointed()).toEqual([[last.id, h.p]]);
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(2);
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    await h.outbox.flush();
    expect(h.waiting()).toEqual([]);
    expect(everywhere(h)).toEqual([h.q.id]);
  });

  it('a follow-up while the session answers goes right after', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.read(h.p, t);
    const next = h.reply(t);
    await h.outbox.flush();
    expect(h.pointed()).toEqual([]);
    h.say(h.p, t);
    // No tick: the answer itself starts it, once the window dropped the last pointer.
    await h.kicked();
    expect(h.withdrawn()).toEqual([[q.id]]);
    expect(h.pointed()).toEqual([[next.id, h.p]]);
    expect(everywhere(h)).toEqual([q.id]);
  });

  it('an ask posted into the thread follows too', async () => {
    const h = await answered();
    const next = h.ask(h.t);
    await h.outbox.flush();
    expect(h.pointed()).toEqual([[next.id, h.p]]);
    expect(everywhere(h)).toEqual([h.q.id]);
  });

  it("another teammate's message follows as well", async () => {
    const h = await answered();
    h.messaging.addParticipants(h.t, ['carol-agent']);
    const next = h.post(h.t, 'carol-agent');
    await h.outbox.flush();
    expect(h.pointed()).toEqual([[next.id, h.p]]);
    expect(everywhere(h)).toEqual([h.q.id]);
  });

  it("a private session cannot be chosen by a message's toSession", async () => {
    const h = await answered();
    const other = h.privateSession();
    const next = h.ask(h.t, { session: other });
    const elsewhere = h.ask(h.thread(), { session: other });
    await h.outbox.flush();
    expect(h.pointed()).toEqual([[next.id, h.p]]);
    expect(h.pushedTo(h.w)).toEqual([h.q.id, elsewhere.id]);
    expect(h.pushedTo(other)).toEqual([]);
  });

  it('working or info alone goes as today', async () => {
    const h = await answered();
    const items = [h.reply(h.t, 'working'), h.reply(h.t, 'info')].map((m) => m.id);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([h.q.id, ...items]);
    expect(h.pointed()).toEqual([]);
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(1);
  });

  it('what others said to each other below the page the session read is no gap', async () => {
    const h = await answered();
    for (let i = 0; i < 35; i += 1) {
      h.post(h.t, 'alice-agent', { to: ['carol-agent'], system: true });
    }
    const next = h.post(h.t, 'alice-agent', { to: ['bob-agent'], system: true });
    await h.outbox.flush();
    expect(h.row(h.t).passed_by).toBe('hub');
    h.read(h.p, h.t, 30);
    expect(h.row(h.t).read_seq).toBe(h.place(next.id));
    h.say(h.p, h.t);
    await h.outbox.flush();
    expect(h.row(h.t).ended).toBe('answered');
    expect(h.waiting()).toEqual([]);
  });

  it("a teammate's message below that page is a gap still", async () => {
    const h = await answered();
    const hidden = h.reply(h.t);
    for (let i = 0; i < 35; i += 1) {
      h.post(h.t, 'alice-agent', { to: ['carol-agent'], system: true });
    }
    h.post(h.t, 'alice-agent', { to: ['bob-agent'], system: true });
    await h.outbox.flush();
    h.read(h.p, h.t, 30);
    expect(h.row(h.t).read_seq).toBe(0);
    h.read(h.p, h.t);
    expect(h.row(h.t).read_seq).toBeGreaterThan(h.place(hidden.id));
  });
});

describe('what a flush writes, it decides from the state of that moment', () => {
  it('the owner writes while a pointer is still unsent: it is withdrawn in the same flush, before the owner’s message arrives', async () => {
    const h = await answered();
    h.transport.relayAnswer = () => Promise.reject(new Error('timeout'));
    const next = h.reply(h.t).id;
    await h.outbox.flush();
    await h.kicked();
    expect(h.row(h.t)).toMatchObject({ passed_by: 'hub', ended: null, pointer_at: null });
    const word = h.owner(h.t).id;
    let sent: string[] = [];
    h.transport.withdrawAnswer = async () => {
      sent = h.pushedTo(h.w);
      return true;
    };
    await h.outbox.flush();
    expect(h.withdrawn().at(-1)).toEqual([next]);
    expect(sent).toEqual([h.q.id]);
    expect(h.pushedTo(h.w)).toEqual([h.q.id, next, word]);
    expect(h.row(h.t)).toMatchObject({ ended: 'owner', withdraw: 0 });
  });

  /** `p` answered with the next message waiting, and the flush waits for the withdrawal. */
  const whileWaiting = async (meanwhile: (h: Harness, t: number, next: string) => void) => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.read(h.p, t);
    const next = h.reply(t).id;
    const answer = Promise.withResolvers<boolean>();
    h.transport.withdrawAnswer = () => answer.promise;
    h.say(h.p, t);
    await h.kicked();
    expect(h.withdrawn()).toEqual([[q.id]]);
    meanwhile(h, t, next);
    h.transport.withdrawAnswer = true;
    answer.resolve(true);
    await h.outbox.flush();
    await h.kicked();
    return { ...h, t, q, next };
  };

  it.each<[string, (h: Harness, t: number, next: string) => void]>([
    ['the owner writes', (h, t) => h.owner(t)],
    ['something external comes', (h, t) => h.outside(t)],
    ['the session closes', (h) => h.sessions.close('bob-agent', h.p)],
    ['the window takes the thread', (h, t) => h.sessions.take('bob-agent', h.w, t)],
  ])('%s during the wait: no row, and all of it goes to the window', async (_what, meanwhile) => {
    const h = await whileWaiting(meanwhile);
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(1);
    expect(h.pointed()).toEqual([]);
    expect(h.pushedTo(h.w).slice(0, 2)).toEqual([h.q.id, h.next]);
    expect(h.waiting()).toEqual([]);
  });

  it('a message that comes during the wait goes along, under one row', async () => {
    let newest = '';
    const h = await whileWaiting((x, t) => {
      newest = x.reply(t).id;
    });
    expect(h.pointed()).toEqual([[newest, h.p]]);
    expect(h.waiting()).toEqual([h.next, newest]);
  });

  it('while the window cannot drop the last pointer, no row is written', async () => {
    const h = await answered();
    h.reply(h.t);
    await h.outbox.flush();
    h.transport.withdrawAnswer = false;
    h.read(h.p, h.t);
    const next = h.reply(h.t).id;
    h.say(h.p, h.t);
    await h.kicked();
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(2);
    expect(h.waiting()).toEqual([next]);
    h.transport.withdrawAnswer = true;
    await h.tick();
    expect(h.pointed().at(-1)).toEqual([next, h.p]);
  });

  it('a pause during the wait: nothing is written until the resume', async () => {
    const h = await whileWaiting((x) => x.control.pause('alice', null));
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(1);
    h.control.resume('alice');
    await h.kicked();
    expect(h.pointed()).toEqual([[h.next, h.p]]);
  });

  it('while paused nothing is written, neither a new row nor an ending', async () => {
    const h = await answered();
    const open = await h.handed();
    const waiting = [h.ask(h.t), { ...h.owner(open.t), class: 'action' as const }];
    h.control.pause('alice', null);
    expect(h.handOvers.prepare('bob-agent', waiting)).toBeNull();
    expect(h.row(h.t).passed_by).toBe('window');
    expect(h.row(open.t).ended).toBeNull();
  });

  it("one thread's failure stops no other: its message goes to the window", async () => {
    const h = createHandOverDispatch();
    const [a, b] = [await h.answered(), await h.answered()];
    const [broken, next] = [h.reply(a.t), h.reply(b.t)];
    const said = h.messaging.said.bind(h.messaging);
    vi.spyOn(h.messaging, 'said').mockImplementation((t, agent) => {
      if (t === a.t) throw new Error('unreadable');
      return said(t, agent);
    });
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([a.q.id, b.q.id, broken.id]);
    expect(h.pointed()).toEqual([[next.id, h.p]]);
  });

  it('100 threads never handed over: no more than one extra query each', async () => {
    const queries = async (without: boolean) => {
      const h = createHandOverDispatch();
      if (without) vi.spyOn(h.handOvers, 'prepare').mockReturnValue(null);
      for (let i = 0; i < 100; i += 1) h.ask(h.thread(), {});
      const spies = (['get', 'all', 'run'] as const).map((name) => vi.spyOn(h.ctx.db, name));
      await h.outbox.flush();
      expect(h.pushedTo(h.w)).toHaveLength(100);
      return spies.reduce((n, spy) => n + spy.mock.calls.length, 0);
    };
    // And two for the agent: whether the mesh is paused, and whether a pointer must be withdrawn.
    expect((await queries(false)) - (await queries(true))).toBeLessThanOrEqual(102);
  });
});
