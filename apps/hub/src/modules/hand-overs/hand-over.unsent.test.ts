import { afterEach, describe, expect, it } from 'vitest';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

let open: HandOverHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});

/** The window chose `p` for a question, and the push of that pointer failed. */
async function start() {
  open = await createHandOverHub();
  const h = open;
  const other = await h.session();
  const t = h.thread();
  const q = h.ask(t);
  const give = (sessionId: string) => h.handOver(t, { sessionId });
  await give(h.p);
  await h.undo(t);
  const passedOn = () => h.lines().filter((l) => l.body.includes('passed this on')).length;
  return { h, t, q, other, give, passedOn };
}

describe('a pointer that never left the laptop', () => {
  it('leaves the choice: the list again, then another session, and one line for the asker', async () => {
    const { h, t, q, other, give, passedOn } = await start();
    expect((await h.handOver(t)).passed).toBeNull();
    const { passed } = await give(other);
    expect(passed).toMatchObject({
      relay: { messageId: q.id, forSession: other },
      open: true,
      repeated: false,
    });
    expect(h.rows()).toMatchObject([
      { session_id: h.p, ended: 'refused', withdraw: 0 },
      { session_id: other, ended: null },
    ]);
    expect(passedOn()).toBe(1);
    expect(h.lines()).toHaveLength(1);
  });

  it('is not tried again to the same session, which is said, and so is what to do', async () => {
    const { h, t, give, passedOn } = await start();
    await expect(give(h.p)).rejects.toMatchObject({
      code: 'forbidden',
      message: expect.stringMatching(/could not be sent to that session.*choose another/),
    });
    expect(h.rows()).toHaveLength(1);
    const next = h.ask(t);
    expect((await give(h.p)).passed?.relay.messageId).toBe(next.id);
    expect(passedOn()).toBe(2);
  });

  it('every session is tried at most once, so it ends', async () => {
    const { h, t, other, give } = await start();
    await give(other);
    await h.undo(t);
    for (const id of [h.p, other]) await expect(give(id)).rejects.toThrow(/could not be sent/);
    expect(h.rows()).toHaveLength(2);
    // The asker hears nothing of it, and the window heard it from its tool.
    expect(h.lines()).toHaveLength(1);
  });

  it('a lost answer to the second try finds its own row', async () => {
    const { h, other, give } = await start();
    const first = await give(other);
    expect((await give(other)).passed).toEqual({ ...first.passed, repeated: true });
    expect(h.rows()).toHaveLength(2);
    await expect(give(h.p)).rejects.toThrow(/already handed over/);
  });

  it('the second is the choice once its pointer went', async () => {
    const { h, other, give } = await start();
    await give(other);
    h.sessions.close('bob-agent', other);
    await expect(give(await h.session())).rejects.toThrow(/already chose a session/);
  });

  it.each<[string, (h: HandOverHub, t: number) => unknown, RegExp]>([
    [
      'the team turned it off',
      (h) => {
        h.hub.context.loaded.config.handOver.level = 'off';
      },
      /off for this team/,
    ],
    ['the mesh is paused', (h) => h.hub.services.control.pause('alice', null), /paused/],
    ['a session took the thread', (h, t) => h.sessions.take('bob-agent', h.p, t), /Another open/],
    ['the thread was closed', (h, t) => h.messaging.closeThread(t, 'alice-agent'), /is closed/],
  ])('no second try once %s', async (_when, change, why) => {
    const { h, t, other, give } = await start();
    await change(h, t);
    await expect(give(other)).rejects.toThrow(why);
    expect(h.rows()).toHaveLength(1);
  });

  it('nor once the laptop turned it off', async () => {
    const { h, t, other } = await start();
    await expect(h.handOver(t, { sessionId: other, atMost: 'off' })).rejects.toThrow(
      /off on this laptop/,
    );
  });
});

describe('a push that failed when the window had been given the pointer before', () => {
  it.each<[string, (h: HandOverHub, t: number) => unknown]>([
    ['by the same call', (h, t) => h.handOver(t, { sessionId: h.p })],
    [
      'after a pause',
      async (h) => {
        h.hub.services.control.pause('alice', null);
        await h.hub.tick();
        h.hub.services.control.resume('alice');
      },
    ],
  ])(
    '%s: it may have got there, so the choice is used and the pointer withdrawn',
    async (_, again) => {
      const h = await createHandOverHub();
      open = h;
      const other = await h.session();
      const t = h.thread();
      h.ask(t);
      await h.handOver(t, { sessionId: h.p });
      await again(h, t);
      await h.undo(t);
      expect(h.rows()).toMatchObject([{ ended: 'refused', withdraw: 1 }]);
      await expect(h.handOver(t, { sessionId: other })).rejects.toThrow(/already chose a session/);
    },
  );
});
