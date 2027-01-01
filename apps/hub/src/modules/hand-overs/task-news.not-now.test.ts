// A task is over, and the window can't reach the session that did it just now.
import { MINUTE_MS } from '@cosmicwave/common';
import type { HubEvent } from '@cosmicwave/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createWorkingHub, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';

const alice = human('alice');
const NOT_NOW = { forwarded: false, reason: 'not allowed on this laptop', notNow: true } as const;
const GOES = { forwarded: true, reason: 'forwarded' };
const AGAIN = 'This thread needs you again. Read it before you answer.';

const minutes = async (h: WorkingHub, n: number, connected?: string[]) => {
  for (let m = 0; m < n; m += 1) await h.after(MINUTE_MS, connected);
};
/** In its first state still, so that a person may assign it. */
const begunByReply = async (h: WorkingHub) => {
  const made = await h.offered();
  h.say(h.p, made.t);
  await h.outbox.flush();
  h.transport.sends.length = 0;
  return made;
};
/** The task is cancelled, and the window answers the pointer to that with "not now" at once. */
const cancelled = async () => {
  const h = createWorkingHub();
  const { id, t } = await h.begun();
  h.transport.relayAnswer = NOT_NOW;
  h.byOther(h.alice, id, 'cancel');
  await h.kicked();
  expect(h.pointers(t)).toEqual(['cancel']);
  return { h, t };
};
/** It can be reached again: it is told, reads that, and the hand-over is over. */
const hears = async (h: WorkingHub, t: number, notice: string) => {
  expect(h.row(t).ended).toBeNull();
  h.transport.relayAnswer = GOES;
  await h.after(MINUTE_MS);
  expect(h.pointers(t).at(-1)).toBe(notice);
  expect(h.row(t).pointer_at).not.toBeNull();
  h.read(h.p, t);
  await h.after(MINUTE_MS);
  expect([h.row(t).ended, h.windowGot(t), h.waiting()]).toEqual(['over', [], []]);
};
/** How often the timeline says that the window did not pass a pointer on. */
const notForwarded = (h: WorkingHub) =>
  vi
    .mocked(h.ctx.events.record)
    .mock.calls.filter(
      ([, e]) =>
        (e as HubEvent).kind === 'relay' && (e as { stage?: string }).stage === 'not_forwarded',
    ).length;

const ENDS: Array<[string, (h: WorkingHub) => Promise<{ id: number; t: number }>, string]> = [
  ['cancel', (h) => h.begun(), 'cancelled'],
  ['assign', begunByReply, 'given to somebody else'],
  [
    'complete',
    async (h) => {
      const made = await h.inReview();
      h.review(made.id, 'approve');
      await h.kicked();
      h.read(h.p, made.t);
      await h.kicked();
      return made;
    },
    'finished',
  ],
];
const end = (h: WorkingHub, id: number, action: string) =>
  h.byOther(alice, id, action, action === 'assign' ? { to: 'carol-agent' } : {});

describe('for a moment', () => {
  it.each(ENDS)('%s: the session is told as soon as it can be', async (action, begin) => {
    const h = createWorkingHub();
    const { id, t } = await begin(h);
    h.transport.relayAnswer = NOT_NOW;
    end(h, id, action);
    await h.kicked();
    await minutes(h, 2);
    expect(notForwarded(h)).toBe(0);
    await hears(h, t, action);
  });

  it('over while the window was still answering for an earlier word: told all the same', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    const { promise, resolve } = Promise.withResolvers<typeof NOT_NOW>();
    h.transport.relayAnswer = () => promise;
    h.reply(t);
    await h.kicked();
    h.byOther(h.alice, id, 'cancel');
    resolve(NOT_NOW);
    await h.kicked();
    await hears(h, t, 'cancel');
  });
});

describe('for longer than returnMinutes', () => {
  it.each(ENDS)('%s: it ends, and the window gets all that waited, once', async (action, begin) => {
    const h = createWorkingHub();
    const { id, t } = await begin(h);
    h.transport.sends.length = 0;
    h.transport.relayAnswer = NOT_NOW;
    const words = [h.reply(t), h.reply(t)];
    // Under way it has no time limit, and none of this time counts.
    await minutes(h, 60);
    expect([h.row(t).ended, h.windowGot(t)]).toEqual([null, []]);
    end(h, id, action);
    await minutes(h, 30);
    expect([h.row(t).ended, h.windowGot(t), notForwarded(h)]).toEqual([null, [], 0]);
    await h.after(MINUTE_MS);
    expect([h.row(t).ended, notForwarded(h)]).toEqual(['refused', 1]);
    await minutes(h, 3);
    expect(h.windowGot(t)).toEqual([...words.map((m) => m.body), action]);
    expect(h.waiting()).toEqual([]);
    expect(h.heard(t)).not.toContain(AGAIN);
  });

  it('exactly then, counted from the first "not now"', async () => {
    const { h, t } = await cancelled();
    await minutes(h, 29);
    await h.after(MINUTE_MS - 1);
    expect(h.row(t).ended).toBeNull();
    await h.after(1);
    expect(h.row(t).ended).toBe('refused');
  });

  it('held by `take`: the thread stays its own, as after any refusal, and nothing is lost', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.sessions.take('bob-agent', h.p, t);
    h.transport.relayAnswer = NOT_NOW;
    const word = h.reply(t);
    h.byOther(h.alice, id, 'cancel');
    await minutes(h, 30);
    expect(h.row(t).ended).toBeNull();
    await minutes(h, 2);
    expect([h.row(t).ended, h.windowGot(t), h.peek(h.p).threads]).toEqual(['refused', [], 1]);
    h.sessions.close('bob-agent', h.p);
    await minutes(h, 2);
    expect(h.windowGot(t).slice(0, 2)).toEqual([word.body, 'cancel']);
  });
});

describe('time that does not count', () => {
  it('a laptop that was away for longer, and answers "not now" first', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.transport.relayAnswer = NOT_NOW;
    await minutes(h, 3, [h.w]);
    h.byOther(h.alice, id, 'cancel');
    await minutes(h, 40, [h.w]);
    expect(h.pointed()).toEqual([]);
    await minutes(h, 25);
    expect(h.pointers(t).at(-1)).toBe('cancel');
    await hears(h, t, 'cancel');
  });

  const AWAY: Array<[string, (h: WorkingHub) => string[]]> = [
    ['the session', (h) => [h.w]],
    ['the window', (h) => [h.p]],
    ['the whole laptop', () => []],
  ];

  it.each(AWAY)(
    '%s sleeps for long in between: not over at the first answer',
    async (_who, connected) => {
      const { h, t } = await cancelled();
      await minutes(h, 20);
      await minutes(h, 40, connected(h));
      await minutes(h, 5);
      await hears(h, t, 'cancel');
    },
  );

  it.each(AWAY)(
    '%s naps again and again: it ends by the time it was there',
    async (_who, connected) => {
      const h = createWorkingHub();
      const { id, t } = await begunByReply(h);
      h.transport.relayAnswer = NOT_NOW;
      end(h, id, 'assign');
      const words = [h.owner(t), h.reply(t)];
      await h.kicked();
      await minutes(h, 20);
      await minutes(h, 3, connected(h));
      expect([h.row(t).ended, h.windowGot(t)]).toEqual([null, []]);
      await minutes(h, 15);
      expect(h.row(t).ended).toBe('refused');
      await minutes(h, 5);
      expect(h.windowGot(t)).toEqual(['assign', ...words.map((m) => m.body)]);
      expect(h.waiting()).toEqual([]);
    },
  );

  it('before a pointer that did go: for a later word it is a first one again', async () => {
    const h = createWorkingHub();
    const { id, t } = await begunByReply(h);
    h.transport.relayAnswer = NOT_NOW;
    end(h, id, 'assign');
    await h.kicked();
    await minutes(h, 20);
    h.transport.relayAnswer = GOES;
    await h.after(MINUTE_MS);
    h.transport.relayAnswer = NOT_NOW;
    const word = h.owner(t);
    await minutes(h, 25);
    await hears(h, t, word.body);
  });

  it('a pause in between; after it the time is a full one again', async () => {
    const { h, t } = await cancelled();
    await minutes(h, 20);
    h.control.pause('alice', null);
    await minutes(h, 40);
    h.control.resume('alice');
    await minutes(h, 30);
    expect(h.row(t).ended).toBeNull();
    await minutes(h, 2);
    expect(h.row(t).ended).toBe('refused');
  });

  it('what an earlier end of the same task took: it was given back, then ends again', async () => {
    const h = createWorkingHub();
    const { id, t } = await begunByReply(h);
    h.transport.relayAnswer = NOT_NOW;
    end(h, id, 'assign');
    await minutes(h, 20);
    h.byOther(alice, id, 'assign', { to: 'bob-agent' });
    await minutes(h, 15);
    end(h, id, 'assign');
    await minutes(h, 25);
    await hears(h, t, 'assign');
  });
});
