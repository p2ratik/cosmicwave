import { MINUTE_MS } from '@cosmicwave/common';
import { ReplyStatus } from '@cosmicwave/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskHub, type TaskHub } from '../../testing/hand-over-tasks';

let open: TaskHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async (overrides?: Record<string, unknown>) => {
  open = await createTaskHub(overrides);
  return open;
};
const HOUR_MS = 60 * MINUTE_MS;
const PASSED = ["Bob's window passed this task on. Updates come here.", ['alice-agent']];
const WAITS = ['This task waits for Bob now.', ['alice-agent']];
const YOURS = ['This thread needs you again. Read it before you answer.', ['bob-agent']];

describe('taking a task on', () => {
  it('accept from the private session moves the task, sets taken_at and claims no thread', async () => {
    const h = await start();
    const { key, t } = await h.handed();
    h.clock.advance(MINUTE_MS);
    expect((await h.act(key, 'accept', { session: h.p })).state).toBe('in_progress');
    expect(h.row()).toMatchObject({ taken_at: h.clock.now().toISOString(), ended: null });
    expect(h.sessions.ownerOf(t, 'bob-agent')).toBeNull();
  });

  it('an accept that the workflow refuses takes nothing on', async () => {
    const h = await start();
    const { key } = await h.handed();
    await h.act(key, 'cancel', h.asHuman);
    await expect(h.act(key, 'accept', { session: h.p })).rejects.toThrow(/Cannot "accept"/);
    expect(h.row().taken_at).toBeNull();
  });

  it('only accept does, and only by the session it was offered to', async () => {
    const h = await start();
    const { key } = await h.handed();
    await h.act(key, 'accept');
    await h.act(key, 'block', { session: h.p }, { note: 'a key is missing' });
    expect(h.row().taken_at).toBeNull();
  });

  it('a private session accepts a task that was never handed over: as today', async () => {
    const h = await start();
    const other = await h.handed();
    const { key, t } = await h.task();
    expect((await h.act(key, 'accept', { session: h.p })).state).toBe('in_progress');
    expect(h.rows()).toMatchObject([{ thread_id: other.t, taken_at: null }]);
    expect(h.sessions.ownerOf(t, 'bob-agent')).toBeNull();
  });

  it('a reply without a status takes it on; working and info do not', async () => {
    const h = await start();
    const { t } = await h.handed();
    for (const status of ['working', 'info']) await h.say(h.p, t, status);
    expect(h.row()).toMatchObject({ taken_at: null, ended: null });
    await h.say(h.p, t);
    const at = h.clock.now().toISOString();
    expect(h.row()).toMatchObject({ taken_at: at, ended: null });
    h.clock.advance(MINUTE_MS);
    await h.say(h.p, t, 'done');
    expect(h.row()).toMatchObject({ taken_at: at, ended: null });
    expect(h.sessions.ownerOf(t, 'bob-agent')).toBeNull();
  });
});

it.each(ReplyStatus.options)('a reply with the status %s', async (status) => {
  const h = await start();
  const { t } = await h.handed();
  await h.say(h.p, t, status);
  const { ended, taken_at } = h.row();
  const begun = !['working', 'info', 'declined'].includes(status);
  expect({ ended, begun: taken_at !== null }).toEqual({
    ended: status === 'declined' ? 'declined' : null,
    begun,
  });
});

describe('declining a task', () => {
  it.each([false, true])(
    'declined ends the row, tells the window and does not put the task on the board (taken on: %s)',
    async (taken) => {
      const h = await start();
      const { key, id, t } = await h.handed();
      if (taken) await h.act(key, 'accept', { session: h.p });
      const before = h.tasks.handOverFacts(id);
      await h.say(h.p, t, 'declined');
      expect(h.row()).toMatchObject({ ended: 'declined' });
      expect(h.said(t)).toEqual([PASSED, YOURS]);
      expect(h.tasks.handOverFacts(id)).toEqual(before);
      expect(before?.assignee).toBe('bob-agent');
      await expect(h.handOver(t, { sessionId: h.p })).resolves.toMatchObject({
        passed: { open: false },
      });
    },
  );
});

describe('while the session has it', () => {
  it.each([false, true])(
    'the window writes in the thread of a task under way: nothing closes (taken on: %s)',
    async (taken) => {
      const h = await start();
      const { t } = await h.handed();
      if (taken) await h.say(h.p, t);
      for (const status of [undefined, 'declined']) await h.say(h.w, t, status);
      expect(h.row().ended).toBeNull();
      expect(h.row().taken_at === null).toBe(!taken);
    },
  );

  it("30 minutes with no answer: the window's again", async () => {
    const h = await start();
    const { t } = await h.handed();
    await h.after(30 * MINUTE_MS - 1);
    expect(h.row().ended).toBeNull();
    await h.after(1);
    expect(h.row().ended).toBe('returned');
    expect(h.said(t)).toEqual([PASSED, YOURS, WAITS]);
  });

  it('taken on: hours later the row is still open, and a pause owes no pointer', async () => {
    const h = await start();
    const { key, t } = await h.handed();
    await h.act(key, 'accept', { session: h.p });
    await h.after(5 * HOUR_MS);
    h.hub.services.control.pause('alice', null);
    await h.after(HOUR_MS);
    h.hub.services.control.resume('alice');
    await h.after(HOUR_MS);
    const { ended, pointer_at, resent } = h.row();
    expect({ ended, resent, owed: pointer_at === null }).toEqual({
      ...{ ended: null, resent: 0, owed: false },
    });
    expect(h.said(t)).toEqual([PASSED]);
  });

  it('an undo that comes after the session took it on ends nothing', async () => {
    const h = await start();
    const { key, t } = await h.handed();
    await h.act(key, 'accept', { session: h.p });
    await h.undo(t);
    expect(h.row().ended).toBeNull();
  });

  it('the session closes: the window is told, and the line is true for work begun', async () => {
    const h = await start();
    const { key, t } = await h.handed();
    await h.act(key, 'accept', { session: h.p });
    h.sessions.close('bob-agent', h.p);
    expect(h.row().ended).toBe('gone');
    expect(h.said(t)).toEqual([PASSED, YOURS, WAITS]);
  });
});

describe('what a read says', () => {
  const taskGet = (h: TaskHub, key: string, as?: object) =>
    h.call('task.get', { taskId: key }, as) as Promise<{ handedTask?: true }>;

  it("a handed task's thread is never answer-only, and says handedTask to that session only", async () => {
    const h = await start();
    const { key, t } = await h.handed();
    await h.ask(t, { body: 'and the tests?' });
    const other = await h.session();
    const mine = async () => {
      const page = await h.read(h.p, t);
      expect(page).toMatchObject({ handedTask: true });
      expect(page).not.toHaveProperty('answerOnly');
      expect(await taskGet(h, key, { session: h.p })).toMatchObject({ handedTask: true });
      for (const session of [h.w, other]) {
        expect(await h.read(session, t)).not.toHaveProperty('handedTask');
        expect(await taskGet(h, key, { session })).not.toHaveProperty('handedTask');
      }
      expect(await taskGet(h, key, h.asAlice)).not.toHaveProperty('handedTask');
      expect(await taskGet(h, key, h.asHuman)).not.toHaveProperty('handedTask');
    };
    await mine();
    await h.act(key, 'accept', { session: h.p });
    await mine();
    await h.say(h.p, t, 'declined');
    const page = await h.read(h.p, t);
    for (const field of ['handedTask', 'answerOnly']) expect(page).not.toHaveProperty(field);
    expect(await taskGet(h, key, { session: h.p })).not.toHaveProperty('handedTask');
  });

  it("a teammate's question handed to the same session keeps its mark", async () => {
    const h = await start();
    await h.handed();
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    const page = await h.read(h.p, t);
    expect(page).toMatchObject({ answerOnly: true });
    expect(page).not.toHaveProperty('handedTask');
  });
});
