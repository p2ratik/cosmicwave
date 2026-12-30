import { DAY_MS } from '@cosmicwave/common';
import type { HandOverEnding } from '@cosmicwave/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createServiceHarness } from '../../testing/services';
import { SessionsRepo } from '../sessions/sessions.repo';
import { HandOversRepo, type NewHandOver } from './hand-overs.repo';

const AT = '2026-10-16T09:00:00.000Z';
const DUE = '2026-10-16T09:30:00.000Z';
const LATER = '2026-10-16T10:00:00.000Z';

function setup() {
  const h = createServiceHarness();
  const { db } = h.ctx;
  const repo = new HandOversRepo(db);
  const thread = () =>
    h.messaging.createThread({
      kind: 'conversation',
      subject: 'x',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
    }).id;
  let n = 0;
  /** A question from alice-agent; its place in the thread. */
  const ask = (threadId: number) => {
    h.messaging.post({ threadId, senderId: 'alice-agent', kind: 'ask', body: `q${++n}` });
    return db.get<{ seq: number }>('SELECT MAX(seq) AS seq FROM messages')?.seq ?? 0;
  };
  const row = (threadId: number, messageSeq: number, more: Partial<NewHandOver> = {}) =>
    repo.insert({
      agentId: 'bob-agent',
      threadId,
      messageSeq,
      sessionId: 's-aaaaaaaaaaaa',
      passedBy: 'window',
      at: AT,
      dueAt: DUE,
      ...more,
    });
  /** A stored row, for tests about what happens to it next. */
  const stored = (
    threadId: number,
    messageSeq = ask(threadId),
    more: Partial<NewHandOver> = {},
  ) => {
    const made = row(threadId, messageSeq, more);
    if (!made) throw new Error('refused');
    return made;
  };
  return { db, repo, thread, ask, row, stored };
}

describe('HandOversRepo', () => {
  it('stores a row that is open and whose pointer is still owed', () => {
    const { repo, thread, stored } = setup();
    const t = thread();
    const made = stored(t);
    expect(made).toMatchObject({
      agent_id: 'bob-agent',
      thread_id: t,
      session_id: 's-aaaaaaaaaaaa',
      passed_by: 'window',
      created_at: AT,
      due_at: DUE,
      pointer_at: null,
      read_seq: 0,
      answer_seq: null,
      ended_at: null,
      ended: null,
      stopped: 0,
      withdraw: 0,
      resent: 0,
    });
    expect(repo.open('bob-agent', t)).toEqual(made);
  });

  it('a second open row for a thread is refused', () => {
    const { repo, thread, ask, row, stored } = setup();
    const t = thread();
    const first = stored(t);
    expect(row(t, ask(t))).toBeNull();
    expect(repo.of('bob-agent', t)).toEqual([first]);
    // Another agent's side of the same thread is its own.
    expect(row(t, first.message_seq, { agentId: 'alice-agent' })).not.toBeNull();
  });

  it('the same message by the window twice gives null, by the hub after the window does not', () => {
    const { repo, thread, row, stored } = setup();
    const t = thread();
    const first = stored(t);
    repo.close(first.id, 'returned', LATER);
    expect(row(t, first.message_seq)).toBeNull();
    expect(row(t, first.message_seq, { passedBy: 'hub' })).toMatchObject({ passed_by: 'hub' });
  });

  it('a refused row leaves the message to the window once more, unless its pointer was given again', () => {
    const { repo, thread, row, stored } = setup();
    const [a, b] = [thread(), thread()];
    const first = stored(a);
    repo.close(first.id, 'refused', LATER);
    const second = row(a, first.message_seq, { sessionId: 's-bbbbbbbbbbbb' });
    expect(second).toMatchObject({ session_id: 's-bbbbbbbbbbbb', ended: null });
    repo.close(second?.id ?? 0, 'returned', LATER);
    expect(row(a, first.message_seq, { sessionId: 's-cccccccccccc' })).toBeNull();

    const again = stored(b);
    repo.givenAgain(again.id);
    repo.close(again.id, 'refused', LATER);
    expect(row(b, again.message_seq, { sessionId: 's-bbbbbbbbbbbb' })).toBeNull();
  });

  it('the hub passes a message on once, refused or not', () => {
    const { repo, thread, row, stored } = setup();
    const t = thread();
    const first = stored(t, undefined, { passedBy: 'hub' });
    repo.close(first.id, 'refused', LATER);
    expect(row(t, first.message_seq, { passedBy: 'hub' })).toBeNull();
  });

  it('a row that is wrong in another way throws', () => {
    const { thread, ask, row } = setup();
    const t = thread();
    expect(() => row(t, 999)).toThrow(/FOREIGN KEY/);
    expect(() => row(t, ask(t), { passedBy: 'somebody' as 'hub' })).toThrow(/CHECK/);
  });

  it('a closed session that is pruned leaves the row', () => {
    const { db, repo, thread, stored } = setup();
    const sessions = new SessionsRepo(db);
    sessions.insert({
      id: 's-aaaaaaaaaaaa',
      agentId: 'bob-agent',
      clientVersion: '0.10.0',
      at: AT,
    });
    const t = thread();
    stored(t);
    db.run("UPDATE sessions SET liveness = 'closed', closed_at = $at", { at: AT });
    const after = new Date(Date.parse(AT) + 30 * DAY_MS).toISOString();
    expect(sessions.pruneClosed(after)).toBe(1);
    expect(repo.of('bob-agent', t)).toMatchObject([{ session_id: 's-aaaaaaaaaaaa' }]);
  });

  it('closing twice keeps the first ending', () => {
    const { repo, thread, ask, stored } = setup();
    const t = thread();
    const { id } = stored(t);
    const answer = ask(t);
    expect(repo.close(id, 'answered', LATER, answer)).toBe(true);
    expect(repo.close(id, 'returned', DUE)).toBe(false);
    expect(repo.open('bob-agent', t)).toBeNull();
    expect(repo.last('bob-agent', t)).toMatchObject({
      ended: 'answered',
      ended_at: LATER,
      answer_seq: answer,
    });
  });

  it('refuses an ending it does not know', () => {
    const { repo, thread, stored } = setup();
    const t = thread();
    const { id } = stored(t);
    for (const wrong of ['passed', 'lost', '']) {
      expect(() => repo.close(id, wrong as HandOverEnding, LATER)).toThrow(/ending/);
    }
    expect(repo.open('bob-agent', t)?.id).toBe(id);
  });

  it('knows whether, to whom and in what order a thread was handed over', () => {
    const { repo, thread, stored } = setup();
    const t = thread();
    const other = thread();
    const first = stored(t);
    repo.close(first.id, 'declined', LATER);
    const second = stored(t, undefined, { sessionId: 's-bbbbbbbbbbbb' });
    expect(repo.of('bob-agent', t).map((r) => r.id)).toEqual([first.id, second.id]);
    expect(repo.last('bob-agent', t)?.id).toBe(second.id);
    expect(repo.allOpen().map((r) => r.id)).toEqual([second.id]);
    expect(repo.ever('bob-agent', t)).toBe(true);
    expect(repo.ever('bob-agent', other)).toBe(false);
    expect(repo.ever('alice-agent', t)).toBe(false);
    expect(repo.last('bob-agent', other)).toBeNull();
  });

  it('what the session has read only moves forward', () => {
    const { repo, thread, stored } = setup();
    const t = thread();
    const { id } = stored(t);
    repo.setRead(id, 7);
    repo.setRead(id, 3);
    expect(repo.open('bob-agent', t)?.read_seq).toBe(7);
  });

  it('a late answer is noted once, on a row that ended without one, and leaves the ending', () => {
    const { repo, thread, ask, stored } = setup();
    const t = thread();
    const { id } = stored(t);
    const [first, second] = [ask(t), ask(t)];
    repo.answerLate(id, first);
    expect(repo.last('bob-agent', t)?.answer_seq).toBeNull();
    repo.close(id, 'returned', LATER);
    const closed = repo.last('bob-agent', t);
    repo.answerLate(id, first);
    repo.answerLate(id, second);
    expect(repo.last('bob-agent', t)).toEqual({ ...closed, answer_seq: first });
  });

  it('refresh gives every open row a new time and owes its pointer again; a closed one stays', () => {
    const { repo, thread, stored } = setup();
    const [a, b, c] = [thread(), thread(), thread()];
    for (const t of [a, b, c]) repo.setPointer(stored(t).id, AT);
    repo.close(repo.open('bob-agent', c)?.id ?? 0, 'answered', AT);
    repo.refresh(LATER);
    for (const t of [a, b]) {
      expect(repo.last('bob-agent', t)).toMatchObject({
        due_at: LATER,
        pointer_at: null,
        resent: 1,
      });
    }
    expect(repo.last('bob-agent', c)).toMatchObject({
      due_at: DUE,
      pointer_at: AT,
      resent: 0,
    });
  });

  it('a stop marks the thread as it is now, not a later hand-over there', () => {
    const { repo, thread, stored } = setup();
    const [t, other] = [thread(), thread()];
    stored(other);
    repo.close(stored(t).id, 'answered', LATER);
    repo.stop('bob-agent', t);
    expect(repo.last('bob-agent', t)?.stopped).toBe(1);
    expect(repo.last('bob-agent', other)?.stopped).toBe(0);
    stored(t);
    expect(repo.last('bob-agent', t)?.stopped).toBe(0);
  });

  it('lists the open rows and those to withdraw from their own index, not the whole table', () => {
    const { db, repo } = setup();
    const all = vi.spyOn(db, 'all');
    repo.allOpen();
    repo.toWithdraw();
    repo.toWithdraw('bob-agent');
    const plans = all.mock.calls.map(([sql, params]) =>
      db.raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all((params ?? {}) as Record<string, string | null>)
        .map((step) => step.detail)
        .join('; '),
    );
    expect(plans).toEqual([
      expect.stringContaining('USING INDEX hand_overs_open'),
      expect.stringContaining('USING INDEX hand_overs_withdraw'),
      expect.stringContaining('USING INDEX hand_overs_withdraw'),
    ]);
  });

  it('a closed row has a pointer to withdraw until that is done, unless its pointer was refused', () => {
    const { repo, thread, stored } = setup();
    const [a, b, c, d] = [thread(), thread(), thread(), thread()];
    const taken = stored(a).id;
    const refused = stored(b).id;
    const others = stored(c, undefined, { agentId: 'carol-agent' }).id;
    stored(d);
    repo.close(taken, 'taken', LATER);
    repo.close(refused, 'refused', LATER);
    repo.close(others, 'gone', LATER);
    const ids = (agentId?: string) => repo.toWithdraw(agentId).map((r) => r.id);
    expect(ids()).toEqual([taken, others]);
    expect(ids('bob-agent')).toEqual([taken]);
    repo.withdrawn([taken]);
    expect(ids()).toEqual([others]);
  });
});
