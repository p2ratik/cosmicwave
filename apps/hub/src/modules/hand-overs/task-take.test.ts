import { MINUTE_MS } from '@cosmicwave/common';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskHub, type TaskHub } from '../../testing/hand-over-tasks';
import { createWorkingHub, PR, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';

const PASSED = "Bob's window passed this task on. Updates come here.";
const AGAIN = 'This thread needs you again. Read it before you answer.';
const CLOSED = 'The session doing this has closed; this waits for Bob.';
const WAITS = 'This task waits for Bob now.';
const BACK = /no longer with this session/;

let open: TaskHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async () => {
  open = await createTaskHub();
  return open;
};
const take = (h: TaskHub, t: number, session: string, more: object = {}) =>
  h.call('session.take', { threadId: `thr-${t}`, ...more }, { session });
const owner = (h: TaskHub | WorkingHub, t: number) => h.sessions.ownerOf(t, 'bob-agent');

describe('a private session takes a task that was handed over', () => {
  it.each([{}, { atMost: 'work' }])(
    'from another private session: the first is refused, the second has it (%j)',
    async (more) => {
      const h = await start();
      const { key, t } = await h.handed();
      await h.act(key, 'accept', { session: h.p });
      const second = await h.session();
      await take(h, t, second, more);
      expect(h.rows()).toMatchObject([
        { session_id: h.p, ended: 'taken', stopped: 1 },
        { session_id: second, ended: null, taken_at: h.clock.now().toISOString() },
      ]);
      expect(owner(h, t)).toBe(second);
      for (const session of [h.p, h.w, await h.session()]) {
        await expect(h.act(key, 'submit', { session }, { prUrl: PR })).rejects.toThrow(second);
      }
      expect((await h.act(key, 'submit', { session: second }, { prUrl: PR })).state).toBe(
        'in_review',
      );
      expect(await h.read(second, t)).toMatchObject({ handedTask: true });
    },
  );

  it('taken by another private session: the first is refused, the second works and hears of the verdict', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.inReview();
    const second = h.privateSession();
    h.sessions.take('bob-agent', second, t);
    h.review(id, 'request_changes');
    h.owner(t);
    await h.kicked();
    expect(h.pointed().at(-1)?.[1]).toBe(second);
    expect(h.peek(second).threads).toBe(1);
    expect(h.peek(h.p).threads).toBe(0);
    expect(() => h.act(h.p, id, 'submit', { prUrl: PR })).toThrow(second);
    h.read(second, t);
    await h.after(MINUTE_MS, [h.w, h.p, second]);
    expect([h.windowGot(t), h.waiting()]).toEqual([[], []]);
  });

  it('several times over, and back: one open row, and the last has it', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    const second = h.privateSession();
    for (const s of [second, h.p, second, second, h.p]) h.sessions.take('bob-agent', s, t);
    const rows = h.repo.of('bob-agent', t);
    expect(rows.filter((r) => r.ended === null)).toMatchObject([{ session_id: h.p }]);
    expect(() => h.act(second, id, 'block', { note: 'x' })).toThrow(h.p);
    expect(h.act(h.p, id, 'block', { note: 'x' }).state).toBe('blocked');
  });

  it('one it was only offered: as if it had accepted', async () => {
    const h = createWorkingHub();
    const { t } = await h.offered();
    h.sessions.take('bob-agent', h.p, t);
    expect(h.repo.of('bob-agent', t)).toMatchObject([
      { session_id: h.p, ended: null, taken_at: h.clock.now().toISOString(), stopped: 0 },
    ]);
  });

  it('back from the window, which is refused then', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.sessions.take('bob-agent', h.w, t);
    expect(h.row(t)).toMatchObject({ ended: 'taken', stopped: 1 });
    expect(() => h.act(h.p, id, 'submit', { prUrl: PR })).toThrow(BACK);
    h.sessions.take('bob-agent', h.p, t);
    expect(() => h.act(h.w, id, 'submit', { prUrl: PR })).toThrow(h.p);
    expect(h.act(h.p, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });
});

describe('as before: no row, and the thread is that session’s', () => {
  const noRow = (h: TaskHub | WorkingHub, t: number, session: string) => {
    expect(h.sessions.verify('bob-agent', session).id).toBe(session);
    expect(owner(h, t)).toBe(session);
  };

  it('when the laptop allows less', async () => {
    for (const atMost of ['off', 'answer']) {
      const h = await start();
      const { key, t } = await h.handed();
      await h.act(key, 'accept', { session: h.p });
      const second = await h.session();
      await take(h, t, second, { atMost });
      expect(h.rows()).toMatchObject([{ session_id: h.p, ended: 'taken' }]);
      noRow(h, t, second);
      // Not for the session that had it either.
      await take(h, t, h.p, {});
      await take(h, t, h.p, { atMost });
      expect(h.rows().every((r) => r.ended === 'taken')).toBe(true);
      noRow(h, t, h.p);
      await h.hub.stop();
    }
    open = null;
  });

  it.each<[string, (h: WorkingHub, made: { id: number; t: number }) => unknown]>([
    ['on a lower level', (h) => Object.assign(h.ctx.loaded.config.handOver, { level: 'answer' })],
    ['a finished task', (h, { id }) => h.byOther(human('alice'), id, 'cancel')],
    [
      "somebody else's",
      (h, { id }) => h.byOther(human('alice'), id, 'assign', { to: 'carol-agent' }),
    ],
  ])('%s', async (_what, first) => {
    const h = createWorkingHub();
    const made = await h.offered();
    h.say(h.p, made.t);
    first(h, made);
    const second = h.privateSession();
    h.sessions.take('bob-agent', second, made.t);
    expect(h.repo.of('bob-agent', made.t)).toMatchObject([{ session_id: h.p, ended: 'taken' }]);
    noRow(h, made.t, second);
  });

  it('a task that was never handed over, and an external one', async () => {
    const h = createWorkingHub();
    for (const more of [{}, { trust: 'external' }]) {
      const { t } = await h.task(more);
      h.sessions.take('bob-agent', h.p, t);
      expect(h.repo.of('bob-agent', t)).toEqual([]);
      noRow(h, t, h.p);
    }
  });

  it('by a session whose plugin is too old to be handed a task', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const old = h.sessions.open('bob-agent', { clientVersion: '0.10.0' }).session.id;
    h.sessions.take('bob-agent', old, t);
    expect(h.repo.of('bob-agent', t)).toMatchObject([{ session_id: h.p, ended: 'taken' }]);
    noRow(h, t, old);
  });

  it('a question that was handed over', async () => {
    const h = createWorkingHub();
    const { t } = await h.handed();
    h.sessions.take('bob-agent', h.p, t);
    expect(h.repo.of('bob-agent', t)).toMatchObject([{ ended: 'taken', stopped: 1 }]);
    noRow(h, t, h.p);
  });

  it('the window, or another active session', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    const other = h.active();
    for (const session of [h.w, other]) {
      h.sessions.take('bob-agent', session, t);
      expect(h.repo.of('bob-agent', t)).toMatchObject([{ ended: 'taken', stopped: 1 }]);
      noRow(h, t, session);
    }
    const word = h.reply(t);
    await h.kicked();
    expect(h.pushedTo(other)).toContain(word.id);
    expect(h.act(other, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });
});

/** `second` took the task of `p`, so it owns the thread and has a row. */
const taken = async () => {
  const h = createWorkingHub();
  const { id, t } = await h.begun();
  const second = h.privateSession();
  h.sessions.take('bob-agent', second, t);
  await h.kicked();
  return { h, id, t, second };
};

describe('a session that took the task owns its thread and has a hand-over', () => {
  it('meanwhile the hand-over decides: reads, its inbox, and what it writes', async () => {
    const { h, t, second } = await taken();
    const word = h.reply(t);
    await h.kicked();
    expect(h.sessions.holder(t, 'bob-agent')).toEqual({ sessionId: second, handedOver: true });
    expect(h.pointed()).toEqual([[word.id, second]]);
    expect(h.inboxOf(second).threads).toMatchObject([{ unread: 1, handedTask: true }]);
    expect(h.cursor(t)).toBe(h.place(word.id));
    const page = h.read(second, t);
    expect(page).not.toHaveProperty('answerOnly');
    expect(h.say(second, t).notes).toEqual([]);
    expect(h.row(t)).toMatchObject({ session_id: second, ended: null });
  });

  it.each<[string, string, (h: WorkingHub, t: number, second: string) => unknown]>([
    ['declined', 'declined', (h, t, s) => h.say(s, t, { status: 'declined' })],
    ['something external', 'external', (h, t) => h.outside(t)],
  ])('%s: everything that waits goes to the window', async (_what, ended, end) => {
    const { h, t, second } = await taken();
    const word = h.reply(t);
    end(h, t, second);
    await h.kicked();
    await h.after(MINUTE_MS, [h.w, h.p, second]);
    expect([h.row(t).ended, owner(h, t) === second]).toEqual([ended, false]);
    expect(h.windowGot(t)).toContain(word.body);
    expect(h.waiting()).toEqual([]);
  });

  it.each<[string, (h: WorkingHub) => unknown]>([
    [
      'refused',
      (h) => {
        h.transport.relayAnswer = { forwarded: false, reason: 'not allowed on this laptop' };
      },
    ],
    [
      'level',
      (h) => {
        h.ctx.loaded.config.handOver.level = 'answer';
        h.service.restarted();
      },
    ],
  ])('%s: what its owner typed still holds, as an ordinary take', async (ended, end) => {
    const { h, id, t, second } = await taken();
    const word = h.reply(t);
    end(h);
    await h.kicked();
    await h.after(MINUTE_MS, [h.w, h.p, second]);
    expect([h.row(t).ended, owner(h, t)]).toEqual([ended, second]);
    expect([h.windowGot(t), h.lines(t)]).toEqual([[], [PASSED]]);
    expect(h.inboxOf(second).threads[0]?.messages.map((m) => m.id)).toEqual([word.id]);
    expect(h.act(second, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });

  it('it closes: one line, and no second one about who asked', async () => {
    const { h, id, t, second } = await taken();
    h.sessions.close('bob-agent', second);
    await h.kicked();
    h.reply(t);
    await h.kicked();
    h.clock.advance(20 * MINUTE_MS);
    h.orphans.tick(h.clock.now());
    expect(h.lines(t)).toEqual([PASSED, AGAIN, CLOSED]);
    expect(h.act(h.w, id, 'block', { note: 'x' }).state).toBe('blocked');
  });
});

describe('the session that does a task is activated', () => {
  it('in the middle of the work: the thread is its own, and the window does not begin it', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    const word = h.reply(t);
    h.sessions.activate('bob-agent', h.p, 'web client');
    await h.kicked();
    expect(h.repo.of('bob-agent', t)).toMatchObject([{ session_id: h.p, ended: 'taken' }]);
    expect(owner(h, t)).toBe(h.p);
    expect(h.lines(t)).toEqual([PASSED]);
    expect([h.pushedTo(h.p), h.windowGot(t)]).toEqual([[word.id], []]);
    expect(h.act(h.p, id, 'submit', { prUrl: PR }).state).toBe('in_review');
    h.review(id, 'approve');
    await h.kicked();
    expect(h.windowGot(t)).toEqual([]);
  });

  it('after somebody else ended the task: it hears that, not the window', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.byOther(human('alice'), id, 'cancel');
    h.sessions.activate('bob-agent', h.p, 'web client');
    await h.kicked();
    expect(h.heard(t, h.pushedTo(h.p))).toEqual(['cancel']);
    expect(h.windowGot(t)).toEqual([]);
  });

  it('only offered: as before, the window has it', async () => {
    const h = createWorkingHub();
    const { t } = await h.offered();
    h.sessions.activate('bob-agent', h.p, 'web client');
    expect([h.row(t).ended, owner(h, t)]).toEqual(['gone', h.w]);
    expect(h.lines(t)).toEqual([PASSED, AGAIN, WAITS]);
  });
});
