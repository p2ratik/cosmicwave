import { afterEach, describe, expect, it } from 'vitest';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

let open: HandOverHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});

/** The window handed a question to `p`; the answer got lost, so it calls again. */
async function start() {
  open = await createHandOverHub();
  const h = open;
  const t = h.thread();
  const q = h.ask(t);
  const first = await h.handOver(t, { sessionId: h.p });
  const again = (more: { atMost?: 'off' } = {}) => h.handOver(t, { sessionId: h.p, ...more });
  /** Whatever the repeat says, it changes nothing. */
  const unchanged = () => {
    expect(h.rows()).toMatchObject([{ message_seq: q.seq, ended: null }]);
    expect([h.lines().length, h.events().length]).toEqual([1, 1]);
  };
  return { h, t, q, first, again, unchanged };
}
type Setup = Awaited<ReturnType<typeof start>>;

describe('a repeated call', () => {
  it('gets the same open hand-over when nothing changed', async () => {
    const { first, again, unchanged } = await start();
    expect((await again()).passed).toEqual({ ...first.passed, open: true, repeated: true });
    unchanged();
  });

  it.each<[string, (s: Setup) => unknown, RegExp]>([
    [
      'while the mesh is paused',
      ({ h }) => h.hub.services.control.pause('alice', null),
      /The mesh is paused/,
    ],
    [
      'once the team turned it off',
      ({ h }) => {
        h.hub.context.loaded.config.handOver.level = 'off';
      },
      /off for this team/,
    ],
    [
      'from a window that came back on an older plugin',
      ({ h }) =>
        h.session('bob-agent', {
          clientVersion: '0.9.0',
          meshWindow: true,
          previousSessionId: h.w,
        }),
      /too old to hand over/,
    ],
  ])('is refused %s', async (_when, change, why) => {
    const s = await start();
    await change(s);
    await expect(s.again()).rejects.toMatchObject({
      code: 'forbidden',
      message: expect.stringMatching(why),
    });
    s.unchanged();
  });

  it('is refused once the laptop turned it off', async () => {
    const { again, unchanged } = await start();
    await expect(again({ atMost: 'off' })).rejects.toThrow(/off on this laptop/);
    unchanged();
  });

  it.each<[string, (s: Setup) => unknown]>([
    ['the thread is closed', ({ h, t }) => h.messaging.closeThread(t, 'alice-agent')],
    ['its session is active now', ({ h }) => h.activate(h.p)],
    ['its session is closed', ({ h }) => h.sessions.close('bob-agent', h.p)],
    ['its time is up', ({ h }) => h.clock.advance(30 * 60_000)],
  ])('is not told that it is open when %s', async (_when, change) => {
    const s = await start();
    await change(s);
    const now = () => [s.h.rows(), s.h.lines(), s.h.events()];
    const before = now();
    expect((await s.again()).passed).toEqual({ ...s.first.passed, open: false, repeated: true });
    expect(now()).toEqual(before);
  });

  it('finds its message behind 201 newer ones, and so does the undo', async () => {
    const { h, t, q, first, again, unchanged } = await start();
    h.db.transaction(() => {
      for (let i = 0; i < 201; i += 1) h.ask(t, { system: true });
    });
    expect((await again()).passed).toEqual({ ...first.passed, repeated: true });
    unchanged();
    await h.undo(t);
    expect(h.events()).toMatchObject([
      { phase: 'passed', message: q.id },
      { phase: 'refused', message: q.id },
    ]);
  });
});
