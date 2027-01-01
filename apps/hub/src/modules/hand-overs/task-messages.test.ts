import type { MeshMessage } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import type { Said } from '../../contracts';
import { handOver, minute, ours, theirs } from '../../testing/hand-overs';
import { beingWithdrawn } from './rules';
import { endNotice, nextPointer, outOfDate, type PointerFacts } from './task-messages';

const MINE = { assignee: 'bob-agent', terminal: false };
const DONE = { ...MINE, terminal: true };
const CAROLS = { ...MINE, assignee: 'carol-agent' };
const taken = handOver({ task_id: 7, taken_at: minute(2), read_seq: 2 });
/** A line of the hub's about the task. */
const notice = (seq: number, taskAction: string, more: Partial<Said> = {}): Said =>
  theirs(seq, { kind: 'service', from: 'hub', messageKind: 'task', taskAction, ...more });

describe('nextPointer()', () => {
  const next = (said: Said[], row = taken, more: Partial<PointerFacts> = {}) => {
    const step = nextPointer(row, {
      said,
      unread: said.map((m) => ({ id: m.id, trust: m.external ? 'external' : 'team' })),
      ...{ task: MINE, now: minute(20), returnMinutes: 30 },
      ...more,
    });
    return step && [step.message.seq, step.drop];
  };
  const out = { ...taken, pointer_seq: 5, pointer_at: minute(10) };

  it('the newest action message it has not read; a status line alone starts nothing', () => {
    expect(next([theirs(3), theirs(4), theirs(5, { action: false })])).toEqual([4, true]);
    expect(next([theirs(5, { action: false })])).toBeNull();
    expect(next([theirs(2)])).toBeNull();
    expect(next([])).toBeNull();
  });

  it('what the agent was given before counts as known, and so does what it was handed', () => {
    expect(next([theirs(5)], taken, { unread: [] })).toBeNull();
    expect(next([theirs(1)], { ...taken, read_seq: 0 })).toBeNull();
  });

  it('one at a time: none while the last is not read, then for the newest', () => {
    const said = [theirs(5), theirs(6), theirs(7)];
    expect(next(said, out)).toBeNull();
    expect(next(said, { ...out, read_seq: 5 })).toEqual([7, true]);
  });

  it('not read in the time: the last is dropped, and one goes again', () => {
    expect(next([theirs(5)], out, { now: minute(39) })).toBeNull();
    expect(next([theirs(5)], out, { now: minute(40) })).toEqual([5, true]);
    expect(next([theirs(5), theirs(6)], out, { now: minute(40) })).toEqual([6, true]);
  });

  it('owed still: the same one as it is, a newer one after the last is dropped', () => {
    const owed = { ...out, pointer_at: null };
    expect(next([theirs(5)], owed)).toEqual([5, false]);
    expect(next([theirs(5), theirs(6)], owed)).toEqual([6, true]);
  });

  it('none while something from outside waits there', () => {
    expect(next([theirs(5), theirs(6, { external: true, action: false })])).toBeNull();
  });

  it('the line that says the task is over counts, though it is a status', () => {
    const over = [notice(5, 'complete', { action: false })];
    expect(next(over)).toBeNull();
    expect(next(over, taken, { task: DONE })).toEqual([5, true]);
  });
});

describe('endNotice()', () => {
  const told = (said: Said[], task = DONE, row = taken) => endNotice(row, said, task)?.seq;

  it('none while the task goes on', () => {
    expect(told([notice(5, 'cancel')], MINE)).toBeUndefined();
  });

  it('finished by somebody else: what was said of the last move, a status too', () => {
    expect(told([notice(5, 'approve'), notice(6, 'cancel')])).toBe(6);
    expect(told([notice(5, 'approve'), notice(6, 'complete', { action: false })])).toBe(6);
    expect(told([notice(6, 'complete'), notice(7, 'complete', { toMe: false })])).toBe(6);
  });

  it('finished by this agent: nothing told it', () => {
    const own = ours(6, { messageKind: 'task', taskAction: 'complete' });
    expect(told([notice(5, 'approve'), own])).toBeUndefined();
  });

  it("given to somebody else: the line that took it away, not what follows of the other's work", () => {
    const moved = notice(5, 'assign', { from: 'alice', kind: 'human' });
    const later = notice(6, 'accept', { action: false });
    expect(told([notice(1, 'assign'), moved, later], CAROLS)).toBe(5);
    expect(told([notice(1, 'assign'), later], CAROLS)).toBeUndefined();
    expect(told([moved, later], { ...CAROLS, terminal: true })).toBe(5);
  });

  it("only offered: the hub's notice that it was cancelled, and nothing else", () => {
    const offered = handOver({ task_id: 7 });
    expect(told([notice(5, 'cancel')], DONE, offered)).toBe(5);
    expect(told([notice(5, 'complete')], DONE, offered)).toBeUndefined();
    expect(told([notice(5, 'assign')], CAROLS, offered)).toBeUndefined();
  });
});

it('a withdrawal stands in the way of the message it names: the last one pointed to', () => {
  const row = handOver({ ended: 'declined', ended_at: minute(9), withdraw: 1, pointer_seq: 5 });
  expect(beingWithdrawn([row], theirs(5))).not.toBeNull();
  expect(beingWithdrawn([row], theirs(1))).toBeNull();
});

describe('outOfDate()', () => {
  const m = (id: string, kind: MeshMessage['kind'], trust: MeshMessage['trust'] = 'team') => ({
    ...{ id, kind, trust },
  });

  it('what was said of a task before its last word, up to the first thing that is not', () => {
    const lines = [m('a', 'review'), m('b', 'task'), m('end', 'task')];
    expect(outOfDate(lines, 'end')?.id).toBe('b');
    expect(outOfDate(lines, null)?.id).toBe('end');
    expect(outOfDate([m('a', 'task'), m('word', 'reply'), m('b', 'task')], null)?.id).toBe('a');
    expect(outOfDate([m('a', 'task'), m('b', 'task', 'external')], null)?.id).toBe('a');
    expect(outOfDate([m('word', 'reply'), m('b', 'task')], null)).toBeUndefined();
    expect(outOfDate([], null)).toBeUndefined();
  });
});
