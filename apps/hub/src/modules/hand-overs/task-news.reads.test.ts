import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { createWorkingHub, RETURN_MS } from '../../testing/hand-over-working';

describe('outside text', () => {
  it('an external message ends it and everything goes to the window in order', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const first = h.reply(t);
    await h.kicked();
    const outside = h.outside(t);
    const stop = h.owner(t);
    await h.kicked();
    expect(h.row(t).ended).toBe('external');
    expect(h.withdrawn().at(-1)).toEqual([first.id]);
    expect(h.pushedTo(h.w)).toEqual([first.id, outside.id, stop.id]);
    expect(h.peek(h.p).threads).toBe(0);
  });

  it("no window running: not in the session's inbox, and its read leaves it for the window", async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    h.sessions.close('bob-agent', h.w);
    const first = h.reply(t);
    const outside = h.outside(t);
    const last = h.reply(t);
    await h.after(MINUTE_MS, [h.p]);
    expect([h.peek(h.p).threads, h.inboxOf().threads]).toEqual([0, []]);
    h.read(h.p, t);
    expect(h.cursor(t)).toBe(h.place(first.id));
    const w = h.meshWindow('0.11.0');
    await h.kicked();
    expect(h.row(t).ended).toBe('external');
    expect(h.pushedTo(w)).toEqual([outside.id, last.id]);
  });

  it('behind more messages than one delivery takes: it still ends it, and all of them go', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const ids = Array.from({ length: 60 }, () => h.post(t, 'alice-agent', { system: true }).id);
    ids.push(h.post(t, 'hermes', { system: true, trust: 'external' }).id);
    await h.kicked();
    await h.outbox.flush();
    expect(h.row(t).ended).toBe('external');
    expect(h.pushedTo(h.w)).toEqual(ids);
  });
});

describe('reading marks read, as far as the session was shown', () => {
  it('a page that leaves something below it marks nothing', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const said = Array.from({ length: 4 }, () => h.reply(t));
    const before = h.cursor(t);
    h.read(h.p, t, 2);
    expect(h.cursor(t)).toBe(before);
    h.read(h.p, t, 4);
    expect(h.cursor(t)).toBe(h.place(said.at(-1)?.id ?? ''));
  });

  it('an inbox that shows only the newest marks nothing: the rest would be lost', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    for (let i = 0; i < 6; i += 1) h.reply(t);
    const before = h.cursor(t);
    expect(h.inboxOf().threads).toMatchObject([{ unread: 6 }]);
    expect([h.cursor(t), h.row(t).read_seq <= before]).toEqual([before, true]);
    h.read(h.p, t);
    expect(h.inboxOf().threads).toEqual([]);
  });

  it('a question the window had seen, and a long thread, keep no later read from counting', async () => {
    const h = createWorkingHub();
    const { id, t } = await h.task();
    const seen = h.reply(t);
    await h.outbox.flush();
    expect(h.cursor(t)).toBe(h.place(seen.id));
    h.handOver(t);
    h.act(h.p, id, 'accept');
    const last = h.reply(t);
    h.inboxOf();
    expect([h.cursor(t), h.row(t).read_seq]).toEqual([h.place(last.id), h.place(last.id)]);
    for (let i = 0; i < 195; i += 1)
      h.post(t, 'alice-agent', { system: true, to: ['carol-agent'] });
    const newest = h.post(t, 'alice-agent', { system: true });
    h.read(h.p, t, 5);
    expect(h.cursor(t)).toBe(h.place(newest.id));
  });

  it("the window's read and another session's mark nothing", async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    h.reply(t);
    const before = h.cursor(t);
    for (const session of [h.w, h.privateSession()]) {
      h.read(session, t);
      h.inbox(session);
    }
    expect(h.cursor(t)).toBe(before);
  });

  it('while the mesh is paused it marks nothing, and what was read then is not sent to the window', async () => {
    const h = createWorkingHub();
    const { t } = await h.begun();
    const word = h.reply(t);
    const before = h.cursor(t);
    h.control.pause('alice', null);
    h.read(h.p, t);
    expect(h.inboxOf()).toMatchObject({ paused: true, threads: [{ unread: 1 }] });
    expect(h.cursor(t)).toBe(before);
    h.control.resume('alice');
    await h.after(RETURN_MS);
    expect(h.pointed()).toEqual([]);
    h.say(h.p, t, { status: 'declined' });
    await h.after(MINUTE_MS);
    expect(h.row(t).ended).toBe('declined');
    expect(h.pushedTo(h.w)).not.toContain(word.id);
  });
});
