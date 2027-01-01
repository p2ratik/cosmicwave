import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { createWorkingHub, PR, type WorkingHub } from '../../testing/hand-over-working';

const CONVERSATION = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b77';
const owner = (h: WorkingHub, t: number) => h.sessions.ownerOf(t, 'bob-agent');

/** `q` took the task of `p`, closed, and its conversation is back as `back`. */
const reopened = async () => {
  const h = createWorkingHub();
  const { id, t } = await h.begun();
  const q = h.hello({ claudeSessionId: CONVERSATION });
  h.sessions.take('bob-agent', q, t);
  await h.kicked();
  h.sessions.close('bob-agent', q);
  await h.kicked();
  const back = h.hello({ claudeSessionId: CONVERSATION });
  await h.kicked();
  return { h, id, t, back, before: h.lines(t) };
};

describe('what the owner typed with take outlives a reopening', () => {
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
  ])('closed and reopened, then %s', async (ended, end) => {
    const { h, id, t, back, before } = await reopened();
    expect([h.row(t).ended, owner(h, t)]).toEqual([null, back]);
    const got = h.windowGot(t);
    const word = h.reply(t);
    end(h);
    await h.kicked();
    await h.after(MINUTE_MS, [h.w, h.p, back]);
    expect([h.row(t).ended, owner(h, t)]).toEqual([ended, back]);
    expect([h.lines(t), h.windowGot(t)]).toEqual([before, got]);
    expect(h.inboxOf(back).threads[0]?.messages.map((m) => m.id)).toContain(word.id);
    expect(h.act(back, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });

  it("a row made by the window's hand-over stays without ownership", async () => {
    const h = createWorkingHub();
    h.known();
    const { t } = await h.begun();
    h.sessions.close('bob-agent', h.p);
    await h.kicked();
    const back = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: back, ended: null });
    expect(owner(h, t)).toBe(h.w);
  });

  it("the window began meanwhile: the thread stays the window's too", async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const q = h.hello({ claudeSessionId: CONVERSATION });
    h.sessions.take('bob-agent', q, t);
    h.sessions.close('bob-agent', q);
    await h.kicked();
    h.say(h.w, t);
    h.hello({ claudeSessionId: CONVERSATION });
    expect([h.row(t).ended, owner(h, t)]).toEqual(['gone', h.w]);
  });
});

it('outside text ends it too, and a take after that works like the first', async () => {
  const h = createWorkingHub();
  const { id, t } = await h.begun();
  const q = h.privateSession();
  h.sessions.take('bob-agent', q, t);
  await h.kicked();
  h.outside(t);
  await h.kicked();
  expect([h.row(t).ended, owner(h, t)]).toEqual(['external', h.w]);
  h.sessions.take('bob-agent', q, t);
  const word = h.reply(t);
  await h.kicked();
  expect(h.row(t)).toMatchObject({ session_id: q, ended: null });
  expect(h.pointed().at(-1)).toEqual([word.id, q]);
  expect(h.act(q, id, 'submit', { prUrl: PR }).state).toBe('in_review');
});

it('the level falls to answer, then off, then rises again: nothing wakes up by itself', async () => {
  const h = createWorkingHub();
  const { id, t } = await h.begun();
  const level = async (now: 'off' | 'answer' | 'work') => {
    h.ctx.loaded.config.handOver.level = now;
    h.service.restarted();
    await h.after(MINUTE_MS);
  };
  await level('answer');
  const lines = h.lines(t);
  expect(h.row(t).ended).toBe('level');
  for (const now of ['off', 'work'] as const) await level(now);
  const word = h.reply(t);
  await h.after(MINUTE_MS);
  expect(h.repo.of('bob-agent', t)).toMatchObject([{ session_id: h.p, ended: 'level' }]);
  expect([h.lines(t), h.pointed(), h.peek(h.p).threads]).toEqual([lines, [], 0]);
  expect(h.pushedTo(h.w)).toContain(word.id);
  expect(() => h.act(h.p, id, 'submit', { prUrl: PR })).toThrow(/no longer with this session/);
  expect(h.act(h.w, id, 'submit', { prUrl: PR }).state).toBe('in_review');
});
