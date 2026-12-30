import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

type Harness = ReturnType<typeof createHandOverDispatch>;
const owner = (h: Harness, t: number) => h.sessions.ownerOf(t, 'bob-agent');

describe('who owns a thread that was handed over', () => {
  it.each(['open', 'ended'])(
    'a private session that replies or escalates after the window restarted owns nothing, the row %s',
    async (state) => {
      const h = createHandOverDispatch();
      const { t, row } = await h.handed();
      if (state === 'ended') h.repo.close(row.id, 'returned', h.clock.now().toISOString());
      h.sessions.close('bob-agent', h.w);
      expect(owner(h, t)).toBeNull();
      h.read(h.p, t);
      for (const session of [h.p, h.privateSession()]) {
        h.escalate(session, t);
        expect(owner(h, t)).toBeNull();
        h.say(session, t);
        expect(owner(h, t)).toBeNull();
      }
    },
  );

  it('a private session that posts there is not told to take it from the window', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.read(h.p, t);
    expect([h.say(h.p, t).notes, h.escalate(h.p, t).notes]).toEqual([[], []]);
    expect(owner(h, t)).toBe(h.w);
  });

  it('the window that posts there owns it as ever', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.sessions.close('bob-agent', h.w);
    const w = h.meshWindow('0.10.0');
    h.say(w, t);
    expect(owner(h, t)).toBe(w);
  });
});

describe('a question under a thread a private session owns', () => {
  /** `p` owns the parent; the window got the question while `p` was away. */
  const setup = async () => {
    const h = createHandOverDispatch();
    const parent = h.thread();
    h.sessions.take('bob-agent', h.p, parent);
    const t = h.messaging.createThread({
      kind: 'conversation',
      subject: 'the same topic',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId: parent,
    }).id;
    h.sessions.unreachable(h.p);
    h.ask(t);
    await h.outbox.flush();
    h.sessions.touch('bob-agent', h.p);
    const pointed = () =>
      h.transport.relays
        .filter((r) => r.relay.threadId === `thr-${t}`)
        .map((r) => [r.relay.messageId, r.relay.forSession]);
    return { h, t, pointed };
  };

  it.each(['that session', 'another one'])(
    'once handed to %s, the next ones reach the one that owns the parent, and nobody twice',
    async (to) => {
      const { h, t, pointed } = await setup();
      const answerer = to === 'that session' ? h.p : h.privateSession();
      h.handOver(t, answerer);
      h.read(answerer, t);
      h.say(answerer, t);
      h.sessions.close('bob-agent', h.w);
      expect(owner(h, t)).toBeNull();
      const w = h.meshWindow('0.10.0');

      const second = h.reply(t);
      await h.kicked();
      expect(pointed()).toEqual([[second.id, h.p]]);
      h.read(h.p, t);
      h.say(h.p, t);
      expect(owner(h, t)).toBe(h.p);
      h.read(h.p, t);
      await h.outbox.flush();
      expect([h.cursor(t) >= h.place(second.id), h.waiting()]).toEqual([true, []]);

      const third = h.reply(t);
      await h.kicked();
      expect(pointed()).toEqual([
        [second.id, h.p],
        [third.id, h.p],
      ]);
      h.read(h.p, t);
      h.say(h.p, t);
      h.sessions.close('bob-agent', h.p);
      await h.kicked();
      expect(h.pushedTo(w)).toEqual([]);
      expect(h.waiting()).toEqual([]);
    },
  );

  it('is not claimed while it is handed over, nor from the window that owns it', async () => {
    const { h, t } = await setup();
    const other = h.privateSession();
    h.handOver(t, other);
    expect(h.say(h.p, t).notes).toEqual([]);
    expect(owner(h, t)).toBe(h.w);
    h.sessions.close('bob-agent', h.w);
    h.say(h.p, t);
    expect(owner(h, t)).toBeNull();
    expect(h.row(t)).toMatchObject({ session_id: other, ended: null });
    h.read(other, t);
    h.say(other, t);
    expect(owner(h, t)).toBeNull();
  });

  it('comes back to that session once the one it was handed to closes, and so do the next ones', async () => {
    const { h, t, pointed } = await setup();
    const other = h.privateSession();
    h.handOver(t, other);
    h.sessions.close('bob-agent', h.w);
    const w = h.meshWindow('0.10.0');
    h.sessions.close('bob-agent', other);
    const second = h.reply(t);
    await h.kicked();
    h.read(h.p, t);
    h.say(h.p, t);
    expect(owner(h, t)).toBe(h.p);
    // Reading again as the owner marks what it answered as read, and the next one points anew.
    h.read(h.p, t);
    const third = h.reply(t);
    await h.kicked();
    expect(pointed()).toEqual([
      [second.id, h.p],
      [third.id, h.p],
    ]);
    expect(h.pushedTo(w)).toEqual([]);
  });

  it("is still the window's after the answer: its session is not told to take it", async () => {
    const { h, t } = await setup();
    const other = h.privateSession();
    h.handOver(t, other);
    h.read(other, t);
    h.say(other, t);
    expect(h.say(h.p, t).notes).toEqual([]);
    expect(owner(h, t)).toBe(h.w);
  });

  it('is not claimed by a session that does not own the parent', async () => {
    const { h, t } = await setup();
    h.handOver(t);
    h.read(h.p, t);
    h.say(h.p, t);
    h.sessions.close('bob-agent', h.w);
    h.say(h.privateSession(), t);
    expect(owner(h, t)).toBeNull();
  });
});

describe('take', () => {
  it('moves the thread, closes the row and stops follow-ups', async () => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    const waited = h.ask(t);
    await h.outbox.flush();
    h.sessions.take('bob-agent', h.p, t);
    expect(owner(h, t)).toBe(h.p);
    expect(h.row(t)).toMatchObject({ ended: 'taken', answer_seq: null, stopped: 1, withdraw: 1 });
    expect(h.cursor(t)).toBe(h.place(q.id));
    expect(h.waiting()).toEqual([waited.id]);
  });

  it('does so also after the window took it back, and that ending stays', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    h.say(h.w, t);
    h.sessions.take('bob-agent', h.p, t);
    expect(owner(h, t)).toBe(h.p);
    expect(h.row(t)).toMatchObject({ ended: 'window', stopped: 1 });
  });

  it('stops follow-ups after an answer, and touches no other thread', async () => {
    const h = createHandOverDispatch();
    const [{ t }, other] = [await h.handed(), await h.handed()];
    h.read(h.p, t);
    h.say(h.p, t);
    h.sessions.take('bob-agent', h.p, t);
    expect(h.row(t)).toMatchObject({ ended: 'answered', stopped: 1 });
    expect(h.row(other.t)).toEqual(other.row);
  });
});

describe('what waited goes at once, not with the next message', () => {
  it.each<[string, (h: Harness, t: number) => void]>([
    ['an answer', (h, t) => h.say(h.p, t)],
    ["the window's word", (h, t) => h.say(h.w, t)],
    ['a take by the window', (h, t) => h.sessions.take('bob-agent', h.w, t)],
    ['an undo', (h, t) => h.undo(t)],
  ])('after %s', async (_what, end) => {
    const h = createHandOverDispatch();
    const { t, q } = await h.handed();
    h.read(h.p, t);
    const waited = h.ask(t);
    await h.kicked();
    expect(h.pushedTo(h.w)).toEqual([q.id]);
    end(h, t);
    await h.kicked();
    expect(h.pushedTo(h.w)).toEqual([q.id, waited.id]);
  });
});

describe("the owner's decision about a thread whose private asker closed", () => {
  /** Two threads whose private session closed; the window got a question in each. */
  const setup = async () => {
    const h = createHandOverDispatch();
    const [gone, t, other] = [h.privateSession(), h.thread(), h.thread()];
    for (const id of [t, other]) h.sessions.take('bob-agent', gone, id);
    h.sessions.close('bob-agent', gone);
    const [q] = [h.ask(t), h.ask(other)];
    await h.outbox.flush();
    const pinged = () => {
      h.clock.advance(15 * MINUTE_MS);
      h.orphans.tick(h.clock.now());
      return h.ctx.db
        .all<{ t: number }>("SELECT thread_id AS t FROM messages WHERE kind = 'escalation'")
        .map((r) => r.t);
    };
    return { h, t, other, q, pinged };
  };

  it('is asked for in both when nobody does anything', async () => {
    const { t, other, pinged } = await setup();
    expect(pinged()).toEqual([t, other]);
  });

  it('is not asked for where the window handed the thread over', async () => {
    const { h, t, other, pinged } = await setup();
    h.handOver(t);
    expect(pinged()).toEqual([other]);
  });

  it('is not asked for once the session answered', async () => {
    const { h, t, other, q, pinged } = await setup();
    h.insert(t, q.id, 'hub');
    h.read(h.p, t);
    h.say(h.p, t);
    expect(owner(h, t)).toBeNull();
    expect(pinged()).toEqual([other]);
  });

  it('is still asked for when the session declined what the hub passed on', async () => {
    const { h, t, other, q, pinged } = await setup();
    h.insert(t, q.id, 'hub');
    h.read(h.p, t);
    h.say(h.p, t, { status: 'declined' });
    expect(pinged()).toEqual([t, other]);
  });
});
