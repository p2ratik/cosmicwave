import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

describe('a word of the session a thread is handed to', () => {
  it('answers it: the row closes with that word, and what the session had read is read', async () => {
    const h = createHandOverDispatch();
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
    // What it had not read follows to it.
    expect(h.pushedTo(h.w)).toEqual([q.id]);
    expect(h.waiting()).toEqual([third.id]);
    expect(h.pointed()).toEqual([[third.id, h.p]]);
  });

  it('a question of its own closes it too, whatever status it carries', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t, { kind: 'ask', status: 'working' });
    expect(h.row(t).ended).toBe('answered');
  });

  it('the question, then another, then declined: the window gets the second', async () => {
    const h = createHandOverDispatch();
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
    const h = createHandOverDispatch();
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
    const h = createHandOverDispatch();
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
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t);
    const next = h.ask(t);
    await h.outbox.flush();
    h.say(h.p, t);
    expect(h.row(t)).toMatchObject({
      message_seq: h.place(next.id),
      ended: null,
      answer_seq: null,
      stopped: 0,
    });
    h.read(h.p, t);
    h.say(h.p, t);
    expect(h.row(t).ended).toBe('answered');
    expect(h.cursor(t)).toBeGreaterThanOrEqual(h.place(next.id));
  });

  it('a word after its answer changes nothing', async () => {
    const h = createHandOverDispatch();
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
    const h = createHandOverDispatch();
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

  it('of an activated session that is not the window: it ends the hand-over too', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    const waited = h.ask(t);
    const { messageId } = h.say(h.active(), t);
    expect(h.row(t)).toMatchObject({
      ended: 'window',
      answer_seq: h.place(messageId),
      stopped: 1,
      withdraw: 1,
    });
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([q.id, waited.id]);
  });

  it('of a private session: the hand-over goes on, only nothing follows it', async () => {
    const h = createHandOverDispatch();
    const { t, q, row } = await h.handed();
    const waited = h.ask(t);
    const { notes } = h.say(h.privateSession(), t);
    expect(h.row(t)).toEqual({ ...row, stopped: 1 });
    expect([notes, h.endings()]).toEqual([[], []]);
    await h.outbox.flush();
    expect(h.waiting()).toEqual([waited.id]);
    expect(h.pushedTo(h.w)).toEqual([q.id]);
  });

  it.each(['an afterthought to its answer', 'its late first answer'])(
    'of the private session that had the last question, %s: the next one still waits for its own',
    async (what) => {
      const h = createHandOverDispatch();
      const { t, row } = await h.handed();
      h.read(h.p, t);
      if (what === 'its late first answer') {
        h.repo.close(row.id, 'returned', h.clock.now().toISOString());
      } else h.say(h.p, t);
      // Else the next one would follow to `p`, and the window could give it to nobody.
      h.repo.stop('bob-agent', t);
      h.clock.advance(1000);
      const next = h.ask(t);
      await h.outbox.flush();
      const other = h.privateSession();
      const made = h.handOver(t, other);
      h.say(h.p, t);
      expect(h.row(t)).toEqual({ ...made, stopped: 1 });
      expect(h.open(t)).toEqual([next.id]);
      h.read(other, t);
      const { messageId } = h.say(other, t);
      expect(h.row(t)).toMatchObject({ ended: 'answered', answer_seq: h.place(messageId) });
      expect(h.open(t)).toEqual([]);
    },
  );

  it('after the answer, it stops what would follow to the session', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.read(h.p, t);
    h.say(h.p, t);
    const answered = h.row(t);
    h.say(h.w, t);
    expect(h.row(t)).toEqual({ ...answered, stopped: 1 });
    expect(h.endings()).toHaveLength(1);
  });

  it('in a thread that was never handed over writes nothing', async () => {
    const h = createHandOverDispatch();
    const [t, other] = [h.thread(), (await h.handed()).t];
    h.ask(t);
    h.say(h.w, t);
    expect(h.repo.of('bob-agent', t)).toEqual([]);
    expect(h.row(other)).toMatchObject({ ended: null, stopped: 0 });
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
