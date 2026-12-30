import { describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

/** The window's first choice `p` got no pointer; `next` is the second. */
async function start() {
  const h = createHandOverDispatch();
  const { t, q } = await h.handed();
  h.undo(t);
  const next = h.privateSession();
  return { h, t, q, next };
}

describe('the second session tried for a question', () => {
  it('waits for no withdrawal, and none drops its pointer', async () => {
    const { h, t, q, next } = await start();
    h.transport.withdrawAnswer = false;
    const other = h.ask(h.thread());
    const row = h.handOver(t, next);
    await h.tick();
    expect(h.withdrawn()).toEqual([]);
    expect(h.pushedTo(h.w)).toEqual([q.id, other.id]);
    expect(h.row(t)).toEqual(row);
  });

  it('answers it, and gets what follows', async () => {
    const { h, t, next } = await start();
    h.handOver(t, next);
    h.read(next, t);
    h.say(next, t);
    await h.kicked();
    expect(h.row(t)).toMatchObject({ session_id: next, ended: 'answered' });
    const more = h.reply(t);
    await h.kicked();
    expect(h.row(t)).toMatchObject({
      session_id: next,
      passed_by: 'hub',
      message_seq: h.place(more.id),
    });
    expect(h.pointed()).toEqual([[more.id, next]]);
  });

  it('keeps the question when the first speaks there after all', async () => {
    const { h, t, q, next } = await start();
    h.handOver(t, next);
    h.say(h.p, t);
    await h.kicked();
    expect(h.row(t)).toMatchObject({ session_id: next, ended: null });
    // The first had not read the question, so it did not answer it.
    expect(h.open(t)).toEqual([q.id]);
  });

  it('a newer question between the two goes along with the second', async () => {
    const { h, t, q, next } = await start();
    const newer = h.reply(t);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id, newer.id]);
    expect(h.handOver(t, next)).toMatchObject({ message_seq: h.place(newer.id) });
    h.read(next, t);
    h.say(next, t);
    expect(h.open(t)).toEqual([]);
  });
});

it('a pointer the window refused when the hub sent it again uses up the choice', async () => {
  const h = createHandOverDispatch();
  const { t, q } = await h.handed();
  h.control.pause('alice', null);
  await h.tick();
  h.control.resume('alice');
  h.transport.relayAnswer = { forwarded: false, reason: 'not allowed on this laptop' };
  await h.tick();
  expect(h.row(t)).toMatchObject({ ended: 'refused' });
  // The first push may have reached the session: the window never says that one went.
  await h.tick();
  expect(h.withdrawn()).toEqual([[q.id]]);
  expect(() => h.handOver(t, h.privateSession())).toThrow(/already chose a session/);
});
