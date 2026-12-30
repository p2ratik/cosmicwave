import type { HandOverEnding, HubEvent } from '@cosmicwave/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

const setup = () => {
  const h = createHandOverDispatch();
  const record = vi.spyOn(h.ctx.events, 'record');
  /** The endings the timeline got. */
  const endings = () =>
    record.mock.calls
      .map(([, event]) => event as HubEvent)
      .flatMap((e) => (e.kind === 'hand_over' && e.phase !== 'passed' ? [e] : []));
  return { ...h, endings };
};

describe('a word of the session a thread is handed to', () => {
  it('answers it: the row closes with that word, and what the session had read is read', async () => {
    const h = setup();
    const { t, q } = await h.handed();
    const second = h.ask(t);
    h.read(h.p, t);
    const third = h.ask(t);
    const { messageId } = h.say(h.p, t);
    expect(h.row(t)).toMatchObject({
      ended: 'answered',
      ended_at: h.clock.now().toISOString(),
      answer_seq: h.place(messageId),
      stopped: 0,
      withdraw: 1,
    });
    expect(h.cursor(t)).toBe(h.place(second.id));
    expect(h.endings()).toMatchObject([
      { thread: `thr-${t}`, message: q.id, session: h.p, by: 'window', phase: 'answered' },
    ]);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id, third.id]);
    expect(h.waiting()).toEqual([]);
  });

  it('a question of its own closes it too, whatever status it carries', async () => {
    const h = setup();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t, { kind: 'ask', status: 'working' });
    expect(h.row(t).ended).toBe('answered');
  });

  it('the question, then another, then declined: the window gets the second', async () => {
    const h = setup();
    const { t, q } = await h.handed();
    const second = h.ask(t);
    h.read(h.p, t);
    const { messageId } = h.say(h.p, t, { status: 'declined' });
    expect(h.row(t)).toMatchObject({ ended: 'declined', answer_seq: h.place(messageId) });
    expect(h.cursor(t)).toBe(h.place(q.id));
    expect(h.endings().map((e) => e.phase)).toEqual(['declined']);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id, second.id]);
  });

  it('declined on what the hub passed on: the window gets that question itself', async () => {
    const h = setup();
    const t = h.thread();
    const q = h.ask(t);
    h.insert(t, q.id, 'hub');
    h.read(h.p, t);
    h.say(h.p, t, { status: 'declined' });
    expect([h.row(t).ended, h.cursor(t)]).toEqual(['declined', 0]);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id]);
  });

  it('a progress report or an escalation is no answer, whoever of this agent writes it', async () => {
    const h = setup();
    const { t, q } = await h.handed();
    h.read(h.p, t);
    for (const session of [h.p, h.w, h.privateSession()]) {
      h.say(session, t, { status: 'working' });
      h.say(session, t, { status: 'info' });
      h.escalate(session, t);
    }
    expect(h.row(t)).toMatchObject({ ended: null, answer_seq: null, stopped: 0 });
    expect(h.cursor(t)).toBe(h.place(q.id));
    expect(h.endings()).toEqual([]);
  });

  it('a late word on the last question does not close the next', async () => {
    const h = setup();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t);
    const next = h.ask(t);
    await h.outbox.flush();
    h.handOver(t);
    h.say(h.p, t);
    expect(h.row(t)).toMatchObject({ ended: null, answer_seq: null, stopped: 0 });
    h.read(h.p, t);
    h.say(h.p, t);
    expect(h.row(t).ended).toBe('answered');
    expect(h.cursor(t)).toBeGreaterThanOrEqual(h.place(next.id));
  });

  it('a word after its answer changes nothing', async () => {
    const h = setup();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t);
    const before = h.row(t);
    h.say(h.p, t);
    expect(h.row(t)).toEqual(before);
    expect(h.endings()).toHaveLength(1);
  });
});

describe('a word of another session of the agent', () => {
  it('of the window: it ends the hand-over, and what waited for the session reaches the window', async () => {
    const h = setup();
    const { t, q } = await h.handed();
    const waited = [h.ask(t), h.reply(t)];
    h.read(h.p, t);
    h.read(h.w, t);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id]);
    const { messageId } = h.say(h.w, t);
    expect(h.row(t)).toMatchObject({
      ended: 'window',
      answer_seq: h.place(messageId),
      stopped: 1,
      withdraw: 1,
    });
    expect(h.cursor(t)).toBe(h.place(q.id));
    expect(h.endings().map((e) => e.phase)).toEqual(['window']);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id, ...waited.map((m) => m.id)]);
    expect(h.waiting()).toEqual([]);
  });

  it('of another private session: the same, and that session owns nothing', async () => {
    const h = setup();
    const { t, q } = await h.handed();
    const waited = h.ask(t);
    h.sessions.close('bob-agent', h.w);
    const w = h.meshWindow('0.10.0');
    const { notes } = h.say(h.privateSession(), t);
    expect(h.row(t)).toMatchObject({ ended: 'window', stopped: 1 });
    expect([h.sessions.ownerOf(t, 'bob-agent'), notes, h.cursor(t)]).toEqual([
      null,
      [],
      h.place(q.id),
    ]);
    await h.outbox.flush();
    expect(h.pushedTo(w)).toEqual([waited.id]);
  });

  it('after the answer, it stops what would follow to the session', async () => {
    const h = setup();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t);
    const answered = h.row(t);
    h.say(h.w, t);
    expect(h.row(t)).toEqual({ ...answered, stopped: 1 });
    expect(h.endings()).toHaveLength(1);
  });

  it('in a thread that was never handed over writes nothing', async () => {
    const h = setup();
    const [t, other] = [h.thread(), (await h.handed()).t];
    h.ask(t);
    h.say(h.w, t);
    expect(h.repo.of('bob-agent', t)).toEqual([]);
    expect(h.row(other)).toMatchObject({ ended: null, stopped: 0 });
  });
});

describe('a word of the session after its hand-over ended without its answer', () => {
  it.each<HandOverEnding>(['returned', 'gone', 'refused', 'owner', 'external', 'level'])(
    '%s: its place is noted on that row, once, and nothing else there changes',
    async (ended) => {
      const h = setup();
      const { t, q, row } = await h.handed();
      h.read(h.p, t);
      h.repo.close(row.id, ended, h.clock.now().toISOString());
      const closed = h.row(t);
      h.say(h.p, t, { status: 'info' });
      h.escalate(h.p, t);
      expect(h.row(t)).toEqual(closed);
      h.clock.advance(1000);
      const { messageId } = h.say(h.p, t);
      h.say(h.p, t);
      expect(h.row(t)).toEqual({ ...closed, answer_seq: h.place(messageId) });
      expect([h.cursor(t), h.endings()]).toEqual([h.place(q.id), []]);
    },
  );

  it.each<HandOverEnding>(['taken', 'window', 'over'])('%s: nothing is noted', async (ended) => {
    const h = setup();
    const { t, row } = await h.handed();
    h.read(h.p, t);
    h.repo.close(row.id, ended, h.clock.now().toISOString(), ended === 'window' ? row.id : null);
    const closed = h.row(t);
    h.say(h.p, t);
    expect(h.row(t)).toEqual(closed);
  });

  it('does not end the hand-over of a newer question to another session', async () => {
    const h = setup();
    const { t, row } = await h.handed();
    h.read(h.p, t);
    h.repo.close(row.id, 'returned', h.clock.now().toISOString());
    h.ask(t);
    await h.outbox.flush();
    const other = h.privateSession();
    h.handOver(t, other);
    const { messageId } = h.say(h.p, t);
    const [first, second] = h.repo.of('bob-agent', t);
    expect(first).toMatchObject({ ended: 'returned', answer_seq: h.place(messageId) });
    expect(second).toMatchObject({ session_id: other, ended: null, stopped: 1 });
    h.read(other, t);
    h.say(other, t);
    expect(h.row(t).ended).toBe('answered');
  });

  it('is not a word added after it answered the next question', async () => {
    const h = setup();
    const { t, row } = await h.handed();
    h.repo.close(row.id, 'returned', h.clock.now().toISOString());
    h.ask(t);
    await h.outbox.flush();
    h.handOver(t);
    h.read(h.p, t);
    h.say(h.p, t);
    const before = h.repo.of('bob-agent', t);
    expect(before.map((r) => r.ended)).toEqual(['returned', 'answered']);
    h.say(h.p, t);
    expect(h.repo.of('bob-agent', t)).toEqual(before);
  });

  it('counts for the newest question it had read', async () => {
    const h = setup();
    const { t, row } = await h.handed();
    h.read(h.p, t);
    h.repo.close(row.id, 'returned', h.clock.now().toISOString());
    h.ask(t);
    await h.outbox.flush();
    h.repo.close(h.handOver(t).id, 'returned', h.clock.now().toISOString());
    const { messageId } = h.say(h.p, t);
    expect(h.repo.of('bob-agent', t).map((r) => r.answer_seq)).toEqual([h.place(messageId), null]);
  });
});

describe('through the router', () => {
  let h: HandOverHub | null = null;
  afterEach(() => h?.hub.stop());
  const setupHub = async () => {
    h = await createHandOverHub();
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await h.call('thread.get', { threadId: `thr-${t}` }, { session: h.p });
    const answer = { kind: 'reply', body: 'here it is', threadId: `thr-${t}` };
    return { h, t, answer };
  };

  it("the session's reply closes the row", async () => {
    const { h, answer } = await setupHub();
    await h.call('message.send', answer, { session: h.p });
    expect(h.rows()).toMatchObject([{ ended: 'answered' }]);
    expect(h.events().map((e) => e.kind === 'hand_over' && e.phase)).toEqual([
      'passed',
      'answered',
    ]);
  });

  it('the reply and what it does to the row are stored together, or not at all', async () => {
    const { h, t, answer } = await setupHub();
    vi.spyOn(h.messaging, 'markRead').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(h.call('message.send', answer, { session: h.p })).rejects.toThrow('disk full');
    expect(h.rows()).toMatchObject([{ ended: null, answer_seq: null }]);
    expect(h.messaging.said(t, 'bob-agent').filter((m) => m.mine)).toEqual([]);
    expect(h.events()).toHaveLength(1);
  });

  it('the word of a human relayed by the bridge is not one of the agent', async () => {
    const { h, answer } = await setupHub();
    await h.call('message.send', answer, { caller: 'discord-bridge', actAs: 'bob', session: null });
    expect(h.rows()).toMatchObject([{ ended: null, stopped: 0 }]);
  });
});
