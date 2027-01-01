import { describe, expect, it } from 'vitest';
import { agent, baseTask, createTaskHarness, human } from '../../testing/tasks';

const mine = { ...baseTask, assignee: 'bob-agent' };
const fresh = {
  assignee: 'bob-agent',
  createdBy: 'alice-agent',
  trust: 'team',
  mayAccept: true,
  waiting: false,
  terminal: false,
};

describe('handOverFacts()', () => {
  it('of a task just assigned, then accepted, then cancelled', () => {
    const { tasks } = createTaskHarness();
    tasks.create(mine, agent('alice-agent'));
    expect(tasks.handOverFacts(1)).toEqual(fresh);
    tasks.act(1, 'accept', {}, agent('bob-agent'));
    expect(tasks.handOverFacts(1)).toEqual({ ...fresh, mayAccept: false });
    tasks.act(1, 'cancel', {}, human('alice'));
    expect(tasks.handOverFacts(1)).toEqual({ ...fresh, mayAccept: false, terminal: true });
  });

  it('with nobody to accept it, from outside, and of no task', () => {
    const { tasks } = createTaskHarness([]);
    tasks.create({ ...baseTask, labels: ['nothing-matches'] }, human('alice'));
    expect(tasks.handOverFacts(1)).toMatchObject({ assignee: null, mayAccept: false });
    tasks.create({ ...mine, trust: 'external' }, human('alice'));
    expect(tasks.handOverFacts(2)).toMatchObject({ trust: 'external', createdBy: 'alice' });
    expect(tasks.handOverFacts(3)).toBeNull();
  });

  it('waits until the tasks it depends on are done', () => {
    const { tasks } = createTaskHarness();
    tasks.create({ ...baseTask, assignee: 'carol-agent' }, agent('alice-agent'));
    tasks.create({ ...mine, dependsOn: [1] }, agent('alice-agent'));
    expect(tasks.handOverFacts(2)).toMatchObject({ waiting: true });
    tasks.act(1, 'cancel', {}, human('alice'));
    expect(tasks.handOverFacts(2)).toMatchObject({ waiting: false });
  });
});
