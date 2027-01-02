// Which of this agent's own sessions does a task, as task_list and task_get show it.
import { expect, it } from 'vitest';
import { fakeHub, text } from './fake-hub';
import { callTool } from './registry';

const OTHER = 's-bbbbbbbbbbbb';
const task = (more: object = {}) => ({
  ...{ id: 'task-3', title: 'Fix it', description: '', state: 'in_progress', terminal: false },
  ...{ workflow: 'feature', priority: 'normal', assignee: 'alice-agent', createdBy: 'bob-agent' },
  ...{ reviewers: [], reviewRound: 0, dependsOn: [], threadId: 'thr-3', trust: 'team' },
  ...{ history: [], reviews: [], availableActions: [], repo: null, ...more },
});

async function shown(more: object) {
  const { deps } = fakeHub({ 'task.get': task(more), 'task.list': { tasks: [task(more)] } });
  return [
    text(await callTool('task_list', {}, deps)),
    text(await callTool('task_get', { task_id: 'task-3' }, deps)),
  ] as const;
}

it('names the session that does a task, in the list and in the task', async () => {
  const [list, one] = await shown({ doneBy: OTHER });
  const [plainList, plainOne] = await shown({});
  const mark = `being done by your session ${OTHER}: not yours to resume, answer or finish`;
  expect(list).toBe(`${plainList} · ${mark}`);
  const line = mark;
  expect(one.split('\n').filter((l) => l !== line)).toEqual(plainOne.split('\n'));
  expect(one.split('\n')).toContain(line);
});

// Its rules tell it to resume each task in progress, and they know nothing of hand-overs.
it('tells a restarted mesh window that only lists its tasks', async () => {
  const { deps } = fakeHub({ 'task.list': { tasks: [task({ doneBy: OTHER })] } });
  deps.window = { ...deps.window, state: 'verified' };
  const list = text(await callTool('task_list', {}, deps));
  expect(list).toContain('[in_progress]');
  expect(list).toContain('not yours to resume');
});

it('says so when it is the session that asks', async () => {
  const [list, one] = await shown({ doneBy: 's-aaaaaaaaaaaa' });
  expect(list.endsWith(' · being done by this session')).toBe(true);
  expect(one.split('\n')).toContain('being done by this session');
  expect(`${list}${one}`).not.toContain('your session');
});
