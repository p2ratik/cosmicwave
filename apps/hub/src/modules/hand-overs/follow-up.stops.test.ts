import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it, vi } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

type Harness = ReturnType<typeof createHandOverDispatch>;

const answered = async () => {
  const h = createHandOverDispatch();
  const { t, q } = await h.answered();
  return { ...h, t, q };
};
/** The next question of a teammate, and to whom it went. */
const nextGoes = async (h: Harness, t: number) => {
  const { id } = h.reply(t);
  await h.outbox.flush();
  await h.kicked();
  if (h.pushedTo(h.w).includes(id)) return 'window';
  return h.pointed().some(([m]) => m === id) ? 'session' : 'nobody';
};

describe('once the window got the next question, it gets those after it', () => {
  it('the session was away for a moment', async () => {
    const h = await answered();
    h.sessions.unreachable(h.p);
    expect(await nextGoes(h, h.t)).toBe('window');
    h.sessions.touch('bob-agent', h.p);
    expect(await nextGoes(h, h.t)).toBe('window');
    expect(h.pointed()).toEqual([]);
  });

  it('the window was an older one for a moment', async () => {
    const h = await answered();
    h.sessions.close('bob-agent', h.w);
    const old = h.meshWindow('0.9.0');
    const second = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(old)).toEqual([second]);
    h.sessions.close('bob-agent', old);
    const w = h.meshWindow('0.10.0');
    const third = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(w)).toEqual([third]);
    expect(h.pointed()).toEqual([]);
  });

  it("it went along with the owner's word", async () => {
    const h = await answered();
    h.owner(h.t);
    expect(await nextGoes(h, h.t)).toBe('window');
    expect(await nextGoes(h, h.t)).toBe('window');
  });

  it('the hub could not decide', async () => {
    const h = await answered();
    vi.spyOn(h.messaging, 'said').mockImplementationOnce(() => {
      throw new Error('unreadable');
    });
    expect(await nextGoes(h, h.t)).toBe('window');
    expect(await nextGoes(h, h.t)).toBe('window');
  });

  it('until the window hands one over again', async () => {
    const h = await answered();
    h.sessions.unreachable(h.p);
    await nextGoes(h, h.t);
    h.sessions.touch('bob-agent', h.p);
    h.handOver(h.t);
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    expect(await nextGoes(h, h.t)).toBe('session');
  });
});

describe('what the session answered while the window was away', () => {
  const alone = async () => {
    const h = await answered();
    h.sessions.close('bob-agent', h.w);
    const second = h.reply(h.t).id;
    await h.outbox.flush();
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    return { ...h, second };
  };

  it('goes to the window, not back to the session', async () => {
    const h = await alone();
    const w = h.meshWindow('0.10.0');
    await h.outbox.flush();
    await h.kicked();
    expect(h.pointed()).toEqual([]);
    expect(h.pushedTo(w)).toEqual([h.second]);
    expect(h.waiting()).toEqual([]);
  });

  it('does not keep the next question from the session', async () => {
    const h = await alone();
    const third = h.reply(h.t).id;
    const w = h.meshWindow('0.10.0');
    await h.outbox.flush();
    await h.kicked();
    expect(h.pointed()).toEqual([[third, h.p]]);
    expect(h.pushedTo(w)).toEqual([]);
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    await h.kicked();
    expect(h.waiting()).toEqual([]);
  });
});

it.each<[string, (h: Harness, t: number) => unknown]>([
  ["the owner's word", (h, t) => h.owner(t)],
  ['a progress report', (h, t) => h.reply(t, 'working')],
  [
    "a line of the hub's",
    (h, t) => h.post(t, h.messaging.hubId, { kind: 'system', system: true, to: ['bob-agent'] }),
  ],
])('%s alone goes to the window, and the next question still follows', async (_what, write) => {
  const h = await answered();
  write(h, h.t);
  await h.outbox.flush();
  expect(h.pushedTo(h.w)).toHaveLength(2);
  expect(await nextGoes(h, h.t)).toBe('session');
});

it("an external message that waits below the last hand-over's message stops it as well", async () => {
  const h = createHandOverDispatch();
  const t = h.thread();
  const q = h.ask(t).id;
  await h.outbox.flush();
  // Both are stored while a slow window holds the flush up; it hands the newer one over.
  const outside = h.outside(t).id;
  const second = h.reply(t).id;
  h.handOver(t);
  h.read(h.p, t);
  const third = h.reply(t).id;
  h.say(h.p, t);
  expect(h.row(t).ended).toBe('answered');
  await h.kicked();
  await h.tick();
  expect(h.pushedTo(h.w)).toEqual([q, outside, second, third]);
  expect(h.repo.of('bob-agent', t)).toHaveLength(1);
  expect(h.pointed()).toEqual([]);
});

it('what others said to each other costs no query for each message', async () => {
  const h = await answered();
  for (let i = 0; i < 190; i += 1) {
    h.post(h.t, 'alice-agent', { to: ['carol-agent'], system: true });
  }
  const next = { ...h.post(h.t, 'alice-agent', { system: true }), class: 'action' as const };
  const spies = (['get', 'all', 'run'] as const).map((name) => vi.spyOn(h.ctx.db, name));
  await h.handOvers.prepare('bob-agent', [next]);
  expect(h.row(h.t).passed_by).toBe('hub');
  expect(spies.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBeLessThan(50);
});

it('an answer passes no external message that waits further back than the hub looks', async () => {
  const h = createHandOverDispatch();
  const { t } = await h.handed();
  const outside = h.outside(t).id;
  for (let i = 0; i < 205; i += 1) {
    h.post(t, 'alice-agent', { to: ['carol-agent'], system: true });
  }
  const next = h.post(t, 'alice-agent', { system: true }).id;
  h.repo.setRead(h.row(t).id, h.place(next));
  // Past the hour in which the thread takes no more.
  h.clock.advance(61 * MINUTE_MS);
  for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
  h.say(h.p, t);
  expect(h.row(t).ended).toBe('answered');
  await h.kicked();
  await h.tick();
  expect(h.pushedTo(h.w)).toContain(outside);
});
