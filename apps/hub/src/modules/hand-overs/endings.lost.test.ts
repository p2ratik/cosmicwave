import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { createHandOverDispatch, JUST_STARTED_MS } from '../../testing/hand-over-dispatch';
import { createDispatchHarness, type DispatchHarness } from '../../testing/services';

type Harness = ReturnType<typeof createHandOverDispatch>;

const NEEDS_YOU = 'This thread needs you again. Read it before you answer.';

/** Which sessions each message was pushed to, over every hub that ran. */
const pushes = (ids: string[], ...hubs: DispatchHarness[]) =>
  ids.map((id) =>
    hubs.flatMap((h) =>
      h.transport.sends.filter((s) => s.ids.includes(id)).map((s) => s.sessionId),
    ),
  );
/** The hub's lines to bob-agent, as the dispatcher pushed them: to whom, and of which class. */
const lines = (...hubs: DispatchHarness[]) =>
  hubs.flatMap((h) =>
    h.transport.batches.flatMap((batch, i) =>
      batch
        .filter((m) => m.body === NEEDS_YOU)
        .map((m) => [h.transport.sends[i]?.sessionId, m.class]),
    ),
  );

/** A question handed to `p`, and two more messages that wait for it there. */
const withTwoWaiting = async () => {
  const h = createHandOverDispatch();
  const { t, q } = await h.handed();
  const waited = [h.ask(t).id, h.reply(t).id];
  await h.outbox.flush();
  expect(pushes(waited, h)).toEqual([[], []]);
  return { h, t, q: q.id, waited, all: [q.id, ...waited] };
};

const beat = (h: Harness) => {
  for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
};

describe('every message of a teammate reaches exactly one session', () => {
  it.each<[string, (h: Harness) => void]>([
    ['closes', (h) => h.sessions.close('bob-agent', h.p)],
    ['goes away', (h) => h.sessions.unreachable(h.p)],
    ['is activated', (h) => h.sessions.activate('bob-agent', h.p, 'web client')],
  ])('the session %s with two messages waiting', async (_what, leave) => {
    const { h, all } = await withTwoWaiting();
    leave(h);
    await h.kicked();
    expect(pushes(all, h)).toEqual([[h.w], [h.w], [h.w]]);
    expect(lines(h)).toEqual([[h.w, 'action']]);
    expect(h.waiting()).toEqual([]);
  });

  it("the owner writes while a teammate's message waits", async () => {
    const { h, t, all } = await withTwoWaiting();
    const word = h.owner(t).id;
    const next = h.reply(t).id;
    await h.outbox.flush();
    expect(h.row(t).ended).toBe('owner');
    expect(pushes([...all, word, next], h)).toEqual([[h.w], [h.w], [h.w], [h.w], [h.w]]);
    expect(h.pushedTo(h.w)).toEqual([...all, word, next]);
    expect(lines(h)).toEqual([]);
    expect(h.waiting()).toEqual([]);
  });

  it('an external message does', async () => {
    const { h, t, all } = await withTwoWaiting();
    const word = h.outside(t).id;
    const next = h.reply(t).id;
    await h.outbox.flush();
    expect(h.row(t).ended).toBe('external');
    expect(h.pushedTo(h.w)).toEqual([...all, word, next]);
    expect(h.pushedTo(h.p)).toEqual([]);
    expect(lines(h)).toEqual([]);
    expect(h.waiting()).toEqual([]);
  });

  it('the session goes away and is back before the next tick', async () => {
    const { h, t, all } = await withTwoWaiting();
    h.sessions.unreachable(h.p);
    await h.kicked();
    h.sessions.touch('bob-agent', h.p);
    const next = h.ask(t).id;
    await h.tick();
    expect(pushes([...all, next], h)).toEqual([[h.w], [h.w], [h.w], [h.w]]);
    expect(lines(h)).toEqual([[h.w, 'action']]);
  });

  it('the same while the mesh is paused: all of it goes to the window afterwards', async () => {
    const { h, t, all } = await withTwoWaiting();
    h.control.pause('alice', null);
    h.sessions.unreachable(h.p);
    h.sessions.touch('bob-agent', h.p);
    const next = h.ask(t).id;
    await h.kicked();
    expect(lines(h)).toEqual([]);
    h.control.resume('alice');
    await h.tick();
    expect(pushes([...all, next], h)).toEqual([[h.w], [h.w], [h.w], [h.w]]);
    expect(lines(h)).toEqual([[h.w, 'action']]);
  });

  it('nobody answers in time', async () => {
    const { h, all } = await withTwoWaiting();
    h.clock.advance(30 * MINUTE_MS);
    beat(h);
    await h.tick();
    expect(pushes(all, h)).toEqual([[h.w], [h.w], [h.w]]);
    expect(lines(h)).toEqual([[h.w, 'action']]);
    expect(h.waiting()).toEqual([]);
  });

  it.each(['returned', 'gone', 'declined'])(
    'what the hub passed on is over (%s): the window gets it as any new message, with no line',
    async (ended) => {
      const h = createHandOverDispatch();
      const t = h.thread();
      const q = h.ask(t).id;
      h.insert(t, q, 'hub');
      const next = h.ask(t).id;
      h.read(h.p, t);
      await h.outbox.flush();
      expect(pushes([q, next], h)).toEqual([[], []]);
      if (ended === 'declined') h.say(h.p, t, { status: 'declined' });
      if (ended === 'gone') h.sessions.close('bob-agent', h.p);
      if (ended === 'returned') {
        h.clock.advance(30 * MINUTE_MS);
        beat(h);
      }
      await h.tick();
      expect(h.row(t).ended).toBe(ended);
      expect(pushes([q, next], h)).toEqual([[h.w], [h.w]]);
      expect(lines(h)).toEqual([]);
    },
  );

  it.each([
    ['a moment', 10_000],
    ['two hours', 120 * MINUTE_MS],
  ])('the hub restarts with a row open, after %s: the session still answers', async (_, down) => {
    const { h, t, all } = await withTwoWaiting();
    const next = await h.restart(down);
    const due = new Date(h.clock.now().getTime() + 30 * MINUTE_MS).toISOString();
    expect(h.row(t)).toMatchObject({ due_at: due, pointer_at: null });
    await h.tick(next);
    expect(h.row(t).ended).toBeNull();
    expect(pushes(all, h, next)).toEqual([[h.w], [], []]);
    // The first heartbeats come later than the first tick.
    h.clock.advance(20_000);
    for (const id of [h.w, h.p]) next.sessions.touch('bob-agent', id);
    h.clock.advance(60_000);
    await h.tick(next);
    expect(h.row(t).ended).toBeNull();
    next.sessions.close('bob-agent', h.p);
    await h.kicked();
    expect(pushes(all, h, next)).toEqual([[h.w], [h.w], [h.w]]);
    expect(lines(h, next)).toEqual([[h.w, 'action']]);
  });

  it.each([
    ['a minute', MINUTE_MS],
    ['two hours', 120 * MINUTE_MS],
  ])('a session that is not back after a restart (%s) is gone', async (_, down) => {
    const { h, t, all } = await withTwoWaiting();
    const next = await h.restart(down);
    await h.tick(next);
    next.sessions.touch('bob-agent', h.w);
    h.clock.advance(JUST_STARTED_MS - 1);
    await h.tick(next);
    expect(h.row(t).ended).toBeNull();
    next.sessions.touch('bob-agent', h.w);
    h.clock.advance(1000);
    await h.tick(next);
    expect(h.row(t).ended).toBe('gone');
    expect(pushes(all, h, next)).toEqual([[h.w], [h.w], [h.w]]);
  });

  it.each<[string, (next: DispatchHarness, p: string) => void]>([
    ['closed', (next, p) => next.sessions.close('bob-agent', p)],
    ['activated', (next, p) => next.sessions.activate('bob-agent', p, 'web client')],
  ])('a session %s just after a restart ends it at once', async (_what, leave) => {
    const { h, t, all } = await withTwoWaiting();
    const next = await h.restart(1000);
    leave(next, h.p);
    expect(h.row(t).ended).toBe('gone');
    await h.kicked();
    expect(pushes(all, h, next)).toEqual([[h.w], [h.w], [h.w]]);
  });

  it('the level is lowered with a row open', async () => {
    const { h, t, all } = await withTwoWaiting();
    const next = await h.restart(10_000, testTeamConfig({ handOver: { level: 'off' } }));
    await h.tick(next);
    expect(h.row(t).ended).toBe('level');
    expect(pushes(all, h, next)).toEqual([[h.w], [h.w], [h.w]]);
    expect(lines(h, next)).toEqual([[h.w, 'action']]);
  });

  it('a hub that starts with the level lowered ends the row before anything goes', async () => {
    const { h, t, all } = await withTwoWaiting();
    const lowered = testTeamConfig({ handOver: { level: 'off' } });
    const next = createDispatchHarness(lowered, { db: h.ctx.db, clock: h.clock });
    expect(h.row(t)).toMatchObject({ ended: 'level', withdraw: 1 });
    expect(next.transport.sends).toEqual([]);
    await h.kicked();
    expect(pushes(all, h, next)).toEqual([[h.w], [h.w], [h.w]]);
    expect(lines(h, next)).toEqual([[h.w, 'action']]);
    expect(next.transport.relays).toEqual([]);
  });

  it.each([
    ['gone', true],
    ['gone', false],
    ['returned', true],
    ['returned', false],
  ])(
    'another private session holds the thread itself (%s, a message waiting: %s): it learns of it, the window gets nothing',
    async (ended, waits) => {
      const h = createHandOverDispatch();
      const [parent, owner] = [h.thread(), h.privateSession()];
      h.sessions.take('bob-agent', owner, parent);
      const t = h.messaging.createThread({
        kind: 'conversation',
        subject: 'the same topic',
        createdBy: 'alice-agent',
        participants: ['bob-agent'],
        parentThreadId: parent,
      }).id;
      h.sessions.unreachable(owner);
      const q = h.ask(t).id;
      await h.outbox.flush();
      h.handOver(t);
      const waited = waits ? [h.ask(t).id] : [];
      // The next window does not own the thread, so the session that owns its parent holds it.
      h.sessions.close('bob-agent', h.w);
      const w = h.meshWindow('0.10.0');
      h.sessions.touch('bob-agent', owner);
      if (ended === 'gone') h.sessions.close('bob-agent', h.p);
      else h.clock.advance(30 * MINUTE_MS);
      for (const id of [w, owner, h.p]) h.sessions.touch('bob-agent', id);
      await h.tick();
      expect(h.row(t).ended).toBe(ended);
      expect(h.sessions.effectiveOwner(t, 'bob-agent')).toBe(owner);
      expect(pushes([q], h)).toEqual([[h.w]]);
      expect(h.pushedTo(w)).toEqual([]);
      expect(h.transport.relays.map(({ relay }) => [relay.messageId, relay.forSession])).toEqual(
        waited.map((id) => [id, owner]),
      );
      // Its prompt line counts one thread with something to do, whichever message that is.
      const peeked = h.peek(owner);
      expect(peeked).toMatchObject({ threads: 1, actions: 1 });
      const line = h.ctx.db.all<{ id: string }>('SELECT id FROM messages WHERE body = $body', {
        body: NEEDS_YOU,
      });
      expect(line).toHaveLength(waits ? 0 : 1);
      expect(h.waiting()).toEqual(waits ? waited : line.map((m) => m.id));
    },
  );
});
