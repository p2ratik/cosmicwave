import { describe, expect, it } from 'vitest';
import { handOver, minute, ours, theirs } from '../../testing/hand-overs';
import type { HandOverRow } from './hand-overs.repo';
import { type BackFacts, goesOn } from './task-back';

const gone = handOver({
  ...{ task_id: 7, created_at: minute(5), taken_at: minute(6), message_seq: 3 },
  ...{ ended: 'gone', ended_at: minute(90) },
});
const assigns = (seq: number) =>
  theirs(seq, { kind: 'service', messageKind: 'task', taskAction: 'assign' });
const task = { assignee: 'bob-agent', terminal: false };
/** The outside text was there before this hand-over. */
const said = [assigns(3), theirs(4, { external: true }), ours(5), theirs(9)];
const back = (more: Partial<BackFacts> = {}, row: HandOverRow = gone) =>
  goesOn(row, { last: row, task, level: 'work', said, ...more });

describe('goesOn()', () => {
  it('its session closed, and nobody did anything since', () => {
    expect(back()).toBe(true);
  });

  it('activated in the middle, it did the task as its own until it closed', () => {
    expect(back({}, { ...gone, ended: 'taken' })).toBe(true);
    expect(back({}, { ...gone, ended: 'taken', stopped: 1 })).toBe(false);
  });

  it('still open, because it closed in this step: whatever else holds', () => {
    const open = { ...gone, ended: null, ended_at: null };
    expect(back({ level: 'off', task: null }, open)).toBe(true);
  });

  it.each<[string, Partial<BackFacts>, Partial<HandOverRow>]>([
    ['it ended otherwise', {}, { ended: 'declined' }],
    ['somebody else did something', {}, { stopped: 1 }],
    ['there is a later hand-over', { last: { ...gone, id: 2 } }, {}],
    ['there is no such task', { task: null }, {}],
    ['the task is finished', { task: { ...task, terminal: true } }, {}],
    ["the task is somebody else's", { task: { ...task, assignee: 'carol-agent' } }, {}],
    ['the level has no tasks', { level: 'answer' }, {}],
    ['it was assigned anew', { said: [...said, assigns(12)] }, {}],
    ['outside text came', { said: [...said, theirs(12, { external: true })] }, {}],
  ])('not when %s', (_what, more, row) => {
    expect(back(more, { ...gone, ...row })).toBe(false);
  });

  it('outside text that was not for this agent does not count', () => {
    const other = theirs(12, { external: true, toMe: false });
    expect(back({ said: [...said, other] })).toBe(true);
  });
});
