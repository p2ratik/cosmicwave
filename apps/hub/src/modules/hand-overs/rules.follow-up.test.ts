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
import { type FollowUpFacts, followUp } from './rules';

const from = { id: 'alice-agent', kind: 'agent', displayName: 'Alice' } as const;
const opening = { kind: 'ask', from, trust: 'team' } as const;
/** The session answered message 1 in minute 2, having read it; message 3 waits. */
const last = handOver({ ended: 'answered', answer_seq: 2, read_seq: 1, ended_at: minute(2) });
const facts: FollowUpFacts = {
  agentId: 'bob-agent',
  thread: { kind: 'conversation', status: 'open' },
  opening,
  said: [theirs(1), ours(2), theirs(3)],
  rows: [last],
  batch: [theirs(3)],
  ownerWaiting: false,
  externalSince: false,
  sessions: [windowSession(), privateSession()],
  holder: 's-window',
  level: 'answer',
};
const next = ({
  last: row = last,
  ...more
}: Partial<FollowUpFacts> & { last?: HandOverRow } = {}) =>
  followUp({ ...facts, rows: [row], ...more })?.seq ?? null;

describe('followUp()', () => {
  it('the next message goes to the session that answered, whoever wrote it', () => {
    expect(followUp(facts)).toEqual(theirs(3));
    expect(next({ holder: null })).toBe(3);
    expect(next({ last: { ...last, passed_by: 'hub' } })).toBe(3);
    expect(next({ batch: [theirs(3, { messageKind: 'ask' })] })).toBe(3);
    expect(next({ batch: [theirs(3, { from: 'carol', kind: 'human' })] })).toBe(3);
  });

  it('several go as one, for the newest that asks for something', () => {
    const info = theirs(5, { action: false, status: 'info' });
    expect(next({ batch: [theirs(3), theirs(4), info] })).toBe(4);
  });

  it('a broadcast among them is not what the row is for', () => {
    expect(next({ batch: [theirs(3), theirs(4, { messageKind: 'broadcast' })] })).toBe(3);
  });

  it('a message that came while the answer was written follows', () => {
    const slow = { ...last, answer_seq: 4, ended_at: minute(4) };
    expect(next({ last: slow, batch: [theirs(3)] })).toBe(3);
  });

  it('what the session had read when it answered is not asked again', () => {
    const both = { ...last, answer_seq: 4, read_seq: 3, ended_at: minute(4) };
    expect(next({ last: both, batch: [theirs(3)] })).toBeNull();
    expect(next({ last: both, batch: [theirs(3), theirs(5)] })).toBe(5);
  });

  it('what the session answered later, on its own, is not asked again', () => {
    const later = [...facts.said, ours(4)];
    expect(next({ said: later })).toBeNull();
    expect(next({ said: later, batch: [theirs(3), theirs(5)] })).toBe(5);
    // A progress report answers nothing.
    expect(next({ said: [...facts.said, ours(4, { status: 'working' })] })).toBe(3);
  });

  it.each([
    'declined',
    'returned',
    'gone',
    'refused',
    'owner',
    'external',
    'taken',
    'window',
    'over',
    'level',
  ] as const)('nothing follows a hand-over that ended as %s', (ended) => {
    expect(next({ last: { ...last, ended } })).toBeNull();
  });

  it('nothing follows while it is still open', () => {
    expect(next({ last: handOver() })).toBeNull();
  });

  it('nothing follows once the window, another session or a take stopped it', () => {
    expect(next({ last: { ...last, stopped: 1 } })).toBeNull();
  });

  it("the owner's message in the batch stops it, the owner's message from this morning does not", () => {
    const word = theirs(3, { from: 'bob', kind: 'human' });
    expect(next({ batch: [word, theirs(4)], ownerWaiting: true })).toBeNull();
    // The owner of this morning is in no batch now, so nothing tells of it.
    expect(next({ batch: [theirs(4)] })).toBe(4);
  });

  it('an external message the window already read still stops it', () => {
    expect(next({ batch: [theirs(4)], externalSince: true })).toBeNull();
  });

  it('one minute before 2 hours and at exactly 2 hours it follows, later it does not', () => {
    const at = (time: string) => next({ batch: [theirs(3, { at: time })] });
    expect(at(minute(121))).toBe(3);
    expect(at(minute(122))).toBe(3);
    expect(at(minute(122).replace('.000Z', '.001Z'))).toBeNull();
    expect(at(minute(123))).toBeNull();
  });

  it('quiet is measured to the oldest message it would pass on', () => {
    const late = theirs(5, { at: minute(200) });
    expect(next({ batch: [theirs(3, { at: minute(100) }), late] })).toBe(5);
    // A progress report is not passed on for its own sake, so it does not count.
    const report = theirs(3, { at: minute(100), action: false, status: 'working' });
    expect(next({ batch: [report, late] })).toBeNull();
  });

  it.each<[string, FollowUpFacts['sessions']]>([
    ['closed', [windowSession()]],
    ['went away', [windowSession(), privateSession({ liveness: 'away' })]],
    ['was activated', [windowSession(), privateSession({ active: true })]],
  ])('nothing follows when the session %s', (_how, sessions) => {
    expect(next({ sessions })).toBeNull();
  });

  it('nothing follows while another session holds the thread', () => {
    expect(next({ holder: 's-other' })).toBeNull();
    expect(next({ holder: 's-private' })).toBeNull();
  });

  it('nothing follows when the level is off', () => {
    expect(next({ level: 'off' })).toBeNull();
  });

  it('nothing follows in a closed thread, or one that is no question to this agent', () => {
    expect(next({ thread: { kind: 'conversation', status: 'closed' } })).toBeNull();
    expect(next({ thread: { kind: 'task', status: 'open' } })).toBeNull();
    expect(next({ opening: { ...opening, from: { ...from, id: 'bob-agent' } } })).toBeNull();
  });

  it.each([
    ['a progress report', theirs(3, { action: false, status: 'working' })],
    ['a broadcast', theirs(3, { messageKind: 'broadcast' })],
    ["the hub's own line", theirs(3, { from: 'mesh-hub', kind: 'service' })],
    ['a message to somebody else', theirs(3, { toMe: false })],
    ["this agent's own message", ours(3)],
  ])('%s alone starts nothing', (_what, message) => {
    expect(next({ batch: [message] })).toBeNull();
  });

  it.each<[string, Parameters<typeof windowSession>[0]]>([
    ['is away', { liveness: 'away' }],
    ['is not activated', { active: false }],
    ['cannot be pushed to', { delivery: 'pull' }],
    ['runs an older plugin', { clientVersion: '0.9.0' }],
  ])('nothing follows when the window %s', (_how, more) => {
    expect(next({ sessions: [windowSession(more), privateSession()] })).toBeNull();
    expect(next({ sessions: [windowSession(more), privateSession()], holder: null })).toBeNull();
  });
});
