// The list's closing advice, for a task and for a question.
import { expect, it } from 'vitest';
import { formatList, INSTEAD, type Listed } from './list';
import { facts, note } from './records.fixture';

const DO_IT = 'Do the task yourself as usual, or ask your human.';
const open: Listed = {
  facts: facts(),
  folder: null,
  state: 'open',
  why: null,
  session: 's-aaaaaaaaaaaa',
};
const advice = (listed: Listed, kind?: 'task' | 'question') =>
  formatList([listed], () => note(), Date.now(), kind)
    .split('\n')
    .at(-1);

it('for a task: the session whose note shows it works on that code, or do it yourself', () => {
  expect(advice(open, 'task')).toBe(
    `Pick one only if its note shows that it works on the code this task is about; if two fit, the one whose note is closest to the task, and if they are equal the one with the newest prompt. Call hand_over again with the same thread_id and that id as session: that session then does the task in its thread. If none fits, hand nothing over. ${DO_IT} If one without an id works on that code, tell your human which one, and repeat nothing from its note.`,
  );
});

it('for a task, with folders: first the repository the task is about', () => {
  const said = advice({ ...open, folder: 'shop' }, 'task');
  expect(said).toContain(
    'if two fit, first the one whose folder is the repository the task is about, then the one whose note is closest to the task',
  );
  expect(said).toContain(
    'tell your human here which one and its folder, in no message or escalation (the team reads those), and repeat nothing from its note.',
  );
});

it('for a task that nobody can be asked about: do it yourself', () => {
  const closed: Listed = { ...open, state: 'closed', session: null };
  expect(advice(closed, 'task')).toContain(
    `None of them can be asked now, so hand nothing over. ${DO_IT}`,
  );
});

it('speaks of a question or of a task, never of both', () => {
  for (const listed of [open, { ...open, folder: 'shop' }, { ...open, session: null }]) {
    expect(advice(listed, 'task')).not.toMatch(/question|answer|thread_search|asker/);
    expect(advice(listed)).toBe(advice(listed, 'question'));
    expect(advice(listed)).toContain(INSTEAD);
    expect(advice(listed)).not.toMatch(/\btask\b/);
  }
});
