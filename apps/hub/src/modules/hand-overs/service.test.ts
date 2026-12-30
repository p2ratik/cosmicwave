import { describe, expect, it } from 'vitest';
import { createBobDispatchHarness } from '../../testing/services';
import { HandOversRepo } from './hand-overs.repo';

const AT = '2026-10-16T09:00:00.000Z';

/** A thread of bob-agent's handed to `s-private`. */
function setup() {
  const h = createBobDispatchHarness();
  const repo = new HandOversRepo(h.ctx.db);
  const t = h.thread();
  const place = () => {
    h.ask(t);
    return h.messaging.said(t, 'bob-agent').at(-1)?.seq ?? 0;
  };
  const pass = (sessionId = 's-private') => {
    const row = repo.insert({
      agentId: 'bob-agent',
      threadId: t,
      messageSeq: place(),
      sessionId,
      passedBy: 'window',
      at: AT,
      dueAt: AT,
    });
    if (!row) throw new Error('refused');
    return row;
  };
  const readSeq = (id: number) => repo.of('bob-agent', t).find((r) => r.id === id)?.read_seq;
  return { handOvers: h.handOvers, h, repo, t, pass, readSeq };
}

describe('what other modules ask about a hand-over', () => {
  it('open names the session only while a row is open, ever keeps its answer; both per agent', () => {
    const { handOvers, h, repo, t, pass } = setup();
    expect(handOvers.open('bob-agent', t)).toBeNull();
    expect(handOvers.ever('bob-agent', t)).toBe(false);
    const { id } = pass();
    expect(handOvers.open('bob-agent', t)).toEqual({ sessionId: 's-private' });
    expect(handOvers.open('alice-agent', t)).toBeNull();
    expect(handOvers.ever('alice-agent', t)).toBe(false);
    repo.close(id, 'returned', AT);
    expect(handOvers.open('bob-agent', t)).toBeNull();
    expect(handOvers.ever('bob-agent', t)).toBe(true);
    expect(handOvers.ever('bob-agent', h.thread())).toBe(false);
  });

  it("notes a read on that session's open row, and on no other session's", () => {
    const { handOvers, t, pass, readSeq } = setup();
    const { id, message_seq: seq } = pass();
    handOvers.read('bob-agent', 's-window', t, seq, null);
    handOvers.read('alice-agent', 's-private', t, seq, null);
    expect(readSeq(id)).toBe(0);
    handOvers.read('bob-agent', 's-private', t, seq, null);
    expect(readSeq(id)).toBe(seq);
  });

  it("notes a late read on that session's last row, also while another session's is open", () => {
    const { handOvers, repo, t, pass, readSeq } = setup();
    const early = pass();
    repo.close(early.id, 'returned', AT);
    const late = pass();
    repo.close(late.id, 'gone', AT);
    const others = pass('s-other');
    handOvers.read('bob-agent', 's-private', t, others.message_seq, null);
    expect([early, late, others].map((r) => readSeq(r.id))).toEqual([0, others.message_seq, 0]);
  });

  it('notes no read once a word of this agent is on the row, whether that closed it or came late', () => {
    const { handOvers, h, repo, t, pass, readSeq } = setup();
    const answered = pass();
    repo.close(answered.id, 'answered', AT, answered.message_seq + 1);
    handOvers.read('bob-agent', 's-private', t, answered.message_seq + 2, null);
    expect(readSeq(answered.id)).toBe(0);
    for (const ended of ['returned', null]) {
      const row = pass();
      if (ended === 'returned') repo.close(row.id, ended, AT);
      h.ctx.db.run('UPDATE hand_overs SET answer_seq = $seq WHERE id = $id', {
        id: row.id,
        seq: row.message_seq + 1,
      });
      handOvers.read('bob-agent', 's-private', t, row.message_seq, null);
      expect(readSeq(row.id)).toBe(0);
    }
  });
});
