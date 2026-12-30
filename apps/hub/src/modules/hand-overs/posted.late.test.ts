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

  it.each<HandOverEnding>(['taken', 'window', 'over'])('%s: nothing is noted', async (ended) => {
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
