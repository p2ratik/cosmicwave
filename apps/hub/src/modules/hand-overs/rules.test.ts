import { describe, expect, it } from 'vitest';
import {
  handOver,
  minute,
  ours,
  privateSession,
  theirs,
  windowSession,
} from '../../testing/hand-overs';
import type { HandOverRow } from './hand-overs.repo';
import { answeredTo, type EndFacts, endOf, type HandOverFacts, refusal, unanswered } from './rules';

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

  it("the window's answer to an open hand-over reaches its own place", () => {
    const said = [ask, theirs(2), ours(3), theirs(4)];
    expect(answeredTo(said, [closed('window', 3, 0)])).toBe(3);
    expect(waiting(said, [closed('window', 3, 0)])).toEqual([4]);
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

  it('what was answered before a hand-over stays answered during it', () => {
    const next = handOver({ message_seq: 3, created_at: minute(3) });
    expect(waiting([ask, ours(2), theirs(3)], [next])).toEqual([3]);
  });

  it('nor does one written just before that question was handed over', () => {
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
});

const from = { id: 'alice-agent', kind: 'agent', displayName: 'Alice' } as const;
const opening = { kind: 'ask', from, trust: 'team' } as const;
/** The window holds a teammate's question nobody has answered, and names its private session. */
const may: HandOverFacts = {
  agentId: 'bob-agent',
  thread: { kind: 'conversation', status: 'open' },
  opening,
  callerId: 's-window',
  targetId: 's-private',
  sessions: [windowSession(), privateSession()],
  holder: 's-window',
  level: 'answer',
  atMost: undefined,
  paused: false,
  said: [ask],
  rows: [],
};
const withTarget = (more: Parameters<typeof privateSession>[0]) => ({
  sessions: [windowSession(), privateSession(more)],
});
const used = handOver({ ended: 'returned', ended_at: minute(31) });

describe('refusal()', () => {
  it.each<[string, Partial<HandOverFacts>]>([
    ['the window holds the question', {}],
    ['nobody holds it', { holder: null }],
    ['no session is named yet', { targetId: null }],
    ['a human asked', { opening: { ...opening, from: { ...from, id: 'carol', kind: 'human' } } }],
    ['the laptop allows as much as the team', { atMost: 'answer' }],
    [
      'a newer message came since the one that was handed over',
      { said: [ask, theirs(40)], rows: [used] },
    ],
    [
      'the hub, not the window, had passed the message on',
      { rows: [{ ...used, passed_by: 'hub' }] },
    ],
  ])('allows it when %s', (_when, more) => {
    expect(refusal({ ...may, ...more })).toBeNull();
  });

  // What the caller can do least about comes first: each case also has the faults of all below it.
  const cases: [string, Partial<HandOverFacts>, RegExp][] = [
    ['the caller is a private session', { callerId: 's-private' }, /Only the active mesh window/],
    ['the team turned it off', { level: 'off' }, /off for this team/],
    ['the laptop turned it off', { atMost: 'off' }, /off on this laptop/],
    ['the thread is closed', { thread: { kind: 'conversation', status: 'closed' } }, /is closed/],
    ['the thread is no question', { thread: { kind: 'task', status: 'open' } }, /Only a question/],
    [
      'this agent asked',
      { opening: { ...opening, from: { ...from, id: 'bob-agent' } } },
      /You opened/,
    ],
    ['it is handed over now', { rows: [handOver()] }, /already handed over and still waits/],
    ['another session holds it', { holder: 's-other' }, /Another open session/],
    ['nothing waits for an answer', { said: [ask, ours(40)] }, /No message here/],
    ['the window had its one try', { rows: [used] }, /handed over this message once/],
    [
      'the window is too old',
      { sessions: [windowSession({ clientVersion: '0.9.0' }), privateSession()] },
      /too old/,
    ],
    ['the mesh is paused', { paused: true }, /paused/],
    ['the session is not open', { targetId: 's-gone' }, /No open session/],
    ['the session is a mesh window', { targetId: 's-window' }, /A mesh window cannot/],
    ['the session is active', withTarget({ active: true }), /is active/],
    ['the session is away', withTarget({ liveness: 'away' }), /cannot be reached/],
  ];

  it.each(cases)('refuses when %s', (_when, more, sentence) => {
    expect(refusal({ ...may, ...more })).toMatch(sentence);
  });

  it.each(cases.slice(0, -1).map((c, i) => [c[0], i] as const))(
    'says first that %s, whatever else is wrong',
    (_when, i) => {
      const all = Object.assign(
        {},
        ...cases
          .slice(i)
          .reverse()
          .map(([, more]) => more),
      );
      expect(refusal({ ...may, ...all })).toMatch(cases[i]?.[2] ?? /never/);
    },
  );

  it.each<[string, Partial<HandOverFacts>]>([
    ['an active session that is no window', { callerId: 's-active' }],
    ['a window that is not activated', { callerId: 's-idle' }],
    ['a caller that is not one of the open sessions', { callerId: 's-unknown' }],
  ])('refuses %s as the caller', (_who, more) => {
    const sessions = [
      ...may.sessions,
      privateSession({ id: 's-active', active: true }),
      windowSession({ id: 's-idle', active: false }),
    ];
    expect(refusal({ ...may, sessions, ...more })).toMatch(/Only the active mesh window/);
  });

  it.each<[string, Partial<HandOverFacts>]>([
    ['a broadcast', { opening: { ...opening, kind: 'broadcast' } }],
    ['a review', { opening: { ...opening, kind: 'review' } }],
    ['a planning thread', { thread: { kind: 'planning', status: 'open' } }],
    ['an event', { thread: { kind: 'event', status: 'open' } }],
    ['an escalation', { thread: { kind: 'escalation', status: 'open' } }],
    ['an external question', { opening: { ...opening, trust: 'external' } }],
    ['a thread nobody has written in', { opening: null }],
  ])('never hands over %s', (_what, more) => {
    expect(refusal({ ...may, ...more })).toMatch(/Only a question/);
  });

  it('says one plain sentence that names no session', () => {
    for (const [, more] of cases) {
      const sentence = refusal({ ...may, ...more }) ?? '';
      expect(sentence).toMatch(/^[A-Z][^.]*\.$/);
      expect(sentence).not.toMatch(/\bs-/);
    }
  });
});

describe('endOf()', () => {
  const facts: EndFacts = {
    now: minute(10),
    thread: { status: 'open' },
    sessions: [windowSession(), privateSession()],
    level: 'answer',
  };
  const end = (more: Partial<EndFacts>) => endOf(handOver(), { ...facts, ...more });

  it('one minute before 30 minutes it stays open; at exactly 30, and one minute after, it returns', () => {
    expect(end({ now: minute(30) })).toBeNull();
    expect(end({ now: minute(31) })).toBe('returned');
    expect(end({ now: minute(32) })).toBe('returned');
  });

  it.each<[string, EndFacts['sessions']]>([
    ['closed', [windowSession()]],
    ['went away', [privateSession({ liveness: 'away' })]],
    ['was activated', [privateSession({ active: true })]],
  ])('ends as gone when the session %s', (_how, sessions) => {
    expect(end({ sessions })).toBe('gone');
  });

  it('ends when the thread closed, and when the level no longer allows it', () => {
    expect(end({ thread: { status: 'closed' } })).toBe('over');
    expect(end({ level: 'off' })).toBe('level');
  });

  it('of several: the closed thread, then the level, then the session, then the clock', () => {
    const due = { now: minute(40) };
    const gone = { ...due, sessions: [] };
    const off = { ...gone, level: 'off' as const };
    expect(end(gone)).toBe('gone');
    expect(end(off)).toBe('level');
    expect(end({ ...off, thread: { status: 'closed' } })).toBe('over');
  });
});
