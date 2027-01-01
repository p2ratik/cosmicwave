import { describe, expect, it } from 'vitest';
import {
  handOver,
  minute,
  ours,
  privateSession,
  theirs,
  windowSession,
} from '../../testing/hand-overs';
import { type ActFacts, mayAct } from './may-act';

const own = privateSession();
const other = privateSession({ id: 's-other' });
const window = windowSession();
const active = privateSession({ id: 's-active', active: true });
/** A session that had the task in an earlier round; everybody else here never had it. */
const former = privateSession({ id: 's-former' });
const past = handOver({
  ...{ task_id: 41, session_id: 's-former', taken_at: minute(1) },
  ...{ ended: 'over', ended_at: minute(2) },
});
const row = handOver({ id: 2, task_id: 41 });
const taken = { ...row, taken_at: minute(5) };
const ended = { ...taken, ended: 'gone', ended_at: minute(31) } as const;
const facts: ActFacts = {
  agentId: 'bob-agent',
  session: own,
  owns: false,
  task: { assignee: 'bob-agent', terminal: false },
  rows: [past, ended],
  said: [theirs(1)],
  level: 'work',
};
const act = (more: Partial<ActFacts>) => mayAct({ ...facts, ...more });
const DOING = 'Your session s-private is doing this task. /cmw:take task-41 moves it.';
const GONE =
  'This task is no longer with this session. Say in its thread what you did; /cmw:take task-41 brings it back.';

describe('mayAct(), by caller and phase', () => {
  it.each([
    // caller, offered to s-private, taken on by it, ended
    ['the session it was handed to', own, null, null, GONE],
    ['the window', window, null, DOING, null],
    ['an active session', active, null, DOING, null],
    ['a private session that never had it', other, null, DOING, null],
    ['a private session that had it before', former, GONE, DOING, GONE],
  ])('%s', (_who, session, whileOffered, whileTaken, after) => {
    expect(act({ session, rows: [past, row] })).toBe(whileOffered);
    expect(act({ session, rows: [past, taken] })).toBe(whileTaken);
    expect(act({ session })).toBe(after);
  });

  it('whoever took the thread may act after the end, and so may anyone without a hand-over', () => {
    expect(act({ owns: true })).toBeNull();
    expect(act({ rows: [] })).toBeNull();
  });

  it('handed to the same session again: it may act', () => {
    expect(act({ session: former, rows: [past, { ...taken, session_id: 's-former' }] })).toBeNull();
  });

  it('a pointer that never left: the session never had the task', () => {
    const refused = handOver({ task_id: 41, ended: 'refused', ended_at: minute(2) });
    expect(act({ rows: [refused] })).toBeNull();
    expect(act({ rows: [{ ...refused, resent: 1 }] })).toBe(GONE);
  });

  it('claimed from the board after its hand-over ended: a new start', () => {
    const claim = ours(9, { messageKind: 'task', taskAction: 'claim', at: minute(40) });
    expect(act({ said: [claim] })).toBeNull();
    expect(act({ said: [{ ...claim, at: minute(3) }] })).toBe(GONE);
    expect(act({ said: [{ ...claim, mine: false }] })).toBe(GONE);
  });

  it.each<[string, Partial<ActFacts>]>([
    ['finished', { task: { assignee: 'bob-agent', terminal: true } }],
    ["somebody else's", { task: { assignee: 'carol-agent', terminal: false } }],
    ['on the board', { task: { assignee: null, terminal: false } }],
    ['on a level without tasks', { level: 'answer' }],
    ['with handing over off', { level: 'off' }],
  ])('%s: as if it had never been handed over', (_case, more) => {
    expect(act({ ...more, session: other, rows: [taken] })).toBeNull();
    expect(act(more)).toBeNull();
  });
});
