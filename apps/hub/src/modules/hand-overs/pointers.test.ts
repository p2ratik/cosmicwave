import type { HubEvent, RelayAnswer } from '@cosmicwave/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

const NEEDS_YOU = 'This thread needs you again. Read it before you answer.';
const NO: RelayAnswer = { forwarded: false, reason: 'that session turned relay off' };

/** A question the hub passed on to `p` before the window saw it: its pointer is owed. */
function owed() {
  const h = createHandOverDispatch();
  const t = h.thread();
  const q = h.ask(t);
  h.insert(t, q.id, 'hub');
  const pointed = () => h.transport.relays.map(({ relay }) => relay.messageId);
  return { ...h, t, q, pointed };
}

/** The same, with its pointer's request still unanswered; `answer` settles it. */
async function inFlight() {
  const h = owed();
  const { promise, resolve, reject } = Promise.withResolvers<RelayAnswer>();
  h.transport.relayAnswer = () => promise;
  await h.tick();
  expect(h.pointed()).toEqual([h.q.id]);
  const answer = async (a: RelayAnswer | Error) => {
    if (a instanceof Error) reject(a);
    else resolve(a);
    await h.kicked();
  };
  return { ...h, answer };
}

describe("a hand-over's pointer", () => {
  it('goes to the window once, with the minutes the session has', async () => {
    const h = owed();
    await h.tick();
    expect(h.transport.relays).toEqual([
      {
        agentId: 'bob-agent',
        sessionId: h.w,
        relay: {
          type: 'relay',
          threadId: `thr-${h.t}`,
          messageId: h.q.id,
          from: 'alice-agent',
          forSession: h.p,
          handOver: { returnMinutes: 30 },
        },
      },
    ]);
    expect(h.row(h.t).pointer_at).toBe(h.clock.now().toISOString());
    await h.tick();
    expect(h.pointed()).toHaveLength(1);
    expect(h.waiting()).toEqual([h.q.id]);
  });

  it('is not sent for a row the window made: its plugin does that', async () => {
    const h = createHandOverDispatch();
    await h.handed();
    await h.tick();
    expect(h.transport.relays).toEqual([]);
  });

  it('a pointer the window refuses sends the message to the window in the next flush', async () => {
    const h = owed();
    h.transport.relayAnswer = NO;
    await h.tick();
    expect(h.row(h.t).ended).toBe('refused');
    expect(h.pushedTo(h.w)).toEqual([h.q.id]);
    // An earlier try may have left one, so the window drops what it has.
    expect(h.withdrawn()).toEqual([[h.q.id]]);
    await h.tick();
    expect(h.pointed()).toHaveLength(1);
  });

  it('refused when it is sent again: the window that handed it over is told', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.repo.refresh(h.row(t).due_at);
    h.transport.relayAnswer = NO;
    await h.tick();
    expect(h.row(t).ended).toBe('refused');
    const bodies = h.transport.batches.flat().map((m) => m.body);
    expect(bodies).toEqual([q.body, NEEDS_YOU]);
  });

  it('no answer: tried again, and one row still', async () => {
    const h = owed();
    h.transport.relayAnswer = () => Promise.reject(new Error('timeout'));
    await h.tick();
    await h.tick();
    expect(h.pointed()).toEqual([h.q.id, h.q.id]);
    expect(h.repo.of('bob-agent', h.t)).toMatchObject([{ ended: null, pointer_at: null }]);
    expect(h.liveness(h.w)).toBe('live');
    h.transport.relayAnswer = { forwarded: true, reason: 'forwarded' };
    await h.tick();
    await h.tick();
    expect(h.pointed()).toHaveLength(3);
    expect(h.pushedTo(h.w)).toEqual([]);
  });

  it('one request at a time, and no flush waits for it', async () => {
    const h = await inFlight();
    const other = h.ask(h.thread());
    await h.tick();
    await h.outbox.flush();
    expect(h.pointed()).toHaveLength(1);
    expect(h.pushedTo(h.w)).toEqual([other.id]);
  });

  it('paused: nothing goes; resumed: the pointer goes again', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.control.pause('alice', null);
    await h.tick();
    expect(h.transport.relays).toEqual([]);
    h.control.resume('alice');
    await h.tick();
    expect(h.transport.relays.map(({ relay }) => relay.messageId)).toEqual([q.id]);
    expect(h.row(t).pointer_at).not.toBeNull();
  });

  it('what the hub passed on waits while no window runs', async () => {
    const h = owed();
    h.sessions.close('bob-agent', h.w);
    await h.tick();
    expect(h.transport.relays).toEqual([]);
    const w = h.meshWindow('0.10.0');
    await h.tick();
    expect(h.transport.relays.map((r) => r.sessionId)).toEqual([w]);
  });

  it.each(['0.9.0', null])('waits for a window that can take it (%s)', async (version) => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.repo.refresh(h.row(t).due_at);
    h.reply(t);
    h.sessions.close('bob-agent', h.w);
    if (version) h.meshWindow(version);
    await h.tick();
    expect(h.transport.relays).toEqual([]);
    const w = h.meshWindow('0.10.0');
    if (version) h.sessions.touch('bob-agent', w);
    await h.tick();
    expect(h.transport.relays.map((r) => r.sessionId)).toEqual([w]);
  });

  it('waits for a session that is not heard yet after a restart', async () => {
    const h = owed();
    const next = await h.restart(120 * 60_000);
    next.sessions.touch('bob-agent', h.w);
    await h.tick(next);
    expect(h.row(h.t).ended).toBeNull();
    expect(next.transport.relays).toEqual([]);
    next.sessions.touch('bob-agent', h.p);
    await h.tick(next);
    expect(next.transport.relays).toHaveLength(1);
  });

  it('the timeline shows it as any other pointer', async () => {
    const h = owed();
    const recorded = vi.spyOn(h.ctx.events, 'record');
    h.transport.relayAnswer = () => Promise.reject(new Error('timeout'));
    await h.tick();
    h.transport.relayAnswer = NO;
    await h.tick();
    const relays = recorded.mock.calls
      .map(([, event]) => event as HubEvent)
      .flatMap((e) => (e.kind === 'relay' ? [[e.stage, e.session, e.message, e.thread]] : []));
    const about = [h.w, h.q.id, `thr-${h.t}`];
    // The second try's `sent` is the same hour's.
    expect(relays).toEqual([
      ['sent', ...about],
      ['not_forwarded', ...about],
    ]);
  });
});

describe('a hand-over that ends while its pointer is on the way', () => {
  it.each<[string, RelayAnswer | Error]>([
    ['forwarded', { forwarded: true, reason: 'forwarded' }],
    ['refused', NO],
    ['no answer', new Error('timeout')],
  ])('is withdrawn after that, and only then is its message delivered (%s)', async (_, a) => {
    const h = await inFlight();
    h.sessions.close('bob-agent', h.p);
    const other = h.ask(h.thread());
    await h.tick();
    expect(h.row(h.t).ended).toBe('gone');
    expect(h.transport.withdrawals).toEqual([]);
    expect(h.pushedTo(h.w)).toEqual([other.id]);
    await h.answer(a);
    expect(h.withdrawn()).toEqual([[h.q.id]]);
    expect(h.pushedTo(h.w)).toEqual([other.id, h.q.id]);
    expect(h.row(h.t)).toMatchObject({ ended: 'gone', withdraw: 0, pointer_at: null });
  });

  it('also when the window called it off itself', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.repo.refresh(h.row(t).due_at);
    const { promise, resolve } = Promise.withResolvers<RelayAnswer>();
    h.transport.relayAnswer = () => promise;
    await h.tick();
    const waits = h.reply(t);
    h.undo(t);
    await h.kicked();
    expect(h.row(t)).toMatchObject({ ended: 'refused', withdraw: 1 });
    expect(h.withdrawn()).toEqual([]);
    expect(h.waiting()).toEqual([waits.id]);
    resolve({ forwarded: true, reason: 'forwarded' });
    await h.kicked();
    expect(h.withdrawn()).toEqual([[q.id]]);
    expect(h.pushedTo(h.w)).toContain(waits.id);
  });

  it.each([
    ['refusal', NO],
    ['yes', { forwarded: true, reason: 'forwarded' }],
  ])('a late %s is about its own hand-over, not a newer one of the thread', async (_, a) => {
    const h = await inFlight();
    h.repo.close(h.row(h.t).id, 'refused', h.clock.now().toISOString());
    const next = h.ask(h.t);
    const newer = h.insert(h.t, next.id, 'hub');
    await h.answer(a);
    expect(h.row(h.t)).toMatchObject({ id: newer.id, ended: null, pointer_at: null });
    expect(h.withdrawn()).toEqual([[h.q.id]]);
  });
});
