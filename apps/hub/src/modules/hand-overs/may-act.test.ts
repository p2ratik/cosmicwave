import { describe, expect, it } from 'vitest';
import { handOver, minute, privateSession, windowSession } from '../../testing/hand-overs';
import { type ActFacts, mayAct } from './may-act';

const window = windowSession();
const own = privateSession();
const other = privateSession({ id: 's-other' });
const active = privateSession({ id: 's-active', active: true });
const offered = handOver({ task_id: 41 });
const taken = handOver({ task_id: 41, taken_at: minute(5) });
const ended = handOver({ task_id: 41, ended: 'returned', ended_at: minute(31) });
const facts: ActFacts = {
  agentId: 'bob-agent',
  session: own,
  owns: false,
  task: { assignee: 'bob-agent', terminal: false },
  last: taken,
  level: 'work',
};
const DOING = 'Your session s-private is doing this task. /cmw:take task-41 moves it.';
const BACK =
  'This task went back to your mesh window. Say in its thread what you did; /cmw:take task-41 brings it back.';

describe('mayAct()', () => {
  it.each<[string, Partial<ActFacts>, string | null]>([
    ['taken on: its own session', {}, null],
    ['taken on: the window', { session: window }, DOING],
    ['taken on: another private session', { session: other }, DOING],
    ['taken on: an active session', { session: active }, DOING],
    ['only offered: its own session', { last: offered }, null],
    ['only offered: the window', { last: offered, session: window }, null],
    ['only offered: an active session', { last: offered, session: active }, null],
    ['only offered: another private session', { last: offered, session: other }, DOING],
    ['ended: its own session', { last: ended }, BACK],
    ['ended: another private session', { last: ended, session: other }, BACK],
    ['ended: the window', { last: ended, session: window }, null],
    ['ended: an active session', { last: ended, session: active }, null],
    ['ended: the private session that took the thread', { last: ended, owns: true }, null],
    ['never handed over', { last: undefined, session: other }, null],
  ])('%s', (_case, more, answer) => {
    expect(mayAct({ ...facts, ...more })).toBe(answer);
  });

  it('back on the board: still refused, or nobody would hear that the session claimed it', () => {
    const task = { assignee: null, terminal: false };
    expect(mayAct({ ...facts, last: ended, task })).toBe(BACK);
  });

  it.each<[string, Partial<ActFacts>]>([
    ['finished', { task: { assignee: 'bob-agent', terminal: true } }],
    ["somebody else's", { task: { assignee: 'carol-agent', terminal: false } }],
    ['on a level without tasks', { level: 'answer' }],
    ['with handing over off', { level: 'off' }],
  ])('%s: the workflow alone decides', (_case, more) => {
    expect(mayAct({ ...facts, ...more, session: other })).toBeNull();
    expect(mayAct({ ...facts, ...more, last: ended })).toBeNull();
  });
});
