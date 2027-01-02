import { describe, expect, it } from 'vitest';
import {
  handOver,
  minute,
  ours,
  privateSession,
  theirs,
  windowSession,
} from '../../testing/hand-overs';
import { assignment } from './answers';
import { type HandOverFacts, repeated, type TaskToOffer } from './rules';
import { offerable } from './task-rules';

const fromHub = { from: 'mesh-hub', kind: 'service', messageKind: 'task' } as const;
const assigned = theirs(1, { ...fromHub, taskAction: 'assign' });
const task: TaskToOffer = {
  assignee: 'bob-agent',
  createdBy: 'alice-agent',
  trust: 'team',
  mayAccept: true,
  terminal: false,
  maker: 'agent',
  busy: [],
};
/** A teammate's task this agent has not accepted, and the window names its private session. */
const may: HandOverFacts = {
  agentId: 'bob-agent',
  thread: { kind: 'task', status: 'open' },
  opening: null,
  callerId: 's-window',
  targetId: 's-private',
  sessions: [
    windowSession({ clientVersion: '0.11.0' }),
    privateSession({ clientVersion: '0.11.0' }),
  ],
  holder: 's-window',
  level: 'work',
  atMost: undefined,
  paused: false,
  said: [assigned],
  rows: [],
  task,
};
const but = (more: Partial<TaskToOffer>) => ({ task: { ...task, ...more } });
const used = handOver({ task_id: 7, ended: 'returned', ended_at: minute(31) });
/** Its pointer never left the laptop. */
const unsent = handOver({ task_id: 7, ended: 'refused', ended_at: minute(1) });
const open = handOver({ task_id: 7 });

describe('offerable()', () => {
  it.each<[string, Partial<HandOverFacts>]>([
    ['a teammate made it', {}],
    ['a human made it', but({ createdBy: 'carol', maker: 'human' })],
    ['no session is named yet', { targetId: null }],
    ['another session has a task', but({ busy: ['s-other'] })],
    ['the pointer to another never left', { rows: [{ ...unsent, session_id: 's-first' }] }],
    [
      'it was assigned anew since it was handed over',
      { said: [assigned, theirs(40, { ...fromHub, taskAction: 'handoff' })], rows: [used] },
    ],
  ])('offers a task when %s', (_when, more) => {
    expect(offerable({ ...may, ...more })).toBeNull();
  });

  // What the caller can do least about comes first: each case also has the faults of all below it.
  const cases: [string, Partial<HandOverFacts>, RegExp][] = [
    ['the caller is a private session', { callerId: 's-private' }, /Only the active mesh window/],
    ['it is handed over now', { rows: [open] }, /already handed over, so leave it to that session/],
    ['it is finished', but({ terminal: true }), /is finished/],
    ['its thread is closed', { thread: { kind: 'task', status: 'closed' } }, /thread is closed/],
    [
      'this agent is only asked to review it',
      {
        ...but({ assignee: 'carol-agent' }),
        said: [theirs(1, { ...fromHub, messageKind: 'review', taskAction: 'review_requested' })],
      },
      /asked you to review/,
    ],
    ["it is somebody else's", but({ assignee: 'carol-agent' }), /assigned to somebody else/],
    ["it is nobody's", but({ assignee: null }), /assigned to nobody/],
    ['it came from outside', but({ trust: 'external' }), /from outside the team/],
    ['this agent made it', but({ createdBy: 'bob-agent' }), /You made this task/],
    ['a rule or the hub made it', but({ maker: 'service' }), /A rule or the hub made/],
    ['its maker left the team', but({ maker: undefined }), /is no longer on the team/],
    ['it can not be accepted', but({ mayAccept: false }), /accepted already, or its workflow/],
    ['no message assigned it', { said: [ours(40)] }, /finds no message that assigned/],
    ['another session holds it', { holder: 's-other' }, /Another open session/],
    ['the window had its one try', { rows: [used] }, /already chose a session for this task/],
    [
      'the window is too old',
      { sessions: [windowSession({ clientVersion: '0.10.0' }), ...may.sessions.slice(1)] },
      /This window's plugin is too old to hand a task over/,
    ],
    ['the mesh is paused', { paused: true }, /paused/],
    [
      'the last pointer is still being taken back',
      { rows: [{ ...unsent, session_id: 's-first', withdraw: 1 }] },
      /still being taken back/,
    ],
    ['the session was tried in vain', { rows: [unsent] }, /could not be sent to that session/],
    ['the session is not open', { targetId: 's-gone' }, /No open session/],
    [
      'the session is away',
      { sessions: [...may.sessions.slice(0, 1), privateSession({ liveness: 'away' })] },
      /cannot be reached/,
    ],
    ['the session has a task', but({ busy: ['s-private'] }), /That session has a task already/],
    [
      'the session is too old',
      { sessions: [...may.sessions.slice(0, 1), privateSession({ clientVersion: '0.10.0' })] },
      /That session's plugin is too old/,
    ],
  ];

  it.each(cases)('refuses when %s', (_when, more, sentence) => {
    expect(offerable({ ...may, ...more })).toMatch(sentence);
  });

  it('names a fixed reason before one the window could clear', () => {
    const fixed = but({ trust: 'external', mayAccept: false, busy: ['s-private'] });
    expect(offerable({ ...may, ...fixed, paused: true, holder: 's-other' })).toMatch(/outside/);
    // Else the window would go on with what the session is doing.
    expect(offerable({ ...may, ...but({ mayAccept: false }), rows: [open] })).toMatch(/leave it/);
  });

  it('says one plain sentence that names no session', () => {
    for (const [, more] of cases) {
      const sentence = offerable({ ...may, ...more }) ?? '';
      expect(sentence).toMatch(/^[A-Z][^.]*\.$/);
      expect(sentence).not.toMatch(/\bs-/);
    }
  });

  it('judges everything that is no task as a question', () => {
    expect(offerable({ ...may, task: null })).toMatch(/Only a question/);
  });
});

describe('assignment()', () => {
  it("is the hub's newest one to this agent, and none of its other notices", () => {
    const again = theirs(2, { ...fromHub, taskAction: 'handoff' });
    const said = [
      assigned,
      again,
      theirs(3, { ...fromHub, taskAction: 'request_changes' }),
      theirs(4, { ...fromHub, taskAction: 'assign', toMe: false }),
      theirs(5, { ...fromHub, taskAction: 'assign', action: false }),
      theirs(6, { ...fromHub, kind: 'agent', taskAction: 'handoff' }),
      theirs(7, { messageKind: 'ask' }),
    ];
    expect(assignment(said)).toBe(again);
    expect(assignment(said.slice(2))).toBeUndefined();
  });

  it('a claim never is one: who claims a task gets no message', () => {
    expect(assignment([theirs(1, { ...fromHub, taskAction: 'claim' })])).toBeUndefined();
  });

  it('a task that was made with its assignee counts', () => {
    const made = theirs(1, { ...fromHub, taskAction: 'assigned' });
    expect(assignment([made])).toBe(made);
  });
});

describe('repeated(), for a task', () => {
  it('is the same row, open or ended, until the task is assigned anew', () => {
    for (const row of [open, used]) expect(repeated({ ...may, rows: [row] })).toBe(row);
    const said = [assigned, theirs(40, { ...fromHub, taskAction: 'assign' })];
    expect(repeated({ ...may, rows: [used], said })).toBeNull();
  });

  it('is none once the level has no tasks: the window gets the sentence of that level', () => {
    expect(repeated({ ...may, rows: [open], level: 'answer', task: null })).toBeNull();
  });
});
