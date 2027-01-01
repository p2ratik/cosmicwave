import { MINUTE_MS } from '@cosmicwave/common';
import type { RelayAnswer } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import { createWorkingHub, PR, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';

const PASSED = "Bob's window passed this task on. Updates come here.";
const AGAIN = 'This thread needs you again. Read it before you answer.';
const CLOSED = 'The session doing this has closed; this waits for Bob.';
const WAITS = 'This task waits for Bob now.';
const GONE = /no longer with this session/;
const alice = human('alice');

type Made = { id: number; t: number };
const close = (h: WorkingHub, session = h.p) => h.sessions.close('bob-agent', session);
const stateOf = (h: WorkingHub, id: number) => h.tasks.service.get(id, h.alice).state;
/** `p`, whose conversation the hub knows, does a task. */
const working = async () => {
  const h = createWorkingHub();
  h.known();
  return { h, ...(await h.begun()) };
};
/** The same, still in its first state, so that a person may assign it. */
const byReply = async () => {
  const h = createWorkingHub();
  h.known();
  const made = await h.offered();
  h.say(h.p, made.t);
  await h.outbox.flush();
  return { h, ...made };
};
/** The pointers the window was told to drop, but for the offer's. */
const dropped = (h: WorkingHub) => h.withdrawn().slice(1);
const expectNothing = (h: WorkingHub, { id, t }: Made, session: string) => {
  expect(h.row(t).ended).not.toBeNull();
  expect(h.peek(session).threads).toBe(0);
  expect(h.sessions.effectiveOwner(t, 'bob-agent')).not.toBe(session);
  expect(() => h.act(session, id, 'submit', { prUrl: PR })).toThrow(GONE);
};

describe('the session that does a task closes', () => {
  it('by its goodbye: one fixed line, the window is told, and the task keeps its state', async () => {
    const { h, id, t } = await working();
    close(h);
    await h.kicked();
    expect(h.row(t).ended).toBe('gone');
    expect(h.lines(t)).toEqual([PASSED, AGAIN, CLOSED]);
    expect(h.windowGot(t)).toEqual([AGAIN]);
    expect(stateOf(h, id)).toBe('in_progress');
  });

  it('by the hub, two hours after it went away', async () => {
    const { h, t } = await working();
    for (let m = 0; m < 115; m += 1) await h.after(MINUTE_MS, [h.w]);
    expect([h.row(t).ended, h.lines(t)]).toEqual([null, [PASSED]]);
    for (let m = 0; m < 10; m += 1) await h.after(MINUTE_MS, [h.w]);
    expect([h.row(t).ended, h.lines(t)]).toEqual(['gone', [PASSED, AGAIN, CLOSED]]);
  });

  it('only offered: as for a question', async () => {
    const h = createWorkingHub();
    const { t } = await h.offered();
    close(h);
    expect([h.row(t).ended, h.lines(t)]).toEqual(['gone', [PASSED, AGAIN, WAITS]]);
  });

  it('it turns out to be a mesh window: no line says that it closed', async () => {
    const { h, t } = await working();
    h.hello({ previousSessionId: h.p, meshWindow: true });
    expect([h.row(t).ended, h.lines(t)]).toEqual(['gone', [PASSED, AGAIN, WAITS]]);
  });

  it('while a pointer is unread: the window drops it and gets the message', async () => {
    const { h, t } = await working();
    const word = h.reply(t);
    await h.kicked();
    close(h);
    await h.kicked();
    expect(h.withdrawn().at(-1)).toEqual([word.id]);
    expect(h.windowGot(t)).toEqual([word.body, AGAIN]);
  });
});

describe('the same conversation comes back', () => {
  it('closed, reopened with the same conversation, and the verdict arrives there', async () => {
    const h = createWorkingHub();
    h.known();
    const { id, t } = await h.inReview();
    const taken = h.row(t).taken_at;
    close(h);
    await h.kicked();
    const back = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: back, ended: null, taken_at: taken });
    h.review(id, 'request_changes');
    await h.kicked();
    expect(h.pointed().at(-1)?.[1]).toBe(back);
    expect(h.pointers(t)).toEqual(['request_changes']);
    expect(h.read(back, t)).toMatchObject({ handedTask: true });
    expect(h.windowGot(t)).toEqual([AGAIN]);
    expect(() => h.act(h.w, id, 'submit', { prUrl: PR })).toThrow(back);
    expect(h.act(back, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });

  it('the plugin names its former session', async () => {
    const { h, t } = await working();
    close(h);
    const back = h.hello({ previousSessionId: h.p });
    expect(h.row(t)).toMatchObject({ session_id: back, ended: null });
  });

  it('closed twice: a line each time, and the last session has the task', async () => {
    const { h, id, t } = await working();
    close(h);
    await h.kicked();
    const second = h.reopened();
    close(h, second);
    expect(h.lines(t)).toEqual([PASSED, AGAIN, CLOSED, AGAIN, CLOSED]);
    await h.kicked();
    h.clock.advance(1000);
    const third = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: third, ended: null });
    expect(h.act(third, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });

  it.each<[string, (h: WorkingHub, made: Made) => unknown]>([
    ['W takes it', (h, { t }) => h.sessions.take('bob-agent', h.w, t)],
    ['W only wrote a line', (h, { t }) => h.say(h.w, t)],
    ['W only said that it works on it', (h, { t }) => h.say(h.w, t, { status: 'working' })],
    ['W asked its human there', (h, { t }) => h.escalate(h.w, t)],
    ['W acted on it', (h, { id }) => h.act(h.w, id, 'block', { note: 'a key is missing' })],
    ['another private session wrote', (h, { t }) => h.say(h.privateSession(), t)],
    ['something from outside came', (h, { t }) => h.outside(t)],
  ])('closed, %s, p reopens: it gets nothing', async (_what, since) => {
    const { h, ...made } = await working();
    close(h);
    await h.kicked();
    since(h, made);
    await h.kicked();
    expectNothing(h, made, h.reopened());
  });

  it('what the window wrote before it closed does not count, nor that it read since', async () => {
    const { h, t } = await working();
    h.say(h.w, t);
    h.transport.respond.set(h.w, async () => []);
    close(h);
    await h.kicked();
    h.read(h.w, t);
    h.reply(t);
    expect(h.inbox(h.w).threads).toMatchObject([{ fyi: false }]);
    const back = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: back, ended: null });
  });

  it.each<[string, (h: WorkingHub, made: Made) => unknown]>([
    ['finished', (h, { id }) => h.byOther(alice, id, 'cancel')],
    ['reassigned', (h, { id }) => h.byOther(alice, id, 'assign', { to: 'carol-agent' })],
    [
      'reassigned and given back',
      (h, { id }) => {
        for (const to of ['carol-agent', 'bob-agent']) h.byOther(alice, id, 'assign', { to });
      },
    ],
  ])('reopened after the task was %s: it gets nothing', async (_what, moved) => {
    const { h, ...made } = await byReply();
    close(h);
    await h.kicked();
    moved(h, made);
    await h.kicked();
    const back = h.reopened();
    expect(h.row(made.t)).toMatchObject({ ended: 'gone' });
    expect(h.peek(back).threads).toBe(0);
  });

  it('on a lower level it gets nothing, and nothing later either', async () => {
    const { h, t } = await working();
    close(h);
    h.ctx.loaded.config.handOver.level = 'answer';
    const second = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: second, ended: 'gone' });
    h.ctx.loaded.config.handOver.level = 'work';
    close(h, second);
    h.clock.advance(1000);
    h.reopened();
    expect(h.row(t).ended).toBe('gone');
  });

  it('what came meanwhile waits for it again when no window got it; what one got stays there', async () => {
    const { h, t } = await working();
    const before = h.reply(t);
    await h.kicked();
    h.sessions.close('bob-agent', h.w);
    close(h);
    const since = h.reply(t);
    const back = h.reopened();
    await h.kicked();
    const texts = () => h.inboxOf(back).threads.flatMap((x) => x.messages.map((m) => m.body));
    expect(h.peek(back).threads).toBe(1);
    const w = h.meshWindow('0.11.0');
    await h.tick();
    await h.tick();
    expect(h.pushedTo(w)).toEqual([]);
    // The window drops the pointer to the closed session before this one.
    expect(h.withdrawn().flat()).toContain(before.id);
    expect(h.pointed().at(-1)).toEqual([since.id, back]);
    expect(texts()).toEqual([before.body, AGAIN, since.body]);
  });
});

describe('a hello that replaces an away session', () => {
  it('the row moves, and no line says that it closed', async () => {
    const { h, id, t } = await working();
    const word = h.reply(t);
    await h.kicked();
    h.sessions.unreachable(h.p);
    const back = h.reopened();
    await h.kicked();
    expect(h.row(t)).toMatchObject({ session_id: back, ended: null });
    expect(h.lines(t)).toEqual([PASSED]);
    expect(h.endings()).toEqual([]);
    expect(h.windowGot(t)).toEqual([]);
    // Its pointer went to the process that is gone: dropped, and sent to this one.
    expect(h.pointed()).toEqual([
      [word.id, h.p],
      [word.id, back],
    ]);
    expect(dropped(h)).toEqual([[word.id]]);
    expect(h.act(back, id, 'submit', { prUrl: PR }).state).toBe('in_review');
  });

  it('while the pointer to the former one is on its way: this one still gets its own', async () => {
    const { h, t } = await working();
    const answers: Array<(a: RelayAnswer) => void> = [];
    h.transport.relayAnswer = () => new Promise((done) => answers.push(done));
    const word = h.reply(t);
    await h.kicked();
    h.sessions.unreachable(h.p);
    const back = h.reopened();
    await h.kicked();
    expect(h.pointed()).toEqual([[word.id, h.p]]);
    answers[0]?.({ forwarded: true, reason: 'forwarded' });
    await h.kicked();
    expect(h.pointed().at(-1)).toEqual([word.id, back]);
    answers[1]?.({ forwarded: true, reason: 'forwarded' });
    await h.kicked();
    expect(dropped(h)).toEqual([[word.id]]);
    expect(h.row(t).pointer_at).not.toBeNull();
  });

  it('while the window drops the last pointer: the next one goes to this session', async () => {
    const { h, t } = await working();
    const first = h.reply(t);
    await h.kicked();
    h.read(h.p, t);
    const drops: Array<(ok: boolean) => void> = [];
    h.transport.withdrawAnswer = () => new Promise((done) => drops.push(done));
    const next = h.reply(t);
    await h.kicked();
    expect(dropped(h)).toEqual([[first.id]]);
    h.sessions.unreachable(h.p);
    const back = h.reopened();
    h.transport.withdrawAnswer = true;
    for (const done of drops) done(true);
    await h.kicked();
    await h.tick();
    expect(h.pointed()).toEqual([
      [first.id, h.p],
      [next.id, back],
    ]);
    const last = h.withdrawn().length;
    await h.after(MINUTE_MS, [h.w, back]);
    expect(h.withdrawn()).toHaveLength(last);
  });

  it('somebody else ended the task, and it had not read that: it hears it now', async () => {
    const { h, id, t } = await working();
    h.sessions.unreachable(h.p);
    h.byOther(alice, id, 'cancel');
    const back = h.reopened();
    await h.kicked();
    expect(h.pointers(t)).toEqual(['cancel']);
    h.read(back, t);
    await h.after(MINUTE_MS, [h.w, back]);
    expect([h.row(t).ended, h.windowGot(t)]).toEqual(['over', []]);
  });

  it('only offered: that ends first, as before', async () => {
    const h = createWorkingHub();
    h.known();
    const { t } = await h.offered();
    h.ctx.db.run("UPDATE sessions SET liveness = 'away' WHERE id = $p", { p: h.p });
    const back = h.reopened();
    expect(h.row(t)).toMatchObject({ session_id: back, ended: 'gone', stopped: 1 });
  });
});
