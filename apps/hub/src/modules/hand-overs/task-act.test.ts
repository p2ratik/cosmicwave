import { MINUTE_MS } from '@cosmicwave/common';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskHub, type TaskHub } from '../../testing/hand-over-tasks';

let open: TaskHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async () => {
  open = await createTaskHub();
  return open;
};
const doing = (h: TaskHub, key: string, session = h.p) => ({
  code: 'forbidden',
  message: `Your session ${session} is doing this task. /cmw:take ${key} moves it.`,
});
const back = (key: string) => ({
  code: 'forbidden',
  message: `This task is no longer with this session. Say in its thread what you did; /cmw:take ${key} brings it back.`,
});
const PR = { prUrl: 'https://github.com/acme/web/pull/9' };
const NOTE = { note: 'a key is missing' };
/** A task `p` was handed and accepted. */
const begun = async (h: TaskHub) => {
  const made = await h.handed();
  await h.act(made.key, 'accept', { session: h.p });
  return made;
};

describe('while a session works on a task', () => {
  it('the window acts: refused, with the session named; the session may go on', async () => {
    const h = await start();
    const { key } = await begun(h);
    for (const [action, more] of [
      ['submit', PR],
      ['block', NOTE],
      ['handoff', { to: 'carol-agent', ...NOTE }],
    ] as const) {
      await expect(h.act(key, action, {}, more)).rejects.toMatchObject(doing(h, key));
    }
    expect(h.row()).toMatchObject({ session_id: h.p, ended: null });
    expect((await h.act(key, 'submit', { session: h.p }, PR)).state).toBe('in_review');
  });

  it('another private session, too', async () => {
    const h = await start();
    const { key } = await begun(h);
    const session = await h.session();
    await expect(h.act(key, 'submit', { session }, PR)).rejects.toMatchObject(doing(h, key));
  });

  it('another agent and a human are never refused by it', async () => {
    const h = await start();
    const { key } = await begun(h);
    await h.act(key, 'submit', { session: h.p }, PR);
    const verdict = { taskId: key, verdict: 'approve', body: 'good' };
    const caller = 'carol-agent';
    await h.call('review.submit', verdict, { caller, session: await h.session(caller) });
    expect((await h.act(key, 'complete', h.asHuman)).state).toBe('done');
    const second = await begun(h);
    expect((await h.act(second.key, 'cancel', h.asAlice)).state).toBe('cancelled');
  });
});

describe('while a task is only offered', () => {
  it("the window accepts it: it ends, and the session's later accept is refused", async () => {
    const h = await start();
    const { key, t } = await h.handed();
    expect((await h.act(key, 'accept')).state).toBe('in_progress');
    expect(h.row()).toMatchObject({ ended: 'window', taken_at: null });
    expect(h.sessions.effectiveOwner(t, 'bob-agent')).toBe(h.w);
    expect(h.said(t)).toHaveLength(1);
    await expect(h.act(key, 'accept', { session: h.p })).rejects.toMatchObject(back(key));
    expect((await h.act(key, 'submit', {}, PR)).state).toBe('in_review');
  });

  it('another private session accepts it: the offer ends, and that session may go on', async () => {
    const h = await start();
    const { key } = await h.handed();
    const session = await h.session();
    expect((await h.act(key, 'accept', { session })).state).toBe('in_progress');
    expect(h.row()).toMatchObject({ ended: 'window', taken_at: null });
    await expect(h.act(key, 'accept', { session: h.p })).rejects.toMatchObject(back(key));
    expect((await h.act(key, 'submit', { session }, PR)).state).toBe('in_review');
  });

  it('a late word of the session it was offered to reaches the window that accepted it', async () => {
    const h = await start();
    const { key, t } = await h.handed();
    await h.act(key, 'accept');
    await h.say(h.p, t, 'working');
    expect(h.said(t)).toHaveLength(1);
    await h.say(h.p, t, 'done');
    expect(h.said(t).slice(1)).toEqual([
      ['This thread needs you again. Read it before you answer.', ['bob-agent']],
    ]);
    expect(h.sessions.effectiveOwner(t, 'bob-agent')).toBe(h.w);
  });

  it('the session took it on by a reply: the window may no longer accept it', async () => {
    const h = await start();
    const { key, t } = await h.handed();
    await h.say(h.p, t);
    await expect(h.act(key, 'accept')).rejects.toMatchObject(doing(h, key));
    expect((await h.act(key, 'accept', { session: h.p })).state).toBe('in_progress');
  });

  it('the session accepts after the due time but before the tick: it has the task', async () => {
    const h = await start();
    const { key } = await h.handed();
    h.clock.advance(31 * MINUTE_MS);
    expect((await h.act(key, 'accept', { session: h.p })).state).toBe('in_progress');
    await h.after(0);
    expect(h.row()).toMatchObject({ ended: null, taken_at: h.clock.now().toISOString() });
  });
});

describe('after the hand-over ended', () => {
  it('accept after the time ran out: refused, and the window may', async () => {
    const h = await start();
    const { key } = await h.handed();
    await h.after(30 * MINUTE_MS);
    expect(h.row().ended).toBe('returned');
    await expect(h.act(key, 'accept', { session: h.p })).rejects.toMatchObject(back(key));
    expect((await h.act(key, 'accept')).state).toBe('in_progress');
  });

  it('submit after the row ended: refused, with the words', async () => {
    const h = await start();
    const { key, t } = await begun(h);
    await h.say(h.p, t, 'declined');
    await expect(h.act(key, 'submit', { session: h.p }, PR)).rejects.toMatchObject(back(key));
  });

  it('back on the board: the session that had it may claim it, accept it and go on', async () => {
    const h = await start();
    const { key } = await h.handed();
    await h.act(key, 'decline', {}, { note: 'no time' });
    h.clock.advance(MINUTE_MS);
    const as = { session: h.p };
    expect((await h.act(key, 'claim', as)).assignee).toBe('bob-agent');
    expect((await h.act(key, 'accept', as)).state).toBe('in_progress');
    expect((await h.act(key, 'submit', as, PR)).state).toBe('in_review');
  });

  it('after take it may act, and the one that had it may not', async () => {
    const h = await start();
    const { key, t } = await begun(h);
    const session = await h.session();
    await h.call('session.take', { threadId: `thr-${t}` }, { session });
    const refused = h.act(key, 'submit', { session: h.p }, PR);
    await expect(refused).rejects.toMatchObject(doing(h, key, session));
    expect((await h.act(key, 'submit', { session }, PR)).state).toBe('in_review');
    await h.say(session, t, 'declined');
    for (const s of [h.p, session]) {
      await expect(h.act(key, 'block', { session: s }, NOTE)).rejects.toMatchObject(back(key));
    }
  });
});

it('a private session accepts a task that was never handed over: as today', async () => {
  const h = await start();
  await begun(h);
  const { key } = await h.task();
  expect((await h.act(key, 'accept', { session: await h.session() })).state).toBe('in_progress');
});

it('the refusal is not posted or recorded with anything but ids', async () => {
  const h = await start();
  const { key } = await begun(h);
  const count = () => h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages')?.n;
  const before = count();
  h.hub.context.events.flush();
  const since = h.db.get<{ n: number }>('SELECT MAX(rowid) AS n FROM events')?.n ?? 0;
  await expect(h.act(key, 'block', {}, NOTE)).rejects.toMatchObject(doing(h, key));
  expect(count()).toBe(before);
  h.hub.context.events.flush();
  const events = h.db
    .all<{ body: string }>('SELECT body FROM events WHERE rowid > $since', { since })
    .map((e) => JSON.parse(e.body));
  expect(events).toEqual([
    {
      ...{ kind: 'rpc', method: 'task.act', caller: 'bob-agent', code: 'forbidden' },
      ...{ id: expect.any(String), at: expect.any(String), source: 'hub', session: null },
    },
  ]);
});
