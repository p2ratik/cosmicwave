import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it, vi } from 'vitest';
import { createWorkingHub, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';

const alice = human('alice');
const NO = { forwarded: false, reason: 'not allowed on this laptop' };
const AGAIN = 'This thread needs you again. Read it before you answer.';
const minutes = async (h: WorkingHub, n: number, connected?: string[]) => {
  for (let m = 0; m < n; m += 1) await h.after(MINUTE_MS, connected);
};
/** Told by a pointer, it reads that the task is cancelled; then the hand-over is over. */
const hearsIt = async (h: WorkingHub, t: number) => {
  expect(h.row(t).ended).toBeNull();
  expect(h.pointers(t).at(-1)).toBe('cancel');
  expect(h.read(h.p, t).messages.at(-1)?.refs.action).toBe('cancel');
  await h.after(MINUTE_MS);
  expect([h.row(t).ended, h.windowGot(t)]).toEqual(['over', []]);
};

describe('a session hears that its task is over, however late', () => {
  it('cancelled while it was away for 40 minutes', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    await minutes(h, 3, [h.w]);
    h.byOther(h.alice, id, 'cancel');
    await minutes(h, 40, [h.w]);
    expect(h.pointed()).toEqual([]);
    await h.after(MINUTE_MS);
    await hearsIt(h, t);
  });

  it('cancelled, and the whole laptop slept before it read that', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.byOther(h.alice, id, 'cancel');
    await h.kicked();
    expect(h.pointers(t)).toEqual(['cancel']);
    await minutes(h, 40, []);
    await h.after(MINUTE_MS);
    expect(h.pointers(t)).toEqual(['cancel', 'cancel']);
    await hearsIt(h, t);
  });

  it('cancelled just before a pause of 40 minutes', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.byOther(h.alice, id, 'cancel');
    h.control.pause('alice', null);
    await minutes(h, 40);
    expect(h.pointed()).toEqual([]);
    h.control.resume('alice');
    await h.after(MINUTE_MS);
    await hearsIt(h, t);
  });

  it('cancelled one minute after a pointer it has not read', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    h.reply(t);
    await h.after(MINUTE_MS);
    h.byOther(h.alice, id, 'cancel');
    await minutes(h, 35);
    await hearsIt(h, t);
  });

  it('closed by the hub, it ends at once', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    await minutes(h, 3, [h.w]);
    h.byOther(h.alice, id, 'cancel');
    await minutes(h, 121, [h.w]);
    expect([h.row(t).ended, h.windowGot(t)]).toEqual(['over', ['cancel']]);
  });
});

describe('a task that is over: the window is not told that the thread needs it', () => {
  /** In its first state still, so that a person may assign it. */
  const begunByReply = async (h: WorkingHub) => {
    const made = await h.offered();
    h.say(h.p, made.t);
    await h.outbox.flush();
    return made;
  };

  it.each<[string, (h: WorkingHub) => Promise<{ t: number }>]>([
    [
      'cancelled',
      async (h) => {
        const made = await h.begun();
        h.byOther(alice, made.id, 'cancel');
        return made;
      },
    ],
    [
      'completed',
      async (h) => {
        const made = await h.inReview();
        h.review(made.id, 'approve');
        await h.kicked();
        h.read(h.p, made.t);
        h.byOther(alice, made.id, 'complete');
        return made;
      },
    ],
    [
      'reassigned',
      async (h) => {
        const made = await begunByReply(h);
        h.byOther(alice, made.id, 'assign', { to: 'carol-agent' });
        return made;
      },
    ],
  ])('%s, and the pointer to that is refused', async (_what, happens) => {
    const h = createWorkingHub();
    const made = happens(h);
    const { t } = await made;
    h.transport.relayAnswer = NO;
    await h.kicked();
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('refused');
    // A late word of the session changes nothing about that.
    if (h.messaging.thread(t).status === 'open') h.say(h.p, t);
    await h.after(MINUTE_MS);
    expect(h.heard(t)).not.toContain(AGAIN);
  });

  it('reassigned, and the session then declines', async () => {
    const h = createWorkingHub();
    const { id, t } = await begunByReply(h);
    h.byOther(alice, id, 'assign', { to: 'carol-agent' });
    h.say(h.p, t, { status: 'declined' });
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('declined');
    expect(h.heard(t)).not.toContain(AGAIN);
  });
});

describe("the owner's own word behind a pointer that was not read", () => {
  const unread = async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const first = h.reply(t);
    await h.after(MINUTE_MS);
    return { h, t, first };
  };
  const named = (h: WorkingHub) => h.pointed().map(([id]) => id);

  it('"stop" goes now, after the window dropped the other; a teammate\'s message waits', async () => {
    const { h, t, first } = await unread();
    h.reply(t);
    await h.after(MINUTE_MS);
    expect(named(h)).toEqual([first.id]);
    const before = h.withdrawn().length;
    const stop = h.owner(t);
    await h.kicked();
    expect(named(h)).toEqual([first.id, stop.id]);
    expect(h.withdrawn().slice(before)).toEqual([[first.id]]);
    h.reply(t);
    await minutes(h, 5);
    expect(named(h)).toHaveLength(2);
  });

  it('two in a row: each goes once', async () => {
    const { h, t, first } = await unread();
    const stops = [h.owner(t)];
    await h.after(MINUTE_MS);
    stops.push(h.owner(t));
    await minutes(h, 5);
    expect(named(h)).toEqual([first.id, ...stops.map((m) => m.id)]);
  });

  it('a window that cannot drop the first is asked once a tick, and so is one that says not now', async () => {
    const { h, t } = await unread();
    const before = h.withdrawn().length;
    h.transport.withdrawAnswer = false;
    const stop = h.owner(t);
    for (let i = 0; i < 4; i += 1) await h.outbox.flush();
    expect([h.withdrawn().length - before, named(h).length]).toEqual([1, 1]);
    h.transport.withdrawAnswer = true;
    h.transport.relayAnswer = { ...NO, notNow: true };
    await h.tick();
    for (let i = 0; i < 4; i += 1) await h.outbox.flush();
    expect(named(h).slice(1)).toEqual([stop.id]);
    h.transport.relayAnswer = { forwarded: true, reason: 'forwarded' };
    await minutes(h, 3);
    expect(named(h).slice(1)).toEqual([stop.id, stop.id]);
  });
});

it('a pointer that cannot be made is logged, and the next tick tries again', async () => {
  const h = createWorkingHub();
  const { t } = await h.begun();
  const error = vi.spyOn(h.ctx.logger, 'error');
  const real = h.messaging.messageAt.bind(h.messaging);
  const word = h.reply(t);
  const broken = vi
    .spyOn(h.messaging, 'messageAt')
    .mockImplementation((seq) => (seq === h.place(word.id) ? null : real(seq)));
  await h.kicked();
  await h.outbox.flush();
  expect([h.pointed().length, error.mock.calls.length]).toEqual([0, 1]);
  broken.mockRestore();
  await h.tick();
  expect(h.pointed()).toEqual([[word.id, h.p]]);
});
