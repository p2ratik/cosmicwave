import { MINUTE_MS } from '@cosmicwave/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTaskHub, type TaskHub } from '../../testing/hand-over-tasks';
import { createHandOversModule } from '.';

/** Nobody is told of a cancelled task, no end closes the thread, and an approval finishes it. */
const QUIET = {
  id: 'quiet',
  initial: 'backlog',
  states: {
    backlog: { label: 'Backlog' },
    assigned: { label: 'Assigned', onEnter: ['notify_assignee'] },
    in_progress: { label: 'In progress' },
    in_review: { label: 'In review', onEnter: ['request_reviews'] },
    done: { label: 'Done', terminal: true },
    cancelled: { label: 'Cancelled', terminal: true },
  },
  transitions: [
    { action: 'assign', from: ['backlog'], to: 'assigned', by: ['system'], requires: ['to'] },
    { action: 'triage', from: ['assigned'], to: 'assigned', by: ['assignee'] },
    { action: 'accept', from: ['assigned'], to: 'in_progress', by: ['assignee'] },
    { action: 'reopen', from: ['in_progress'], to: 'assigned', by: ['human'] },
    { action: 'submit', from: ['in_progress'], to: 'in_review', by: ['assignee'] },
    { action: 'approve', from: ['in_review'], to: 'done', by: ['system'] },
    { action: 'cancel', from: '*', to: 'cancelled', by: ['creator', 'human'] },
  ],
};

let open: TaskHub | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await open?.hub.stop();
  open = null;
});
const start = async () => {
  open = await createTaskHub({ workflows: [QUIET] });
  return open;
};
/** A task handed to `p`, which took it on unless it is only offered. */
const handed = async (h: TaskHub, { workflow = 'feature', offered = false } = {}) => {
  const made = await h.task({ workflow });
  await h.handOver(made.t, { sessionId: h.p });
  if (!offered) await h.act(made.key, 'accept', { session: h.p });
  return made;
};
const PR = { prUrl: 'https://github.com/acme/web/pull/9' };
const review = (h: TaskHub, key: string) =>
  h.call(
    'review.submit',
    { taskId: key, verdict: 'approve', body: 'good' },
    { caller: 'discord-bridge', actAs: 'carol', session: null },
  );
/** An approved task of the default workflow, which `p` may complete. */
const approved = async (h: TaskHub) => {
  const made = await handed(h);
  await h.act(made.key, 'submit', { session: h.p }, PR);
  await review(h, made.key);
  expect(h.row().ended).toBeNull();
  return made;
};
const PASSED = ["Bob's window passed this task on. Updates come here.", ['alice-agent']];

/** Somebody else ended it: it waits for its session to read that. */
const overOnceRead = async (h: TaskHub, t: number) => {
  await h.after(MINUTE_MS);
  expect(h.row().ended).toBeNull();
  await h.read(h.p, t);
  await h.after(MINUTE_MS);
  await isOver(h, t);
};

/** Over, and nobody hears that the thread waits for anyone: not now, and not when it was due. */
const isOver = async (h: TaskHub, t: number) => {
  expect(h.row()).toMatchObject({ ended: 'over' });
  expect(h.events().at(-1)).toMatchObject({ phase: 'over' });
  await h.after(31 * MINUTE_MS);
  expect(h.said(t)).toEqual([PASSED]);
  expect(await h.read(h.p, t)).not.toHaveProperty('handedTask');
};

describe('a task that is over ends its hand-over', () => {
  it('complete by the session itself ends the hand-over in the same step, though it gets no message', async () => {
    const h = await start();
    const { key, t } = await approved(h);
    await h.act(key, 'complete', { session: h.p });
    await isOver(h, t);
  });

  it('a person completes it: once the session has read that', async () => {
    const h = await start();
    const { key, t } = await approved(h);
    await h.act(key, 'complete', h.asHuman);
    await overOnceRead(h, t);
  });

  it("a review's verdict that moves it by itself to an end state, in a thread that stays open", async () => {
    const h = await start();
    const { key, t } = await handed(h, { workflow: 'quiet' });
    await h.act(key, 'submit', { session: h.p });
    await review(h, key);
    expect(h.messaging.thread(t).status).toBe('open');
    await overOnceRead(h, t);
  });
});

describe("a task that is no longer this agent's", () => {
  it('handed off', async () => {
    const h = await start();
    const { key, t } = await handed(h);
    await h.act(key, 'handoff', { session: h.p }, { to: 'carol-agent', note: 'yours' });
    await isOver(h, t);
  });

  it('assigned anew by a person while it was only offered', async () => {
    const h = await start();
    const { key, t } = await handed(h, { offered: true });
    await h.act(key, 'assign', h.asHuman, { to: 'carol-agent' });
    await isOver(h, t);
  });

  it('given back to the board by the window', async () => {
    const h = await start();
    const { key, t } = await handed(h, { offered: true });
    await h.act(key, 'decline', {}, { note: 'no time' });
    await isOver(h, t);
  });
});

it('somebody closes the thread: the session goes on with its task', async () => {
  const h = await start();
  const { key, t } = await handed(h);
  await h.call('thread.close', { threadId: `thr-${t}` }, h.asAlice);
  await h.after(MINUTE_MS);
  expect(h.row().ended).toBeNull();
  expect((await h.act(key, 'submit', { session: h.p }, PR)).state).toBe('in_review');
});

it('a closed thread and an offer nobody took on: it comes back when it is due', async () => {
  const h = await start();
  const { t } = await handed(h, { offered: true });
  h.messaging.closeThread(t, 'alice-agent');
  await h.after(30 * MINUTE_MS);
  expect(h.row().ended).toBe('returned');
});

it('reads the messages of a thread at a tick only when its task is finished', async () => {
  const h = await start();
  const { key } = await handed(h);
  const said = vi.spyOn(h.messaging, 'said');
  await h.hub.tick();
  expect(said).not.toHaveBeenCalled();
  await h.act(key, 'cancel', h.asHuman);
  await h.hub.tick();
  expect(said).toHaveBeenCalled();
});

describe('cancelled', () => {
  it('the session reads the notice, then the row ends', async () => {
    const h = await start();
    const { key, t } = await handed(h);
    await h.act(key, 'cancel', h.asHuman);
    await h.after(MINUTE_MS);
    expect(h.messaging.thread(t).status).toBe('closed');
    expect(h.row().ended).toBeNull();
    await h.read(h.w, t);
    await h.after(MINUTE_MS);
    expect(h.row().ended).toBeNull();
    await h.read(h.p, t);
    await h.after(MINUTE_MS);
    await isOver(h, t);
  });

  it('only offered and never read: it ends after the time', async () => {
    const h = await start();
    const { key, t } = await handed(h, { offered: true });
    await h.after(MINUTE_MS);
    await h.act(key, 'cancel', h.asAlice);
    await h.after(30 * MINUTE_MS - 1);
    expect(h.row().ended).toBeNull();
    await h.after(1);
    await isOver(h, t);
  });

  it('its session is not busy with it any more', async () => {
    const h = await start();
    const { key } = await handed(h);
    await h.act(key, 'cancel', h.asHuman);
    expect(h.row().ended).toBeNull();
    const next = await h.task();
    expect(await h.handOver(next.t, { sessionId: h.p })).toMatchObject({ passed: { open: true } });
  });

  it('a pause and a restart end nothing while it waits to be read', async () => {
    const h = await start();
    const { key, t } = await handed(h);
    await h.act(key, 'cancel', h.asHuman);
    const before = h.row();
    const { control, presence } = h.hub.services;
    control.pause('alice', null);
    await h.after(40 * MINUTE_MS);
    // Only the time that its last pointer has to be read stands still.
    const waits = { ...before, pointer_at: h.clock.now().toISOString() };
    expect(h.row()).toEqual(waits);
    // The next hub over the same database starts like this.
    createHandOversModule(h.hub.context, {
      ...{ messaging: h.messaging, sessions: h.sessions, control, presence, transport: null },
      taskFacts: (id) => h.tasks.handOverFacts(id),
    });
    expect(h.row()).toEqual(waits);
    await h.read(h.p, t);
    control.resume('alice');
    await h.after(0);
    await isOver(h, t);
  });

  it('and the session closes before it reads: over, and nobody hears that it waits', async () => {
    const h = await start();
    const { key, t } = await handed(h);
    await h.act(key, 'cancel', h.asHuman);
    h.sessions.close('bob-agent', h.p);
    expect(h.row().ended).toBe('over');
    expect(h.said(t)).toEqual([PASSED]);
  });

  it('in a workflow that sends no notice: the line that rides along tells the session', async () => {
    const h = await start();
    const { key, t } = await handed(h, { workflow: 'quiet' });
    await h.act(key, 'cancel', h.asHuman);
    await overOnceRead(h, t);
  });

  it('the same, only offered: it ends at once', async () => {
    const h = await start();
    const { key, t } = await handed(h, { workflow: 'quiet', offered: true });
    await h.act(key, 'cancel', h.asHuman);
    await isOver(h, t);
  });
});

it("sent back to where it can be accepted, still this agent's: the session goes on with it", async () => {
  const h = await start();
  const { key } = await handed(h, { workflow: 'quiet' });
  const before = h.row();
  await h.act(key, 'reopen', h.asHuman);
  await h.after(31 * MINUTE_MS);
  expect(h.row()).toEqual(before);
  expect((await h.act(key, 'accept', { session: h.p })).state).toBe('in_progress');
  expect(h.row()).toEqual(before);
});

it('another action than accept takes nothing on, and a move that changes neither ends nothing', async () => {
  const h = await start();
  const { key } = await handed(h, { workflow: 'quiet', offered: true });
  const before = h.row();
  await h.act(key, 'triage', { session: h.p });
  expect(h.row()).toEqual(before);
});

it('a move that fails leaves the row as it was', async () => {
  const h = await start();
  const { key } = await approved(h);
  const before = h.row();
  const events = h.events();
  // The last step of the call, after the hand-over ended.
  vi.spyOn(h.sessions, 'recordClaims').mockImplementationOnce(() => {
    expect(h.row().ended).toBe('over');
    throw new Error('disk full');
  });
  await expect(h.act(key, 'complete', { session: h.p })).rejects.toThrow('disk full');
  expect(h.row()).toEqual(before);
  expect(h.events()).toEqual(events);
  expect((await h.act(key, 'complete', { session: h.p })).state).toBe('done');
});
