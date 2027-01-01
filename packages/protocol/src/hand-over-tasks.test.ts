import { isAtLeast, TASK_HAND_OVER_MIN_VERSION, VERSION } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { DomainEvent } from './events';
import { AT, helloFrom, inboxOf, read, relay, SESSION, THREAD } from './hand-over.fixture';
import * as released from './released-0.10.0.fixture';
import { RPC_METHODS } from './rpc';
import { SessionAck, SessionInbound } from './sessions';
import { Task } from './tasks';

const task = {
  id: 'T-7',
  title: 'Retry payouts',
  description: '',
  workflow: 'feature',
  state: 'in_progress',
  terminal: false,
  priority: 'normal',
  labels: [],
  repo: null,
  area: null,
  baseBranch: null,
  branch: null,
  prUrl: null,
  doneWhen: null,
  assignee: 'bob-agent',
  reviewers: [],
  reviewRound: 0,
  createdBy: 'alice-agent',
  planId: null,
  threadId: THREAD,
  dependsOn: [],
  trust: 'team',
  createdAt: AT,
  updatedAt: AT,
};
const detail = { ...task, history: [], reviews: [], availableActions: [] };
const peek = { threads: 1, actions: 1, from: ['alice-agent'], external: false, waiting: 0 };

const result = <M extends keyof typeof RPC_METHODS>(method: M) => RPC_METHODS[method].result;

describe('handing a task over: 0.10.0 and this version', () => {
  const handOver = { returnMinutes: 30 };
  const passed = (more: object) => ({ relay: { ...relay, ...more }, open: true, repeated: false });
  const answer = passed({ handOver });
  const tasks = [{ threadId: THREAD, taskId: 'T-7', state: 'working' }];

  // What this version may send, and what 0.10.0 makes of it, which is also what it sends itself.
  it.each([
    [
      'hello with the level work',
      result('session.hello'),
      released.HelloResult,
      helloFrom({ handOver: { level: 'work' } }),
      helloFrom({}),
    ],
    [
      'a pointer for a task',
      SessionInbound,
      released.SessionInbound,
      { ...relay, handOver: { ...handOver, task: true } },
      { ...relay, handOver },
    ],
    [
      'an ack that says not now',
      SessionAck,
      released.SessionAck,
      { delivered: [], forwarded: false, reason: 'busy', notNow: true },
      { delivered: [], forwarded: false, reason: 'busy' },
    ],
    [
      'a thread',
      result('thread.get'),
      released.ThreadGetResult,
      { ...read, handedTask: true },
      read,
    ],
    [
      'an inbox',
      result('inbox.get'),
      released.InboxGetResult,
      inboxOf({ handedTask: true }),
      inboxOf({}),
    ],
    ['a peek', result('inbox.peek'), released.InboxPeekResult, { ...peek, tasks }, peek],
    [
      'a task list',
      result('task.list'),
      released.TaskListResult,
      { tasks: [{ ...task, doneBy: SESSION }] },
      { tasks: [task] },
    ],
    [
      'a task',
      result('task.get'),
      released.TaskGetResult,
      { ...detail, doneBy: SESSION, handedTask: true },
      detail,
    ],
    [
      "a hand-over's result",
      result('session.hand_over'),
      released.HandOverResult,
      { passed: passed({ handOver: { ...handOver, task: true } }), kind: 'task' },
      { passed: answer },
    ],
  ])('%s', (_what, now, old, sent, plain) => {
    expect(now.parse(sent)).toEqual(sent);
    expect(old.parse(sent)).toEqual(plain);
    expect(now.parse(plain)).toEqual(plain);
  });

  it("a laptop's limit goes with a take, and only a known one", () => {
    const { params } = RPC_METHODS['session.take'];
    for (const atMost of ['off', 'answer', 'work']) {
      expect(params.parse({ threadId: THREAD, atMost })).toEqual({ threadId: THREAD, atMost });
    }
    expect(params.parse({ threadId: THREAD })).toEqual({ threadId: THREAD });
    expect(params.safeParse({ threadId: THREAD, atMost: 'everything' }).success).toBe(false);
  });

  it('starts with 0.11.0, which this version is or follows', () => {
    expect(TASK_HAND_OVER_MIN_VERSION).toBe('0.11.0');
    expect(isAtLeast(VERSION, TASK_HAND_OVER_MIN_VERSION)).toBe(true);
  });
});

describe('doneBy, the session that has the task', () => {
  const told = { ...task, doneBy: SESSION };

  it('is no part of a task', () => {
    expect(Task.parse(told)).toEqual(task);
  });

  it.each([
    ['task.created', { task: told }, { task }],
    [
      'task.changed',
      { task: told, action: 'start', from: 'backlog', to: 'in_progress', actor: 'bob', note: null },
      { task, action: 'start', from: 'backlog', to: 'in_progress', actor: 'bob', note: null },
    ],
  ])('does not go out with the feed event %s', (type, data, sent) => {
    expect(DomainEvent.parse({ id: 'e1', type, at: AT, data }).data).toEqual(sent);
  });

  it('comes back from no call but the two that read tasks', () => {
    for (const method of ['task.create', 'task.act', 'review.request', 'review.submit'] as const) {
      expect(result(method).parse({ ...detail, doneBy: SESSION }), method).toEqual(detail);
    }
  });
});
