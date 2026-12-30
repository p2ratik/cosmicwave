import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import type { DispatchHarness } from '../../testing/services';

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
    // The hand-over itself must not run out meanwhile.
    h.ctx.db.run('UPDATE hand_overs SET due_at = $at', { at: '2026-10-17T09:00:00.000Z' });
    const next = await h.restart(down);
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

  it('a session that is not back after a restart is gone', async () => {
    const { h, t, all } = await withTwoWaiting();
    const next = await h.restart(MINUTE_MS);
    h.clock.advance(76_000);
    next.sessions.touch('bob-agent', h.w);
    await h.tick(next);
    expect(h.row(t).ended).toBe('gone');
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

  it('another private session holds the thread itself: it gets a pointer, the window nothing', async () => {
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
    const waited = h.ask(t).id;
    // The next window does not own the thread, so the session that owns its parent holds it.
    h.sessions.close('bob-agent', h.w);
    const w = h.meshWindow('0.10.0');
    h.sessions.touch('bob-agent', owner);
    h.sessions.close('bob-agent', h.p);
    await h.kicked();
    expect(h.row(t).ended).toBe('gone');
    expect(h.sessions.effectiveOwner(t, 'bob-agent')).toBe(owner);
    expect(pushes([q, waited], h)).toEqual([[h.w], []]);
    expect(h.pushedTo(w)).toEqual([]);
    expect(h.waiting()).toEqual([waited]);
    expect(h.transport.relays.map(({ relay }) => [relay.messageId, relay.forSession])).toEqual([
      [waited, owner],
    ]);
  });
});
