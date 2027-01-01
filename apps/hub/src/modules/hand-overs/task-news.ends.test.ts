import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { createWorkingHub, RETURN_MS, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';
import type { HandOversService } from './service';

const alice = human('alice');
/** In its first state again, so that a person may assign it while a session works on it. */
const begunByReply = async (h: WorkingHub) => {
  const made = await h.offered();
  h.say(h.p, made.t);
  await h.outbox.flush();
  h.transport.sends.length = 0;
  return made;
};
const approved = async (h: WorkingHub) => {
  const made = await h.inReview();
  h.review(made.id, 'approve');
  await h.kicked();
  return made;
};

describe('a task that somebody else moved', () => {
  it('reassigned by a person while it works: the session is told once', async () => {
    const h = createWorkingHub();
    const { id, t } = await begunByReply(h);
    h.byOther(alice, id, 'assign', { to: 'carol-agent' });
    await h.kicked();
    expect(h.pointers(t)).toEqual(['assign']);
    expect(h.peek(h.p).threads).toBe(1);
    const page = h.read(h.p, t);
    expect(page.messages.at(-2)?.body).toContain('Assignee: carol-agent');
    expect(page).not.toHaveProperty('handedTask');
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('over');
    await h.after(RETURN_MS);
    expect([h.pointers(t).length, h.windowGot(t), h.waiting()]).toEqual([1, [], []]);
  });

  it('its session may be handed another task before it has read that', async () => {
    const h = createWorkingHub();
    const { id } = await begunByReply(h);
    h.byOther(alice, id, 'assign', { to: 'carol-agent' });
    const second = await h.task();
    expect(h.handOver(second.t).session_id).toBe(h.p);
  });

  it('completed by a person: the session is told once, and the window gets no old notice', async () => {
    const h = createWorkingHub();
    const { id, t } = await approved(h);
    h.read(h.p, t);
    h.byOther(alice, id, 'complete');
    await h.kicked();
    expect(h.pointers(t)).toEqual(['approve', 'complete']);
    h.read(h.p, t);
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('over');
    await h.after(RETURN_MS);
    expect([h.windowGot(t), h.waiting()]).toEqual([[], []]);
  });

  it('ended by a person, and the session never reads: the window gets the last word, no old notice', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.unheld();
    h.byOther(alice, id, 'cancel');
    await h.after(MINUTE_MS);
    await h.after(RETURN_MS);
    expect(h.row(t).ended).toBe('over');
    expect(h.windowGot(t)).toEqual(['cancel']);
  });

  it('handed off by the session itself before it read a notice: over, and the window gets none', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.unheld();
    h.act(h.p, id, 'handoff', { to: 'carol-agent', note: 'yours' });
    expect(h.row(t).ended).toBe('over');
    await h.after(MINUTE_MS);
    expect([h.windowGot(t), h.waiting()]).toEqual([[], []]);
  });

  it("completed before the session read a reviewer's comment: the window gets that", async () => {
    const h = createWorkingHub();
    const { id, t } = await h.inReview();
    h.review(id, 'comment');
    h.byOther(alice, id, 'cancel');
    h.sessions.close('bob-agent', h.p);
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('over');
    expect(h.windowGot(t)).toEqual(['review_submitted', 'cancel']);
  });

  it("completed, with a teammate's word unread: that is not skipped", async () => {
    const h = createWorkingHub();
    const { id, t } = await h.begun();
    const word = h.reply(t);
    h.byOther(alice, id, 'cancel');
    await h.after(RETURN_MS);
    await h.after(RETURN_MS);
    expect(h.windowGot(t)).toEqual([word.body, 'cancel']);
  });

  it('only offered, and the session read that it was cancelled: the window does not hear it', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.offered();
    h.byOther(h.alice, id, 'cancel');
    await h.kicked();
    expect([h.pointed(), h.peek(h.p).threads]).toEqual([[], 0]);
    h.read(h.p, t);
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('over');
    expect(h.windowGot(t)).toEqual(['assign']);
  });
});

describe('no message is lost or given to both', () => {
  it.each<[string, (h: WorkingHub, made: { id: number; t: number }) => unknown]>([
    ['declined', (h, { t }) => h.say(h.p, t, { status: 'declined' })],
    ['taken', (h, { t }) => h.sessions.take('bob-agent', h.w, t)],
    ['gone', (h) => h.sessions.close('bob-agent', h.p)],
    ['external', (h, { t }) => h.outside(t)],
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
        (h.handOvers as HandOversService).restarted();
      },
    ],
    ['over', (h, { id }) => h.byOther(alice, id, 'cancel')],
    [
      'over',
      (h, { id }) => {
        h.byOther(alice, id, 'assign', { to: 'carol-agent' });
      },
    ],
  ])('%s', async (ended, end) => {
    const h = createWorkingHub();
    const made = await begunByReply(h);
    const { t } = made;
    const read = h.reply(t);
    await h.kicked();
    h.read(h.p, t);
    const unread = [h.reply(t), h.reply(t)];
    await end(h, made);
    await h.kicked();
    for (let m = 0; m < 62; m += 1) await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe(ended);
    const got = h.pushedTo(h.w);
    expect(got).not.toContain(read.id);
    expect(got.filter((id) => unread.some((m) => m.id === id))).toEqual(unread.map((m) => m.id));
    expect(h.waiting()).toEqual([]);
  });
});
