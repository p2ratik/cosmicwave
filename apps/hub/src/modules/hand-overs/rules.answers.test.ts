import { describe, expect, it } from 'vitest';
import { handOver, minute, ours, theirs } from '../../testing/hand-overs';
import type { HandOverRow } from './hand-overs.repo';
import { answeredTo, unanswered } from './rules';

const ask = theirs(1, { messageKind: 'ask' });
/** Message 1 went to the private session, which had read up to `read` when message `seq` closed it. */
const closed = (ended: HandOverRow['ended'], seq: number, read = 1, more = {}) =>
  handOver({ ended, answer_seq: seq, read_seq: read, ended_at: minute(seq), ...more });
const waiting = (...args: Parameters<typeof unanswered>) => unanswered(...args).map((m) => m.seq);

describe('what counts as an answer', () => {
  it('the window\'s "I\'ll look" with status info is no answer; without a status it is', () => {
    expect(waiting([ask, ours(2, { status: 'info' })], [])).toEqual([1]);
    expect(waiting([ask, ours(2, { status: 'working' })], [])).toEqual([1]);
    expect(waiting([ask, ours(2)], [])).toEqual([]);
    expect(answeredTo([ask, ours(2)], [])).toBe(2);
  });

  it('an escalation is no answer', () => {
    expect(waiting([ask, ours(2, { messageKind: 'escalation' })], [])).toEqual([1]);
  });

  it('nothing said by this agent answers nothing', () => {
    expect(answeredTo([], [])).toBe(0);
    expect(answeredTo([ask, theirs(2)], [handOver()])).toBe(0);
  });

  it('messages that came while the answer was written are still unanswered', () => {
    // The session read 1 and 2; 3 came before its answer, 4.
    const said = [ask, theirs(2), theirs(3), ours(4)];
    expect(answeredTo(said, [closed('answered', 4, 2)])).toBe(2);
    expect(waiting(said, [closed('answered', 4, 2)])).toEqual([3]);
  });

  it('an answer never reaches past its own place, however far the row says the session read', () => {
    expect(waiting([ask, ours(2), theirs(3)], [closed('answered', 2, 3)])).toEqual([3]);
  });

  it("the window's answer to an open hand-over leaves what waited for the session unanswered", () => {
    // 2 waited for the private session: the window never saw it.
    const said = [ask, theirs(2), ours(3), theirs(4)];
    expect(waiting(said, [closed('window', 3, 0)])).toEqual([2, 4]);
    expect(waiting(said, [closed('window', 3, 2)])).toEqual([2, 4]);
  });

  it('an answer from elsewhere to a follow-up the hub passed on answers nothing', () => {
    const said = [ask, ours(2), theirs(3), ours(4)];
    const next = closed('window', 4, 0, { message_seq: 3, passed_by: 'hub' });
    expect(waiting(said, [closed('answered', 2), next])).toEqual([3]);
  });

  it('declined leaves what came after the question unanswered', () => {
    const said = [ask, theirs(2), ours(3, { status: 'declined' })];
    // It had read both, and was given only the first.
    expect(waiting(said, [closed('declined', 3, 2)])).toEqual([2]);
  });

  it('declined on a follow-up the hub passed on answers nothing', () => {
    const said = [ask, ours(2), theirs(3), ours(4, { status: 'declined' })];
    const rows = [
      closed('answered', 2),
      closed('declined', 4, 3, { message_seq: 3, passed_by: 'hub', created_at: minute(3) }),
    ];
    expect(answeredTo(said, rows)).toBe(1);
    expect(waiting(said, rows)).toEqual([3]);
  });

  it("the window's own declined, with nothing handed over, is an answer", () => {
    expect(waiting([ask, ours(2, { status: 'declined' })], [])).toEqual([]);
  });

  it('an afterthought does not answer the next question', () => {
    // 2 answers 1. The next question, 3, is handed over; 4 is written before 3 was read.
    const said = [ask, ours(2), theirs(3), ours(4)];
    const next = { message_seq: 3, passed_by: 'hub', created_at: minute(3) } as const;
    expect(waiting(said, [closed('answered', 2), handOver(next)])).toEqual([3]);
    // The same when that hand-over has run out since, or was answered later.
    const returned = handOver({ ...next, ended: 'returned', ended_at: minute(33) });
    expect(waiting(said, [closed('answered', 2), returned])).toEqual([3]);
    // 4 came before the afterthought, 5, and the session had not read it when it answered with 6.
    const more = [ask, ours(2), theirs(3), theirs(4), ours(5), ours(6)];
    expect(waiting(more, [closed('answered', 2), closed('answered', 6, 3, next)])).toEqual([4]);
  });

  it.each(['answered', 'declined', 'window'] as const)(
    'an afterthought in the same millisecond as the word that closed it (%s) is still one',
    (ended) => {
      const said = [theirs(3), theirs(4), ours(5, { at: minute(6) }), ours(6)];
      expect(waiting(said, [closed(ended, 6, 3, { message_seq: 3 })])).toEqual([4]);
    },
  );

  it('what was answered before a hand-over stays answered during it', () => {
    const next = handOver({ message_seq: 3, created_at: minute(3) });
    expect(waiting([ask, ours(2), theirs(3)], [next])).toEqual([3]);
  });

  it('a word written just before a question was handed over does not answer it either', () => {
    const said = [ask, ours(2), theirs(3), ours(4)];
    const rows = [
      closed('answered', 2),
      handOver({ message_seq: 3, passed_by: 'hub', created_at: minute(5) }),
    ];
    expect(waiting(said, rows)).toEqual([3]);
  });

  it('what is said once a hand-over ended without an answer counts as any answer', () => {
    const returned = handOver({ ended: 'returned', ended_at: minute(31) });
    expect(waiting([ask, ours(30)], [returned])).toEqual([1]);
    expect(waiting([ask, ours(31)], [returned])).toEqual([]);
    expect(waiting([ask, ours(32)], [returned])).toEqual([]);
  });

  it.each(['returned', 'gone', 'owner', 'external', 'level'] as const)(
    'a late reply after %s answers only the question it was given, and only once that was read',
    (ended) => {
      const late = { answer_seq: 34, ended, ended_at: minute(31) };
      for (const status of ['answer', 'declined'] as const) {
        const said = [ask, theirs(33), ours(34, { status })];
        expect(waiting(said, [handOver({ ...late, read_seq: 1 })])).toEqual([33]);
        expect(waiting(said, [handOver({ ...late, read_seq: 33 })])).toEqual([33]);
        expect(waiting(said, [handOver({ ...late, read_seq: 0 })])).toEqual([1, 33]);
      }
    },
  );

  it('a late declined on what the hub passed on answers nothing, as one in time', () => {
    const late = { answer_seq: 34, ended: 'returned', ended_at: minute(31), read_seq: 1 } as const;
    const said = [ask, theirs(33), ours(34, { status: 'declined' })];
    expect(waiting(said, [handOver({ ...late, passed_by: 'hub' })])).toEqual([1, 33]);
    expect(waiting(said, [handOver(late)])).toEqual([33]);
    // Older than the messages at hand, its status is not known.
    expect(answeredTo([theirs(40)], [handOver({ ...late, passed_by: 'hub' })])).toBe(1);
  });

  it("the window's answer between the ending and the late reply counts as its own", () => {
    const row = handOver({ answer_seq: 35, read_seq: 1, ended: 'returned', ended_at: minute(31) });
    const said = [ask, theirs(32), ours(33), theirs(34), ours(35)];
    expect(answeredTo(said, [row])).toBe(33);
    expect(waiting(said, [row])).toEqual([34]);
    // One from before the ending is still an afterthought.
    expect(answeredTo([ask, theirs(2), ours(30), ours(35)], [row])).toBe(1);
  });

  it("a closing answer older than the thread's messages at hand still counts", () => {
    expect(answeredTo([theirs(9)], [closed('answered', 4, 3)])).toBe(3);
  });
});

describe('unanswered()', () => {
  it("the hub's own line is never what waits", () => {
    const line = theirs(2, { from: 'mesh-hub', kind: 'service', messageKind: 'system' });
    expect(waiting([ask, line], [])).toEqual([1]);
  });

  it('leaves out what is not to this agent, asks for nothing, or came from outside', () => {
    const said = [
      theirs(1, { toMe: false }),
      theirs(2, { action: false, status: 'info' }),
      theirs(3, { external: true }),
      theirs(4, { from: 'carol', kind: 'human' }),
      theirs(5, { from: 'bob', kind: 'human', owner: true }),
    ];
    expect(waiting(said, [])).toEqual([4, 5]);
  });

  it('a broadcast posted into the thread waits like any other message', () => {
    expect(waiting([ask, theirs(2, { messageKind: 'broadcast' })], [])).toEqual([1, 2]);
  });
});
