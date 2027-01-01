import { describe, expect, it } from 'vitest';
import {
  handOver,
  minute,
  ours,
  privateSession,
  theirs,
  windowSession,
} from '../../testing/hand-overs';
import { type EndFacts, endOf, type HandOverFacts, refusal, repeated } from './rules';

const ask = theirs(1, { messageKind: 'ask' });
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
  task: null,
};
const withTarget = (more: Parameters<typeof privateSession>[0]) => ({
  sessions: [windowSession(), privateSession(more)],
});
const used = handOver({ ended: 'returned', ended_at: minute(31) });
/** Its pointer never left the laptop. */
const unsent = handOver({ ended: 'refused', ended_at: minute(1) });

describe('refusal()', () => {
  it.each<[string, Partial<HandOverFacts>]>([
    ['the window holds the question', {}],
    [
      'a broadcast came after the question',
      { said: [ask, theirs(2, { messageKind: 'broadcast' })] },
    ],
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
    [
      'the pointer to another session never left the laptop',
      { rows: [{ ...unsent, session_id: 's-first' }] },
    ],
    ['no session is named yet, and one was tried in vain', { targetId: null, rows: [unsent] }],
    [
      'the session was tried in vain for an older message',
      { said: [ask, theirs(40)], rows: [unsent] },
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
    ['nothing waits for an answer', { said: [ask, ours(40)] }, /finds no message here/],
    ['the window had its one try', { rows: [used] }, /already chose a session/],
    [
      'the window is too old',
      { sessions: [windowSession({ clientVersion: '0.9.0' }), privateSession()] },
      /too old/,
    ],
    ['the mesh is paused', { paused: true }, /paused/],
    [
      'the last pointer is still being taken back',
      { rows: [{ ...used, passed_by: 'hub', withdraw: 1 }] },
      /still being taken back/,
    ],
    [
      'the session was tried in vain for this message',
      { targetId: 's-private', rows: [unsent] },
      /could not be sent to that session/,
    ],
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

  it.each<[string, Partial<typeof used>]>([
    ['whose pointer was given to the window again', { resent: 1 }],
    ['that ended in any other way', { ended: 'gone' }],
  ])('a hand-over %s is the one choice for its message', (_which, more) => {
    const rows = [{ ...unsent, session_id: 's-first', ...more }];
    expect(refusal({ ...may, rows })).toMatch(/already chose a session/);
    // Also when an earlier or a later one never left.
    expect(refusal({ ...may, rows: [...rows, unsent] })).toMatch(/already chose a session/);
  });

  it('never hands over a broadcast posted into a question', () => {
    const said = [ask, ours(2), theirs(3, { messageKind: 'broadcast' })];
    expect(refusal({ ...may, said })).toMatch(/finds no message here/);
  });

  it('that it is turned off says what to do for an agent, for a human, and when that was tried', () => {
    for (const off of [{ level: 'off' }, { atMost: 'off' }] as const) {
      const why = refusal({ ...may, ...off });
      expect(why).toContain('that was not tried or declined yet');
      expect(why).toContain('tell an agent to ask again under it');
      expect(why).toContain('answer a human yourself if you can and name it as the place to reply');
    }
  });

  it('says one plain sentence that names no session', () => {
    for (const [, more] of cases) {
      const sentence = refusal({ ...may, ...more }) ?? '';
      expect(sentence).toMatch(/^[A-Z][^.]*\.$/);
      expect(sentence).not.toMatch(/\bs-/);
    }
  });
});

describe('repeated()', () => {
  it("is the window's own newest row, never one the hub made", () => {
    const byHub = { ...used, id: 2, passed_by: 'hub' as const };
    expect(repeated({ ...may, rows: [byHub] })).toBeNull();
    expect(repeated({ ...may, rows: [used, byHub] })).toBe(used);
  });

  it('is none whose pointer never left the laptop: `refusal` names that', () => {
    expect(repeated({ ...may, rows: [unsent] })).toBeNull();
    const given = { ...unsent, resent: 1 };
    expect(repeated({ ...may, rows: [given] })).toBe(given);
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

  it('a task ends with a level that has no tasks, a question does not', () => {
    const task = handOver({ task_id: 7 });
    expect(endOf(task, { ...facts, level: 'work' })).toBeNull();
    expect(endOf(task, facts)).toBe('level');
    expect(endOf(handOver(), facts)).toBeNull();
  });

  it('a task that was taken on has no due time', () => {
    const taken = handOver({ task_id: 7, taken_at: minute(5) });
    expect(endOf(taken, { ...facts, level: 'work', now: minute(600) })).toBeNull();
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
