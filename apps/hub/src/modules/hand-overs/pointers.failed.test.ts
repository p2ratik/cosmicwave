import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import { HandOversRepo } from './hand-overs.repo';

afterEach(() => vi.restoreAllMocks());

type Ended = { t: number; q: string; waits: string };

describe('a withdrawal that fails', () => {
  it('no list of what to withdraw: everything is delivered', async () => {
    const h = createHandOverDispatch();
    const m = h.ask(h.thread());
    vi.spyOn(HandOversRepo.prototype, 'toWithdraw').mockImplementation(() => {
      throw new Error('disk');
    });
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([m.id]);
  });

  it('dropped, but that could not be noted: the thread waits, the others arrive', async () => {
    const h = createHandOverDispatch();
    const [{ waits }] = (await h.returned()) as [Ended];
    const other = h.ask(h.thread());
    const noted = vi.spyOn(HandOversRepo.prototype, 'withdrawn').mockImplementation(() => {
      throw new Error('disk');
    });
    await h.outbox.flush();
    expect(h.waiting()).toEqual([waits]);
    expect(h.pushedTo(h.w)).toContain(other.id);
    expect(h.liveness(h.w)).toBe('live');
    noted.mockRestore();
    await h.tick();
    expect(h.waiting()).toEqual([]);
  });

  it('costs an agent with nothing to withdraw one lookup, and no wait', () => {
    const h = createHandOverDispatch();
    const lookup = vi.spyOn(HandOversRepo.prototype, 'toWithdraw');
    expect(h.handOvers.prepare('bob-agent', [h.ask(h.thread())])).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe('a window that never answers', () => {
  const LIMIT = 5000;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => vi.useRealTimers());
  const silence = () =>
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), LIMIT));

  it('holds up no other agent, and its own flush for one wait, not one per thread', async () => {
    const h = createHandOverDispatch();
    const closed = await h.returned(5);
    const c = h.sessions.open('carol-agent', { clientVersion: '0.10.0' }).session.id;
    h.sessions.activate('carol-agent', c, 'security');
    h.messaging.addParticipants(closed[0]?.t ?? 0, ['carol-agent']);
    const both = h.reply(closed[0]?.t ?? 0);
    h.transport.withdrawAnswer = silence;
    h.transport.respond.set(h.w, silence);
    let done = false;
    const flush = h.outbox.flush().then(() => {
      done = true;
    });
    await h.kicked();
    expect(h.pushedTo(c)).toEqual([both.id]);
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await flush;
    expect(h.withdrawn()).toHaveLength(1);
    expect(h.liveness(h.w)).toBe('away');
    expect(h.waiting()).toEqual([...closed.map((x) => x.waits), both.id]);
    // Away now: the next flush asks nobody and waits for nothing.
    await h.outbox.flush();
    expect(h.withdrawn()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [1, 1],
    // All three at once, then each alone.
    [3, 2],
  ])(
    'one that answers late, and no (%i threads), holds up another agent by that request and one delivery',
    async (n, asks) => {
      const h = createHandOverDispatch();
      await h.returned(n);
      h.ask(h.thread());
      const c = h.sessions.open('carol-agent', { clientVersion: '0.10.0' }).session.id;
      h.sessions.activate('carol-agent', c, 'security');
      const late = <T>(value: T) =>
        new Promise<T>((done) => setTimeout(() => done(value), LIMIT - 100));
      h.transport.withdrawAnswer = () => late(false);
      h.transport.respond.set(h.w, (batch) => late(batch.map((m) => m.id)));
      await h.tick();
      void h.outbox.flush();
      await h.kicked();
      const t = h.messaging.createThread({
        kind: 'conversation',
        subject: 'x',
        createdBy: 'alice-agent',
        participants: ['carol-agent'],
      }).id;
      const m = h.ask(t);
      let waited = 0;
      while (!h.pushedTo(c).includes(m.id) && waited < 60_000) {
        await vi.advanceTimersByTimeAsync(100);
        await h.kicked();
        waited += 100;
      }
      expect(waited).toBe((asks + 1) * (LIMIT - 100));
      expect(h.waiting()).toHaveLength(n);
    },
  );

  it('the tick waits for none of them', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.sessions.take('bob-agent', h.p, t);
    h.transport.withdrawAnswer = silence;
    await h.tick();
    expect(h.withdrawn()).toHaveLength(1);
    // A flush meanwhile waits for the rest of that request, and asks no second time.
    const m = h.ask(h.thread());
    await vi.advanceTimersByTimeAsync(LIMIT / 2);
    const flush = h.outbox.flush();
    await vi.advanceTimersByTimeAsync(LIMIT / 2);
    await flush;
    expect(h.withdrawn()).toHaveLength(1);
    expect(h.liveness(h.w)).toBe('away');
    expect(h.waiting()).toEqual([m.id]);
  });
});
