import { SessionAck, type SessionRelay } from '@cosmicwave/protocol';
import { describe, expect, it, vi } from 'vitest';
import { harness, message, status } from './session-inbox.fixture';

const ID = 'msg-01JC9Z8Q4W6Y7X5V3T2R1P0N9M';
const RELAY: SessionRelay = {
  type: 'relay',
  threadId: 'thr-12',
  messageId: ID,
  from: 'alice-agent',
  forSession: 's-bbbbbbbbbbbb',
};

describe('a relay on the session subject', () => {
  it('hands a relay to onRelay and acks its answer, sharing nothing with deliveries', async () => {
    const onRelay = vi.fn(async () => ({ forwarded: true, reason: 'forwarded' }));
    const h = harness(undefined, { onRelay });
    await h.send({ type: 'deliver', messages: [status('s1', 'thr-3')] }).acked;
    const buffered = h.fyi.take();
    h.fyi.putBack(buffered);

    const ack = await h.send(RELAY).acked;
    expect(ack).toEqual({ delivered: [], forwarded: true, reason: 'forwarded' });
    expect(onRelay).toHaveBeenCalledExactlyOnceWith(RELAY);
    expect(h.pushed).toEqual([]);
    expect(h.fyi.take()).toEqual(buffered);
    expect(h.reported).toEqual([[]]);

    // The relay's message id is not remembered: the same id delivered later is still pushed.
    const later = await h.send({ type: 'deliver', messages: [message(ID, 'thr-12')] }).acked;
    expect(later.delivered).toEqual([ID]);
    expect(h.pushed.map((e) => e.meta.thread_id)).toEqual(['thr-12']);
  });
});

it("the ack carries the window's `notNow`, and the hub can read it", async () => {
  const answer = { forwarded: false, reason: 'not allowed on this laptop', notNow: true as const };
  const ack = await harness(undefined, { onRelay: async () => answer }).send(RELAY).acked;
  expect(ack).toEqual({ delivered: [], ...answer });
  expect(SessionAck.parse(ack)).toEqual(ack);
});

describe('a withdrawal on the session subject', () => {
  const WITHDRAW = { type: 'withdraw', messageIds: [ID] };

  it.each([true, false])('is answered as onWithdraw says: %s', async (withdrawn) => {
    const onWithdraw = vi.fn(() => withdrawn);
    const h = harness(undefined, { onWithdraw });
    expect(await h.send(WITHDRAW).acked).toEqual({ delivered: [], withdrawn });
    expect(onWithdraw).toHaveBeenCalledExactlyOnceWith([ID]);
    expect(h.pushed).toEqual([]);
    expect(h.reported).toEqual([]);
  });

  // The hub takes a window that stays silent for gone, and delivers nothing to it.
  it('is answered "not done" when onWithdraw throws, and deliveries go on', async () => {
    const onWithdraw = () => {
      throw Object.assign(new Error('EIO: C:\\data\\hand-MARK'), { code: 'EIO' });
    };
    const h = harness(undefined, { onWithdraw });
    expect(await h.send(WITHDRAW).acked).toEqual({ delivered: [], withdrawn: false });
    expect(JSON.stringify([h.warn.mock.calls, h.error.mock.calls])).toContain('EIO');
    expect(JSON.stringify([h.warn.mock.calls, h.error.mock.calls])).not.toContain('MARK');
    const later = await h.send({ type: 'deliver', messages: [message(ID, 'thr-12')] }).acked;
    expect(later.delivered).toEqual([ID]);
  });
});
