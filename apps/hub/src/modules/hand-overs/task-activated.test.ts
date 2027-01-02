import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it, vi } from 'vitest';
import { createWorkingHub, PR, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';

const PASSED = "Bob's window passed this task on. Updates come here.";
const AGAIN = 'This thread needs you again. Read it before you answer.';
const CLOSED = 'The session doing this has closed; this waits for Bob.';
const WAITS = 'This task waits for Bob now.';
const GONE = /no longer with this session/;
const alice = human('alice');

/** `p` took a task on, by a word if a person is to assign it, and was activated in the middle of it. */
const activated = async ({ byWord = false } = {}) => {
  const h = createWorkingHub();
  h.known();
  const { id, t } = byWord ? await h.offered() : await h.begun();
  if (byWord) h.say(h.p, t);
  h.sessions.activate('bob-agent', h.p, 'web client');
  await h.kicked();
  h.transport.sends.length = 0;
  return { h, id, t };
};
const close = (h: WorkingHub, session = h.p) => h.sessions.close('bob-agent', session);
const deactivate = (h: WorkingHub) => h.sessions.deactivate('bob-agent', h.p);

describe('a session that was activated in the middle of a task stops doing it', () => {
  it('by its goodbye: the window and the thread are told, once', async () => {
    const { h, id, t } = await activated();
    expect(h.lines(t)).toEqual([PASSED]);
    close(h);
    await h.kicked();
    expect(h.lines(t)).toEqual([PASSED, AGAIN, CLOSED]);
    expect(h.windowGot(t)).toEqual([AGAIN]);
    expect(h.act(h.w, id, 'submit', { prUrl: PR }).state).toBe('in_review');
    await h.after(MINUTE_MS);
    expect(h.lines(t)).toHaveLength(3);
  });

  it('by the hub, two hours after it went away', async () => {
    const { h, t } = await activated();
    for (let m = 0; m < 115; m += 1) await h.after(MINUTE_MS, [h.w]);
    expect(h.lines(t)).toEqual([PASSED]);
    for (let m = 0; m < 10; m += 1) await h.after(MINUTE_MS, [h.w]);
    expect(h.lines(t)).toEqual([PASSED, AGAIN, CLOSED]);
  });

  it('by the hub, to make room', async () => {
    const { h, t } = await activated();
    h.ctx.loaded.config.limits.maxSessionsPerAgent = 2;
    h.clock.advance(1000);
    h.sessions.touch('bob-agent', h.w);
    h.hello();
    expect(h.lines(t)).toEqual([PASSED, AGAIN, CLOSED]);
  });

  it('deactivated: no line says that it closed, then or when it does', async () => {
    const { h, id, t } = await activated();
    deactivate(h);
    await h.kicked();
    expect(h.lines(t)).toEqual([PASSED, AGAIN, WAITS]);
    expect(h.windowGot(t)).toEqual([AGAIN]);
    expect(() => h.act(h.p, id, 'submit', { prUrl: PR })).toThrow(GONE);
    close(h);
    expect(h.lines(t)).toHaveLength(3);
    const back = h.reopened();
    expect(h.row(t).ended).toBe('taken');
    expect(() => h.act(back, id, 'submit', { prUrl: PR })).toThrow(GONE);
  });

  it.each<[string, (h: WorkingHub, made: { id: number; t: number }) => unknown]>([
    ['somebody else took the thread', (h, { t }) => h.sessions.take('bob-agent', h.w, t)],
    ['the task is finished', (h, { id }) => h.byOther(alice, id, 'cancel')],
    ["it is somebody else's", (h, { id }) => h.byOther(alice, id, 'assign', { to: 'carol-agent' })],
    ['it is on the board', (h, { id }) => h.act(h.p, id, 'decline', { note: 'no time' })],
  ])('nobody is told when %s', async (_what, first) => {
    for (const end of [close, deactivate]) {
      const { h, ...made } = await activated({ byWord: true });
      first(h, made);
      end(h);
      await h.after(MINUTE_MS, [h.w]);
      expect(h.lines(made.t)).toEqual([PASSED]);
    }
  });

  it('nobody is told of a task it was never handed, or took while it was active', async () => {
    const h = createWorkingHub();
    const [one, two] = [await h.begun(), await h.task()];
    const other = h.active();
    for (const { t } of [one, two]) h.sessions.take('bob-agent', other, t);
    close(h, other);
    expect([h.lines(one.t), h.lines(two.t)]).toEqual([[PASSED], []]);
  });

  it('a private session that is deactivated all the same goes on, and nobody is told', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const q = h.privateSession();
    h.sessions.take('bob-agent', q, t);
    h.sessions.deactivate('bob-agent', q);
    expect(h.row(t)).toMatchObject({ session_id: q, ended: null });
    expect(h.lines(t)).toEqual([PASSED]);
  });

  it('a line that cannot be posted does not keep it from closing', async () => {
    const { h } = await activated();
    const error = vi.spyOn(h.ctx.logger, 'error');
    vi.spyOn(h.messaging, 'post').mockImplementationOnce(() => {
      throw new Error('no line');
    });
    close(h);
    expect(() => h.sessions.verify('bob-agent', h.p)).toThrow(/closed session/);
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('its conversation is reopened', () => {
  it.each<[string, (h: WorkingHub) => string]>([
    ['by its conversation', (h) => h.reopened()],
    ['by its former session', (h) => h.hello({ previousSessionId: h.p })],
  ])('%s: it goes on with the task, and the window is kept off it', async (_how, back) => {
    const { h, id, t } = await activated();
    close(h);
    await h.kicked();
    const now = back(h);
    expect(h.row(t)).toMatchObject({ session_id: now, ended: null });
    expect(() => h.act(h.w, id, 'submit', { prUrl: PR })).toThrow(now);
    expect(h.act(now, id, 'submit', { prUrl: PR }).state).toBe('in_review');
    h.review(id, 'request_changes');
    await h.kicked();
    expect(h.pointed().at(-1)?.[1]).toBe(now);
  });

  it.each<[string, (h: WorkingHub, made: { id: number; t: number }) => unknown]>([
    ['acted', (h, { id }) => h.act(h.w, id, 'block', { note: 'x' })],
    ['wrote', (h, { t }) => h.say(h.w, t, { status: 'working' })],
  ])('after the window %s: only the window may act', async (_what, begins) => {
    for (const back of [h1, h2]) {
      const { h, ...made } = await activated();
      close(h);
      await h.kicked();
      begins(h, made);
      const now = back(h);
      expect(h.row(made.t).ended).toBe('taken');
      expect(h.handOvers.mayAct('bob-agent', now, made.t)).toMatch(GONE);
      expect(h.handOvers.mayAct('bob-agent', h.w, made.t)).toBeNull();
    }
  });

  it('while the active one only went away: it has the task at once, and nobody is told later', async () => {
    const { h, id, t } = await activated();
    h.sessions.unreachable(h.p);
    const now = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: now, ended: null });
    expect(h.sessions.ownerOf(t, 'bob-agent')).toBeNull();
    for (let m = 0; m < 125; m += 1) await h.after(MINUTE_MS, [h.w, now]);
    expect(h.lines(t)).toEqual([PASSED]);
    expect(h.act(now, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });

  it('a question it was handed stays as before', async () => {
    const h = createWorkingHub();
    h.known();
    const { t } = await h.handed();
    h.sessions.activate('bob-agent', h.p, 'web client');
    close(h);
    h.reopened();
    expect(h.row(t).session_id).toBe(h.p);
  });
});

const h1 = (h: WorkingHub) => h.reopened();
const h2 = (h: WorkingHub) => h.hello({ previousSessionId: h.p });
