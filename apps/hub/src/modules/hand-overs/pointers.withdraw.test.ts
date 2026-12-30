import { describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

type Ended = { t: number; q: string; waits: string };

describe("taking a hand-over's pointer back", () => {
  it('take, with nothing waiting: the pointer is withdrawn at the next tick', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.sessions.take('bob-agent', h.p, t);
    await h.kicked();
    expect(h.withdrawn()).toEqual([]);
    await h.tick();
    expect(h.transport.withdrawals).toEqual([
      { agentId: 'bob-agent', sessionId: h.w, messageIds: [q.id] },
    ]);
    await h.tick();
    expect(h.withdrawn()).toHaveLength(1);
  });

  it('the window answered itself: withdrawn', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.say(h.w, t);
    await h.tick();
    expect(h.withdrawn()).toEqual([[q.id]]);
  });

  it('the window called it off after the hub had sent the pointer again: withdrawn', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.control.pause('alice', null);
    await h.tick();
    h.control.resume('alice');
    await h.tick();
    expect(h.transport.relays).toHaveLength(1);
    const waits = h.reply(t);
    let sends = -1;
    h.transport.withdrawAnswer = async () => {
      sends = h.pushedTo(h.w).length;
      return true;
    };
    h.undo(t);
    await h.kicked();
    expect(h.withdrawn()).toEqual([[q.id]]);
    expect(sends).toBe(1);
    expect(h.pushedTo(h.w)).toEqual([q.id, waits.id]);
  });

  it('goes during a pause too', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.control.pause('alice', null);
    h.sessions.take('bob-agent', h.p, t);
    await h.tick();
    expect(h.withdrawn()).toEqual([[q.id]]);
    expect(h.transport.relays).toEqual([]);
  });

  it('a row that closed while the window slept is withdrawn before anything else is delivered', async () => {
    const h = createHandOverDispatch();
    const [{ q, waits }] = (await h.returned()) as [Ended];
    const other = h.ask(h.thread());
    h.sessions.unreachable(h.w);
    await h.tick();
    expect(h.withdrawn()).toEqual([]);
    const before = h.transport.sends.length;
    let sends = -1;
    h.transport.withdrawAnswer = async () => {
      sends = h.transport.sends.length;
      return true;
    };
    h.sessions.touch('bob-agent', h.w);
    await h.kicked();
    expect(h.withdrawn()).toEqual([[q]]);
    expect(sends).toBe(before);
    expect(h.pushedTo(h.w)).toEqual(expect.arrayContaining([waits, other.id]));
  });

  it('the same message can then be handed over again', async () => {
    const h = createHandOverDispatch();
    const [{ t, q }] = (await h.returned()) as [Ended];
    h.insert(t, q, 'hub');
    h.transport.withdrawAnswer = false;
    await h.tick();
    // It names that very message: sent now, the new pointer would be dropped with the old one.
    expect(h.transport.relays).toEqual([]);
    h.transport.withdrawAnswer = true;
    await h.tick();
    await h.tick();
    expect(h.transport.relays.map(({ relay }) => relay.messageId)).toEqual([q]);
    const asked = h.withdrawn().length;
    await h.tick();
    expect(h.withdrawn()).toHaveLength(asked);
  });

  it('a file in use holds back its thread, and every other thread arrives', async () => {
    const h = createHandOverDispatch();
    const [a, b] = (await h.returned(2)) as [Ended, Ended];
    h.transport.withdrawAnswer = async (ids) => !ids.includes(a.q);
    const other = h.ask(h.thread());
    await h.outbox.flush();
    expect(h.waiting()).toEqual([a.waits]);
    expect(h.pushedTo(h.w)).toEqual(expect.arrayContaining([b.waits, other.id]));
    expect([a, b].map(({ t }) => h.row(t).withdraw)).toEqual([1, 0]);
    expect(h.liveness(h.w)).toBe('live');
    await h.kicked();
    h.transport.withdrawAnswer = true;
    await h.tick();
    expect(h.waiting()).toEqual([]);
    expect(h.pushedTo(h.w)).toContain(a.waits);
  });

  it('a file in use is asked about again at the next tick, not by every flush', async () => {
    const h = createHandOverDispatch();
    const [{ waits }] = (await h.returned()) as [Ended];
    h.transport.withdrawAnswer = false;
    await h.outbox.flush();
    const other = h.ask(h.thread());
    await h.outbox.flush();
    expect(h.withdrawn()).toHaveLength(1);
    expect(h.waiting()).toEqual([waits]);
    expect(h.pushedTo(h.w)).toContain(other.id);
    await h.tick();
    expect(h.withdrawn()).toHaveLength(2);
  });

  it('a freed file arrives though every tick meets a request for another thread', async () => {
    const h = createHandOverDispatch();
    const [{ waits }] = (await h.returned()) as [Ended];
    h.transport.withdrawAnswer = false;
    await h.outbox.flush();
    for (let i = 0; i < 2; i += 1) {
      const { t } = await h.handed();
      const answer = Promise.withResolvers<boolean>();
      h.transport.withdrawAnswer = () => answer.promise;
      h.say(h.w, t);
      await h.kicked();
      await h.tick();
      answer.resolve(true);
      await h.kicked();
    }
    expect(h.pushedTo(h.w)).toContain(waits);
  });

  it('a 0.9.0 window delays nothing; the next newer one is asked first', async () => {
    const h = createHandOverDispatch();
    const [{ t, q, waits }] = (await h.returned()) as [Ended];
    h.sessions.close('bob-agent', h.w);
    const old = h.meshWindow('0.9.0');
    await h.tick();
    expect(h.pushedTo(old)).toContain(waits);
    expect(h.withdrawn()).toEqual([]);
    expect(h.row(t).withdraw).toBe(1);
    h.sessions.close('bob-agent', old);
    const next = h.meshWindow('0.10.0');
    await h.tick();
    expect(h.transport.withdrawals).toEqual([
      { agentId: 'bob-agent', sessionId: next, messageIds: [q] },
    ]);
  });

  it('names at most 100 messages at a time', async () => {
    const h = createHandOverDispatch();
    const t = h.thread();
    for (let i = 0; i < 101; i += 1) {
      // The hub's own posts are not counted against the thread's limit.
      const { message } = h.messaging.post({
        threadId: t,
        senderId: h.messaging.hubId,
        kind: 'system',
        system: true,
        to: ['bob-agent'],
        body: `line ${i}`,
      });
      const row = h.insert(t, message.id, 'hub');
      h.repo.close(row.id, 'returned', h.clock.now().toISOString());
    }
    await h.outbox.flush();
    expect(h.withdrawn().map((ids) => ids.length)).toEqual([100, 1]);
    expect(h.repo.toWithdraw()).toEqual([]);
  });
});

describe('a flush that waits for a withdrawal', () => {
  /** One withdrawal on the way, and a second thread `p` holds with a message waiting. */
  const waitingFlush = async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    const more = h.reply(t);
    const [old] = (await h.returned()) as [Ended];
    const answer = Promise.withResolvers<boolean>();
    h.transport.withdrawAnswer = () => answer.promise;
    const flush = h.outbox.flush();
    await h.kicked();
    expect(h.withdrawn()).toEqual([[old.q]]);
    const done = async () => {
      answer.resolve(true);
      h.transport.withdrawAnswer = true;
      await flush;
      await h.tick();
    };
    return { ...h, old, t, more, done };
  };

  it('the session answers while the flush waits for a withdrawal: its message goes to nobody a second time, and no new row is made', async () => {
    const h = await waitingFlush();
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    expect(h.row(h.t).ended).toBe('answered');
    await h.done();
    expect(h.transport.sends.flatMap((s) => s.ids)).not.toContain(h.more.id);
    expect(h.waiting()).toEqual([]);
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(1);
  });

  it('what the window reads meanwhile is not pushed to it again', async () => {
    const h = await waitingFlush();
    h.messaging.markRead('bob-agent', [h.old.waits]);
    await h.done();
    expect(h.pushedTo(h.w)).not.toContain(h.old.waits);
  });

  it('a hand-over that ends meanwhile is withdrawn before its message goes', async () => {
    const h = await waitingFlush();
    h.sessions.close('bob-agent', h.p);
    await h.done();
    expect(h.pushedTo(h.w)).toContain(h.more.id);
    expect(h.withdrawn()).toHaveLength(2);
    expect(h.row(h.t).withdraw).toBe(0);
  });

  it('a pause meanwhile: nothing is sent until the resume', async () => {
    const h = await waitingFlush();
    const before = h.transport.sends.length;
    h.control.pause('alice', null);
    await h.done();
    expect(h.transport.sends).toHaveLength(before);
    h.control.resume('alice');
    await h.kicked();
    expect(h.pushedTo(h.w)).toContain(h.old.waits);
  });

  it('the tick asks at the same time: one request', async () => {
    const h = await waitingFlush();
    await h.tick();
    expect(h.withdrawn()).toHaveLength(1);
    await h.done();
    expect(h.withdrawn()).toHaveLength(1);
  });
});
