import { describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import type { PassedBy } from './hand-overs.repo';

const NEEDS_YOU = 'This thread needs you again. Read it before you answer.';

describe('a reply after the hand-over ended without one', () => {
  /** The hand-over ran out, and what the hub said about that is counted. */
  const returned = async (by: PassedBy = 'window') => {
    const h = createHandOverDispatch();
    const t = h.thread();
    const q = h.ask(t);
    if (by === 'window') await h.outbox.flush();
    if (by === 'window') h.handOver(t);
    else h.insert(t, q.id, 'hub');
    h.read(h.p, t);
    h.repo.close(h.row(t).id, 'returned', h.clock.now().toISOString());
    await h.outbox.flush();
    const lines = () =>
      h.ctx.db
        .all<{ to: string }>(
          'SELECT recipients AS "to" FROM messages WHERE body = $body ORDER BY seq',
          { body: NEEDS_YOU },
        )
        .map((r) => JSON.parse(r.to));
    return { h, t, lines };
  };

  it.each(['window', 'hub'] as const)(
    'tells the window once, whoever made the row (%s)',
    async (by) => {
      const { h, t, lines } = await returned(by);
      h.say(h.p, t, { status: 'working' });
      expect(lines()).toEqual([]);
      h.say(h.p, t);
      h.say(h.p, t);
      expect(lines()).toEqual([['bob-agent']]);
      await h.kicked();
      expect(h.transport.batches.at(-1)?.map((m) => [m.body, m.class])).toEqual([
        [NEEDS_YOU, 'action'],
      ]);
      expect(h.transport.sends.at(-1)?.sessionId).toBe(h.w);
    },
  );

  it.each(['its writer', 'its writer, active now'])(
    'tells nobody when the thread was taken by %s',
    async (taker) => {
      const { h, t, lines } = await returned();
      h.sessions.take('bob-agent', h.p, t);
      if (taker.endsWith('now')) h.sessions.activate('bob-agent', h.p, 'web client');
      h.say(h.p, t);
      expect(h.row(t).answer_seq).not.toBeNull();
      expect(lines()).toEqual([]);
    },
  );

  it('is told where another private session took the thread, unless a message waits there', async () => {
    for (const waits of [false, true]) {
      const { h, t, lines } = await returned();
      const other = h.privateSession();
      h.sessions.take('bob-agent', other, t);
      if (waits) h.ask(t);
      h.say(h.p, t);
      expect(lines()).toHaveLength(waits ? 0 : 1);
      expect(h.peek(other)).toMatchObject({ threads: 1, actions: 1 });
    }
  });

  it('tells nobody while the thread is handed over again', async () => {
    const { h, t, lines } = await returned();
    h.ask(t);
    await h.outbox.flush();
    h.handOver(t, h.privateSession());
    h.say(h.p, t);
    expect(lines()).toEqual([]);
    expect(h.row(t).ended).toBeNull();
  });

  it('tells the window when that session was activated and ends a newer hand-over', async () => {
    const { h, t, lines } = await returned();
    h.ask(t);
    await h.outbox.flush();
    h.handOver(t, h.privateSession());
    h.sessions.activate('bob-agent', h.p, 'web client');
    h.say(h.p, t);
    expect(h.row(t).ended).toBe('window');
    expect(lines()).toEqual([['bob-agent']]);
  });
});

describe('the line to this agent', () => {
  it('is nothing to hand over, and starts no timer for its owner', async () => {
    const h = createHandOverDispatch();
    const [asker, t] = [h.privateSession(), h.thread()];
    h.sessions.take('bob-agent', asker, t);
    h.sessions.close('bob-agent', asker);
    // The owner's own word starts no timer, so there is none that could already be settled.
    h.messaging.post({ threadId: t, senderId: 'alice-agent', kind: 'ask', body: 'q', to: [] });
    h.messaging.post({ threadId: t, senderId: 'bob', kind: 'reply', body: 'go on' });
    await h.outbox.flush();
    h.handOver(t);
    h.sessions.close('bob-agent', h.p);
    await h.kicked();
    expect(h.row(t).ended).toBe('gone');
    const last = h.transport.batches.at(-1);
    expect(last?.map((m) => [m.body, m.released?.bySession])).toEqual([[NEEDS_YOU, asker]]);
    expect(h.ctx.db.all('SELECT * FROM orphan_decisions')).toEqual([]);
    expect(h.open(t)).toHaveLength(1);
    expect(() => h.handOver(t, h.privateSession())).toThrow(/already chose a session/);
  });
});
