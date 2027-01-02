import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MINUTE_MS } from '@cosmicwave/common';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claimForward,
  forwardFile,
  forwardState,
  handedOverBefore,
  withdrawForwards,
  writeForward,
} from '../../../../../plugins/cmw/src/relay/forward-record';
import { createWorkingHub, RETURN_MS, type WorkingHub } from '../../testing/hand-over-working';

const NOT_NOW = { forwarded: false, reason: 'not allowed on this laptop', notNow: true } as const;
const NO = { forwarded: false, reason: 'not allowed on this laptop' };
/** What the window was asked, in order. */
function asked(h: WorkingHub) {
  const calls: Array<[string, string | undefined]> = [];
  h.transport.withdrawAnswer = async (ids) => calls.push(['withdraw', ids[0]]) > 0;
  h.transport.relayAnswer = async () => {
    calls.push(['relay', h.transport.relays.at(-1)?.relay.messageId]);
    return { forwarded: true, reason: 'forwarded' };
  };
  return calls;
}

describe('one pointer at a time', () => {
  it('three messages, one pointer; the next only after reading, and for the newest', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const first = h.reply(t);
    await h.kicked();
    for (let i = 0; i < 2; i += 1) {
      h.reply(t);
      await h.after(MINUTE_MS);
    }
    expect(h.pointed()).toEqual([[first.id, h.p]]);
    expect(h.row(t).pointer_seq).toBe(h.place(first.id));
    h.read(h.p, t);
    await h.after(MINUTE_MS);
    expect(h.pointed()).toHaveLength(1);
    h.control.pause('alice', null);
    h.reply(t);
    const last = h.reply(t);
    h.control.resume('alice');
    await h.kicked();
    expect(h.pointed()).toEqual([
      [first.id, h.p],
      [last.id, h.p],
    ]);
  });

  it('read by the own inbox before the window passed it on: the window drops it first', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const calls = asked(h);
    const first = h.reply(t);
    await h.kicked();
    h.inboxOf();
    const second = h.reply(t);
    await h.kicked();
    expect(calls.slice(-3)).toEqual([
      ['relay', first.id],
      ['withdraw', first.id],
      ['relay', second.id],
    ]);
  });

  it('a pointer the window cannot drop now: no other goes until the next tick', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    h.transport.withdrawAnswer = false;
    const word = h.reply(t);
    await h.kicked();
    await h.outbox.flush();
    expect([h.pointed(), h.withdrawn().length]).toEqual([[], 1]);
    h.transport.withdrawAnswer = true;
    await h.tick();
    expect(h.pointed()).toEqual([[word.id, h.p]]);
  });

  it('it ends while the window drops the last one: none goes, and the window gets the rest', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const { promise, resolve } = Promise.withResolvers<boolean>();
    h.transport.withdrawAnswer = () => promise;
    const word = h.reply(t);
    await h.kicked();
    h.sessions.take('bob-agent', h.w, t);
    await h.kicked();
    expect(h.pushedTo(h.w)).toEqual([]);
    resolve(true);
    await h.kicked();
    await h.kicked();
    expect(h.pointed()).toEqual([]);
    expect(h.pushedTo(h.w)).toEqual([word.id]);
  });
});

it('the mesh is paused while the window drops the last one: none goes until it resumes', async () => {
  const h = createWorkingHub();
  const { t } = await h.begun();
  h.transport.withdrawAnswer = async () => {
    h.control.pause('alice', null);
    return true;
  };
  const word = h.reply(t);
  await h.kicked();
  expect(h.pointed()).toEqual([]);
  h.transport.withdrawAnswer = true;
  h.control.resume('alice');
  await h.after(MINUTE_MS);
  expect(h.pointed()).toEqual([[word.id, h.p]]);
});

describe('a pointer that is not read', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  /** The window's own records: whether each pointer was new to it, and so was passed on. */
  const plugin = (h: WorkingHub) => {
    const dir = mkdtempSync(join(tmpdir(), 'cmw-records-'));
    dirs.push(dir);
    const hex = 'a'.repeat(32);
    const passed: string[] = [];
    h.transport.withdrawAnswer = async (ids) => withdrawForwards(dir, ids);
    h.transport.relayAnswer = async () => {
      const relay = h.transport.relays.at(-1)?.relay;
      if (!relay?.handOver) throw new Error('no pointer');
      const { from, threadId, messageId } = relay;
      const name = forwardFile(hex, messageId, true) ?? '';
      const known =
        handedOverBefore(dir, messageId) || forwardState(dir, name, Date.now()) !== null;
      if (!known) {
        const expires = Date.now() + RETURN_MS;
        writeForward(dir, hex, { from, threadId, messageId }, expires, relay.handOver);
        // Its guard lets the pointer go.
        if (claimForward(dir, name)) passed.push(messageId);
      }
      return { forwarded: true, reason: known ? 'already forwarded' : 'forwarded' };
    };
    return passed;
  };

  it("goes again after returnMinutes: withdrawn, then sent, and the plugin's record takes it", async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const passed = plugin(h);
    const word = h.reply(t);
    await h.kicked();
    await h.after(RETURN_MS - 1);
    expect(passed).toEqual([word.id]);
    const before = h.withdrawn().length;
    await h.after(1);
    expect(passed).toEqual([word.id, word.id]);
    expect(h.withdrawn().slice(before)).toEqual([[word.id]]);
    await h.after(RETURN_MS);
    expect(passed).toHaveLength(3);
    expect(h.row(t).ended).toBeNull();
    h.read(h.p, t);
    await h.after(RETURN_MS);
    expect(passed).toHaveLength(3);
  });

  it('an answer that got lost: it is asked again as it is, and passed on once', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const passed = plugin(h);
    const real = h.transport.relayAnswer as () => Promise<never>;
    let lost = true;
    h.transport.relayAnswer = async () => {
      const answer = await real();
      if (!lost) return answer;
      lost = false;
      throw new Error('timeout');
    };
    const word = h.reply(t);
    await h.kicked();
    await h.outbox.flush();
    expect(h.pointed()).toHaveLength(1);
    await h.tick();
    expect(h.pointed()).toHaveLength(2);
    expect(passed).toEqual([word.id]);
  });
});

describe('what the window answers', () => {
  it('notNow: the row stays, the next tick tries, and it goes once it can', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    h.transport.relayAnswer = NOT_NOW;
    h.reply(t);
    await h.kicked();
    for (let i = 0; i < 3; i += 1) await h.outbox.flush();
    expect(h.pointed()).toHaveLength(1);
    await h.after(MINUTE_MS);
    expect(h.pointed()).toHaveLength(2);
    expect(h.row(t)).toMatchObject({ ended: null, pointer_at: null });
    const newest = h.reply(t);
    h.transport.relayAnswer = { forwarded: true, reason: 'forwarded' };
    await h.after(MINUTE_MS);
    expect(h.pointed().at(-1)).toEqual([newest.id, h.p]);
    expect(h.row(t).pointer_at).not.toBeNull();
    await h.after(MINUTE_MS);
    expect(h.pointed()).toHaveLength(3);
  });

  it('any other refusal ends the row, and the window gets what waits', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    h.transport.relayAnswer = NO;
    const word = h.reply(t);
    await h.kicked();
    await h.kicked();
    expect(h.row(t).ended).toBe('refused');
    expect(h.pushedTo(h.w)).toContain(word.id);
    expect(h.withdrawn().at(-1)).toEqual([word.id]);
  });

  it('notNow for a task that is only offered ends it, as any refusal', async () => {
    const h = createWorkingHub();
    const { t } = await h.offered();
    h.transport.relayAnswer = NOT_NOW;
    h.repo.setPointer(h.row(t).id, null);
    await h.tick();
    expect(h.row(t).ended).toBe('refused');
  });
});

describe('who it says answered', () => {
  const from = async (serviceId: string) => {
    const h = createWorkingHub({ hub: { serviceId } });
    const { id } = await h.inReview();
    h.review(id, 'approve');
    await h.kicked();
    return h.transport.relays.map((r) => r.relay.from);
  };

  it("the hub, for its own notice; who made the task, where no pointer can carry the hub's id", async () => {
    expect(await from('hub')).toEqual(['hub']);
    expect(await from('Mesh Hub')).toEqual(['alice-agent']);
  });
});

describe('a hub restart and a pause in the middle', () => {
  it('no pointer twice, none lost', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const first = h.reply(t);
    await h.kicked();
    h.control.pause('alice', null);
    const second = h.reply(t);
    await h.after(2 * RETURN_MS);
    h.control.resume('alice');
    await h.after(MINUTE_MS);
    expect(h.pointed()).toEqual([[first.id, h.p]]);

    const next = await h.restart(RETURN_MS, h.loaded);
    for (const id of [h.w, h.p]) next.sessions.touch('bob-agent', id);
    await h.tick(next);
    expect(next.transport.relays).toEqual([]);
    expect(h.waiting()).toEqual([first.id, second.id]);
    next.messaging.post({ threadId: t, senderId: 'alice-agent', kind: 'reply', body: 'third' });
    await h.kicked();
    expect(next.transport.relays).toEqual([]);
    h.clock.advance(RETURN_MS);
    for (const id of [h.w, h.p]) next.sessions.touch('bob-agent', id);
    await h.tick(next);
    expect(next.transport.relays).toHaveLength(1);
  });

  it('an offer that was cancelled owes no pointer after either', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.task();
    h.handOver(t);
    h.byOther(h.alice, id, 'cancel');
    h.control.pause('alice', null);
    await h.after(MINUTE_MS);
    h.control.resume('alice');
    await h.after(MINUTE_MS);
    const next = await h.restart(0, h.loaded);
    await h.tick(next);
    expect(h.row(t).ended).toBeNull();
    expect([h.pointed(), next.transport.relays]).toEqual([[], []]);
  });
});
