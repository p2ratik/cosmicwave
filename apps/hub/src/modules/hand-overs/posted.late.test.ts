import type { HandOverEnding } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

describe('a word of the session after its hand-over ended without its answer', () => {
  it.each<HandOverEnding>(['returned', 'gone', 'refused', 'owner', 'external', 'level'])(
    '%s: its place is noted on that row, once, and nothing else there changes',
    async (ended) => {
      const h = createHandOverDispatch();
      const { t, q, row } = await h.handed();
      h.read(h.p, t);
      h.repo.close(row.id, ended, h.clock.now().toISOString());
      const closed = h.row(t);
      h.say(h.p, t, { status: 'info' });
      h.escalate(h.p, t);
      expect(h.row(t)).toEqual(closed);
      h.clock.advance(1000);
      const { messageId } = h.say(h.p, t);
      h.say(h.p, t);
      expect(h.row(t)).toEqual({ ...closed, answer_seq: h.place(messageId) });
      expect([h.cursor(t), h.endings()]).toEqual([h.place(q.id), []]);
    },
  );

  it('taken by the window: noted too, so it does not answer what the session never saw', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.sessions.take('bob-agent', h.w, t);
    h.clock.advance(1000);
    const next = h.ask(t);
    const { messageId } = h.say(h.p, t);
    expect(h.row(t)).toMatchObject({ ended: 'taken', answer_seq: h.place(messageId) });
    expect(h.open(t)).toEqual([next.id]);
  });

  it('taken by the session itself: it speaks as the owner, and nothing is noted', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.sessions.take('bob-agent', h.p, t);
    const taken = h.row(t);
    h.say(h.p, t);
    expect(h.row(t)).toEqual(taken);
    expect(h.open(t)).toEqual([]);
  });

  it.each(['window', 'hub'] as const)(
    'declined late, on a row made by the %s: noted, and as much an answer as in time',
    async (passedBy) => {
      const reached = async (late: boolean) => {
        const h = createHandOverDispatch();
        const t = h.thread();
        const q = h.ask(t);
        const row = h.insert(t, q.id, passedBy);
        h.read(h.p, t);
        if (late) h.repo.close(row.id, 'returned', h.clock.now().toISOString());
        h.clock.advance(1000);
        const { messageId } = h.say(h.p, t, { status: 'declined' });
        expect(h.row(t).answer_seq).toBe(h.place(messageId));
        return h.open(t).length;
      };
      const open = passedBy === 'hub' ? 1 : 0;
      expect([await reached(false), await reached(true)]).toEqual([open, open]);
    },
  );

  it.each<HandOverEnding>(['window', 'over'])('%s: nothing is noted', async (ended) => {
    const h = createHandOverDispatch();
    const { t, row } = await h.handed();
    h.read(h.p, t);
    h.repo.close(row.id, ended, h.clock.now().toISOString(), ended === 'window' ? row.id : null);
    const closed = h.row(t);
    h.say(h.p, t);
    expect(h.row(t)).toEqual(closed);
  });

  it('is noted there also when that session was activated and ends a newer hand-over', async () => {
    const h = createHandOverDispatch();
    const { t, row } = await h.handed();
    h.read(h.p, t);
    h.repo.close(row.id, 'gone', h.clock.now().toISOString());
    h.ask(t);
    await h.outbox.flush();
    h.handOver(t, h.privateSession());
    h.sessions.activate('bob-agent', h.p, 'web client');
    const at = h.place(h.say(h.p, t).messageId);
    expect(h.repo.of('bob-agent', t).map((r) => [r.ended, r.answer_seq])).toEqual([
      ['gone', at],
      ['window', at],
    ]);
  });

  it('is not a word added after it answered the next question', async () => {
    const h = createHandOverDispatch();
    const { t, row } = await h.handed();
    h.repo.close(row.id, 'returned', h.clock.now().toISOString());
    h.ask(t);
    await h.outbox.flush();
    h.handOver(t);
    h.read(h.p, t);
    h.say(h.p, t);
    const before = h.repo.of('bob-agent', t);
    expect(before.map((r) => r.ended)).toEqual(['returned', 'answered']);
    h.say(h.p, t);
    expect(h.repo.of('bob-agent', t)).toEqual(before);
  });

  it('counts for the newest question it had read', async () => {
    const h = createHandOverDispatch();
    const { t, row } = await h.handed();
    h.read(h.p, t);
    h.repo.close(row.id, 'returned', h.clock.now().toISOString());
    h.ask(t);
    await h.outbox.flush();
    h.repo.close(h.handOver(t).id, 'returned', h.clock.now().toISOString());
    const { messageId } = h.say(h.p, t);
    expect(h.repo.of('bob-agent', t).map((r) => r.answer_seq)).toEqual([h.place(messageId), null]);
  });
});
