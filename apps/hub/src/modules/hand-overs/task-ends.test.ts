import { describe, expect, it } from 'vitest';
import { handOver, minute, privateSession, theirs, windowSession } from '../../testing/hand-overs';
import { type TaskEndFacts, taskEndOf } from './task-ends';

const TAKEN = handOver({ task_id: 7, taken_at: minute(5), read_seq: 1 });
const live = { assignee: 'bob-agent', terminal: false };
const over = { ...live, terminal: true };
const notice = theirs(9, {
  ...{ kind: 'service', messageKind: 'task', taskAction: 'cancel', at: minute(100) },
});
const facts: TaskEndFacts = {
  now: minute(101),
  thread: { status: 'open' },
  sessions: [windowSession(), privateSession()],
  level: 'work',
  task: live,
  said: [theirs(1)],
  returnMinutes: 30,
};
const end = (more: Partial<TaskEndFacts>, row = TAKEN) => taskEndOf(row, { ...facts, ...more });

describe('taskEndOf()', () => {
  it('a task that goes on ends as any hand-over does', () => {
    expect(end({})).toBeNull();
    expect(end({ sessions: [] })).toBe('gone');
    expect(end({ level: 'answer' })).toBe('level');
    expect(end({}, handOver({ task_id: 7 }))).toBe('returned');
  });

  it('one that left and came back to a session with another task: over, but not before', () => {
    const aside = { ...TAKEN, stopped: 1 };
    expect(end({}, aside)).toBe('over');
    const left = {
      task: { ...live, assignee: 'carol-agent' },
      said: [{ ...notice, taskAction: 'assign' }],
    };
    expect(end(left, aside)).toBeNull();
  });

  it('a closed thread ends nothing while the task goes on', () => {
    expect(end({ thread: { status: 'closed' } })).toBeNull();
  });

  it("finished, or no longer this agent's: over, whatever else holds", () => {
    expect(end({ task: over })).toBe('over');
    expect(end({ task: over, sessions: [], level: 'off' })).toBe('over');
    expect(end({ task: { ...live, assignee: 'carol-agent' } })).toBe('over');
    expect(end({ task: { ...live, assignee: null } })).toBe('over');
  });

  it('cancelled: open until the session has read the notice, also in a closed thread', () => {
    const cancelled = { task: over, said: [theirs(1), notice] };
    expect(end(cancelled)).toBeNull();
    expect(end({ ...cancelled, thread: { status: 'closed' } })).toBeNull();
    expect(end(cancelled, { ...TAKEN, read_seq: 8 })).toBeNull();
    expect(end(cancelled, { ...TAKEN, read_seq: 9 })).toBe('over');
  });

  it('cancelled and not read: until returnMinutes after the pointer to the notice went, never before', () => {
    const cancelled = { task: over, said: [notice] };
    const later = (n: number, row: Partial<typeof TAKEN>) =>
      end({ ...cancelled, now: minute(n) }, { ...TAKEN, ...row });
    expect(later(999, { pointer_seq: 8, pointer_at: minute(100) })).toBeNull();
    expect(later(999, { pointer_seq: 9, pointer_at: null })).toBeNull();
    for (const pointer_seq of [9, 10]) {
      expect(later(149, { pointer_seq, pointer_at: minute(120) })).toBeNull();
      expect(later(150, { pointer_seq, pointer_at: minute(120) })).toBe('over');
    }
  });

  it('only offered, cancelled and not read: until returnMinutes after the notice', () => {
    const offered = handOver({ task_id: 7 });
    const cancelled = { task: over, said: [notice] };
    expect(end({ ...cancelled, now: minute(129) }, offered)).toBeNull();
    expect(end({ ...cancelled, now: minute(130) }, offered)).toBe('over');
  });

  it('cancelled, and the session can no longer read or the level has no tasks: over', () => {
    const cancelled = { task: over, said: [notice] };
    expect(end({ ...cancelled, sessions: [windowSession()] })).toBe('over');
    expect(end({ ...cancelled, level: 'answer' })).toBe('over');
  });

  it('only offered: the line that rides along, and a notice to somebody else, are none to wait for', () => {
    const offered = handOver({ task_id: 7 });
    expect(end({ task: over, said: [notice] }, offered)).toBeNull();
    for (const more of [{ action: false }, { toMe: false }, { taskAction: 'approve' }]) {
      expect(end({ task: over, said: [{ ...notice, ...more }] }, offered)).toBe('over');
    }
  });

  it('finished or given away by somebody else: open until the session has read that', () => {
    const line = (taskAction: string, action: boolean) => ({ ...notice, taskAction, action });
    for (const facts of [
      { task: over, said: [line('complete', false)] },
      { task: { ...live, assignee: 'carol-agent' }, said: [line('assign', true)] },
    ]) {
      expect(end(facts)).toBeNull();
      expect(end(facts, { ...TAKEN, read_seq: 9 })).toBe('over');
      const pointed = { ...TAKEN, pointer_seq: 9, pointer_at: minute(100) };
      expect(end({ ...facts, now: minute(130) }, pointed)).toBe('over');
    }
  });
});
