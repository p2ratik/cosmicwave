import type { RpcResult } from '@cosmicwave/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import type { As } from '../../testing/hand-over-hub';
import { createTaskHub, type TaskHub } from '../../testing/hand-over-tasks';
import { HandOversRepo } from '../hand-overs/hand-overs.repo';

let open: TaskHub | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await open?.hub.stop();
  open = null;
});
/** `p` does one task, and is offered none of the other two. */
const start = async () => {
  const h = await createTaskHub();
  open = h;
  const { key } = await h.handed();
  const list = async (as?: As, more: object = {}) =>
    ((await h.call('task.list', more, as)) as RpcResult<'task.list'>).tasks;
  const get = (as?: As) => h.call('task.get', { taskId: key }, as) as Promise<object>;
  return { h, key, list, get };
};

it("a restarted window's task.list says who is doing the task", async () => {
  const { h, key, list, get } = await start();
  const other = await h.task();
  await h.act(key, 'accept', { session: h.p });
  h.sessions.close('bob-agent', h.w);
  const session = h.activate(await h.session('bob-agent', { meshWindow: true }));
  const tasks = await list({ session }, { assignee: 'me' });
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t.doneBy]));
  expect(byId).toEqual({ [key]: h.p, [other.key]: undefined });
  expect(await get({ session })).toMatchObject({ doneBy: h.p });
  expect(await get({ session: h.p })).toMatchObject({ doneBy: h.p });
});

it('a task that is only offered has none, nor has one whose session closed or that is over', async () => {
  const { h, key, list, get } = await start();
  const none = async () => {
    expect((await list({}, { includeTerminal: true }))[0]).not.toHaveProperty('doneBy');
    expect(await get()).not.toHaveProperty('doneBy');
  };
  await none();
  await h.act(key, 'accept', { session: h.p });
  expect(await get()).toHaveProperty('doneBy');
  await h.act(key, 'cancel', h.asHuman);
  expect(h.row().ended).toBeNull();
  await none();
});

it('nobody else is told: no other agent, no human, no bridge, and not the feed', async () => {
  const { h, key, list, get } = await start();
  await h.act(key, 'accept', { session: h.p });
  await h.act(key, 'block', { session: h.p }, { note: 'a key is missing' });
  const bridge: As = { caller: 'discord-bridge', session: null };
  const bob: As = { ...bridge, actAs: 'bob' };
  for (const as of [h.asAlice, h.asHuman, bob, bridge]) {
    expect(JSON.stringify([await list(as), await get(as)])).not.toContain('doneBy');
  }
  await h.hub.context.outbox.flush();
  const published = h.ports.events.filter((e) => e.type.startsWith('task.'));
  expect(published.map((e) => e.type)).toEqual(
    expect.arrayContaining(['task.created', 'task.changed']),
  );
  const text = JSON.stringify(published);
  for (const word of ['doneBy', h.p]) expect(text).not.toContain(word);
});

it('a list asks once, however many tasks it has', async () => {
  const { h, list } = await start();
  for (let i = 0; i < 4; i += 1) await h.task();
  const asked = vi.spyOn(HandOversRepo.prototype, 'openTasks');
  expect(await list()).toHaveLength(5);
  expect(asked).toHaveBeenCalledTimes(1);
});
