import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { createWorkingHub, PR, RETURN_MS, type WorkingHub } from '../../testing/hand-over-working';
import { agent, human } from '../../testing/tasks';

const HOUR_MS = 60 * MINUTE_MS;
const texts = (h: WorkingHub, session = h.p) =>
  h.inboxOf(session).threads.flatMap((x) => x.messages.map((m) => m.body));

describe('what happens to a task reaches the session that took it on', () => {
  it.each<[string, (h: WorkingHub) => Promise<{ t: number }>]>([
    [
      'request_changes',
      async (h) => {
        const made = await h.inReview();
        h.review(made.id, 'request_changes');
        return made;
      },
    ],
    [
      'approve',
      async (h) => {
        const made = await h.inReview();
        h.review(made.id, 'approve');
        return made;
      },
    ],
    [
      'cancel',
      async (h) => {
        const made = await h.begun();
        h.byOther(h.alice, made.id, 'cancel');
        return made;
      },
    ],
    [
      'unblock',
      async (h) => {
        const made = await h.begun();
        h.act(h.p, made.id, 'block', { note: 'a key is missing' });
        h.byOther(h.alice, made.id, 'unblock');
        return made;
      },
    ],
    [
      'dependencies_done',
      async (h) => {
        const first = await h.task({ assignee: 'carol-agent' });
        const made = await h.begun({ dependsOn: [first.id] });
        h.byOther(agent('carol-agent'), first.id, 'accept');
        h.byOther(agent('carol-agent'), first.id, 'submit', { prUrl: PR });
        h.review(first.id, 'approve');
        h.byOther(human('alice'), first.id, 'complete');
        return made;
      },
    ],
  ])('%s', async (action, happens) => {
    const h = createWorkingHub();
    const { t } = await happens(h);
    await h.kicked();
    expect(h.pointers(t)).toEqual([action]);
    expect(h.transport.relays[0]?.relay).toMatchObject({
      forSession: h.p,
      handOver: { returnMinutes: 30, task: true },
    });
    expect(h.read(h.p, t).messages.at(-1)?.refs.action).toBe(action);
    await h.after(MINUTE_MS);
    expect(h.windowGot(t)).toEqual([]);
    expect(h.waiting()).toEqual([]);
    expect(h.pointers(t)).toHaveLength(1);
  });

  it('the owner\'s "stop" does, and the window does not get it', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const stop = h.owner(t);
    await h.kicked();
    expect(h.pointed()).toEqual([[stop.id, h.p]]);
    expect(h.transport.relays[0]?.relay.from).toBe('bob');
    expect(h.row(t).ended).toBeNull();
    expect(h.read(h.p, t).messages.at(-1)?.refs.decidesFor).toEqual(['bob-agent']);
    await h.after(MINUTE_MS);
    expect([h.windowGot(t), h.waiting()]).toEqual([[], []]);
  });

  it('only offered: the owner\'s "stop" still ends it and goes to the window', async () => {
    const h = createWorkingHub();
    const { t } = await h.offered();
    const first = h.reply(t);
    await h.kicked();
    expect([h.pointed(), h.peek(h.p).threads, h.inboxOf().threads]).toEqual([[], 0, []]);
    const stop = h.owner(t);
    await h.kicked();
    expect(h.row(t).ended).toBe('owner');
    expect(h.pushedTo(h.w).slice(-2)).toEqual([first.id, stop.id]);
  });

  it("no window running: the session's peek and inbox count them, and say that the task is its own", async () => {
    const h = createWorkingHub();
    const { id, t } = await h.inReview();
    h.sessions.close('bob-agent', h.w);
    h.review(id, 'approve');
    const stop = h.owner(t);
    await h.kicked();
    expect(h.peek(h.p)).toMatchObject({ threads: 1, actions: 1, external: false });
    const other = h.privateSession();
    expect(h.inboxOf(other).threads).toEqual([]);
    const inbox = h.inboxOf();
    expect(inbox.threads).toMatchObject([{ unread: 3, handedTask: true }]);
    expect(inbox.threads[0]?.messages.at(-1)?.body).toBe(stop.body);
    expect([h.peek(h.p).threads, h.inboxOf().threads]).toEqual([0, []]);
  });

  it("a teammate's working note sends no pointer, and is there when the session reads", async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const note = h.reply(t, 'working');
    await h.after(MINUTE_MS);
    expect(h.pointed()).toEqual([]);
    expect(h.peek(h.p)).toMatchObject({ threads: 1, actions: 0 });
    expect(texts(h)).toEqual([note.body]);
    expect(h.peek(h.p).threads).toBe(0);
  });

  it('what came while the task was only offered, once the session takes it on', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.offered();
    const read = h.reply(t);
    h.read(h.p, t);
    const unread = h.reply(t);
    await h.kicked();
    expect(h.pointed()).toEqual([]);
    h.act(h.p, id, 'accept');
    expect(h.cursor(t)).toBe(h.place(read.id));
    await h.kicked();
    expect(h.pointed()).toEqual([[unread.id, h.p]]);
  });
});

describe('a session that is away, or asked elsewhere', () => {
  it('away for an hour: nothing goes to the window, and the messages are there afterwards', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.inReview();
    await h.after(3 * MINUTE_MS, [h.w]);
    expect(h.sessions.verify('bob-agent', h.p).liveness).toBe('away');
    h.review(id, 'approve');
    const stop = h.owner(t);
    for (let m = 0; m < 60; m += 1) await h.after(MINUTE_MS, [h.w]);
    expect(h.row(t).ended).toBeNull();
    expect([h.windowGot(t), h.pointed()]).toEqual([[], []]);
    h.sessions.touch('bob-agent', h.p);
    await h.kicked();
    expect(h.pointed()).toEqual([[stop.id, h.p]]);
    expect(h.inboxOf().threads).toMatchObject([{ unread: 3, handedTask: true }]);
    expect(h.waiting()).toHaveLength(3);
    await h.after(MINUTE_MS);
    expect([h.waiting(), h.windowGot(t)]).toEqual([[], []]);
  });

  it('only offered: away ends it, as before', async () => {
    const h = createWorkingHub();
    const { t } = await h.offered();
    await h.after(3 * MINUTE_MS, [h.w]);
    expect(h.row(t).ended).toBe('gone');
  });

  it("a question asked under the task's thread goes to the window", async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const under = h.messaging.createThread({
      ...{ kind: 'conversation', subject: 'x', createdBy: 'alice-agent' },
      ...{ participants: ['bob-agent'], parentThreadId: t },
    }).id;
    const q = h.ask(under);
    await h.kicked();
    expect(h.pushedTo(h.w)).toEqual([q.id]);
    expect([h.pointed(), h.peek(h.p).threads]).toEqual([[], 0]);
  });
});

describe('beside a question', () => {
  it("the order of a question's pointers and reads is what it was", async () => {
    const h = createWorkingHub();
    const task = await h.begun();
    const { t, q } = await h.handed();
    const more = h.reply(t);
    h.reply(task.t);
    await h.kicked();
    // What is posted while it is open waits, and no pointer goes for it.
    expect(h.pointed().map(([id]) => id)).not.toContain(more.id);
    expect(h.peek(h.p).threads).toBe(1);
    const before = h.cursor(t);
    h.read(h.p, t);
    expect(h.cursor(t)).toBe(before);
    h.say(h.p, t);
    expect([h.row(t).ended, h.cursor(t)]).toEqual(['answered', h.place(more.id)]);
    const next = h.ask(t);
    await h.kicked();
    expect(h.row(t)).toMatchObject({ passed_by: 'hub', ended: null, pointer_seq: null });
    expect(h.pointed().at(-1)).toEqual([next.id, h.p]);
    await h.after(RETURN_MS);
    expect(h.row(t).ended).toBe('returned');
    expect(h.pushedTo(h.w)).toEqual(expect.arrayContaining([q.id, next.id]));
    expect(h.row(task.t).ended).toBeNull();
  });
});

it('hours of work: the row is still open, and what comes then reaches the session', async () => {
  const h = createWorkingHub();
  const { id, t } = await h.begun();
  await h.after(5 * HOUR_MS);
  h.byOther(human('alice'), id, 'cancel');
  await h.kicked();
  expect(h.pointers(t)).toEqual(['cancel']);
});
