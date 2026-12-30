import { MINUTE_MS } from '@cosmicwave/common';
import { afterEach, describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

type Harness = ReturnType<typeof createHandOverDispatch>;

/** Whether the session's read of the thread says that it should only answer there. */
const marked = (h: Harness, t: number, session = h.p, limit?: number) =>
  h.read(session, t, limit).answerOnly;
const handed = async () => {
  const h = createHandOverDispatch();
  const { t } = await h.handed();
  return { ...h, t };
};
const beat = (h: Harness) => {
  for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
};
/** The session did not answer in time. */
const runOut = async (h: Harness) => {
  h.clock.advance(30 * MINUTE_MS);
  beat(h);
  await h.tick();
};

describe('a thread handed to the session', () => {
  it('carries the mark from the first read, whatever the page shows, and while paused', async () => {
    const h = await handed();
    expect(marked(h, h.t)).toBe(true);
    expect(marked(h, h.t)).toBe(true);
    // The hub's own line comes after the question.
    expect(marked(h, h.t, h.p, 1)).toBe(true);
    h.control.pause('alice', null);
    expect(marked(h, h.t)).toBe(true);
  });

  it('a pointer read after 30 minutes still carries it, until the window has answered', async () => {
    const h = await handed();
    await runOut(h);
    expect(h.row(h.t).ended).toBe('returned');
    expect(marked(h, h.t)).toBe(true);
    h.say(h.w, h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it.each(['answered', 'declined'] as const)(
    'everything %s and the row closed: not sent',
    async (ended) => {
      const h = await handed();
      h.read(h.p, h.t);
      h.say(h.p, h.t, { status: 'working' });
      expect(marked(h, h.t)).toBe(true);
      h.say(h.p, h.t, ended === 'declined' ? { status: ended } : {});
      expect(h.row(h.t).ended).toBe(ended);
      expect(marked(h, h.t)).toBeUndefined();
    },
  );

  it('an afterthought written before reading the next question does not take it away', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.answered();
    h.reply(t);
    await h.outbox.flush();
    h.say(h.p, t);
    expect(marked(h, t)).toBe(true);
    await runOut(h);
    expect(marked(h, t)).toBe(true);
  });

  it('a follow-up it declined keeps the mark until somebody answers it', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.answered();
    h.reply(t);
    await h.outbox.flush();
    h.read(h.p, t);
    h.say(h.p, t, { status: 'declined' });
    expect(marked(h, t)).toBe(true);
    h.say(h.p, t);
    expect(marked(h, t)).toBeUndefined();
  });

  it('a question that came after its own goes on carrying it, until a second word', async () => {
    const h = await handed();
    h.read(h.p, h.t);
    await runOut(h);
    h.reply(h.t);
    // Late, this answers only the question it was given.
    h.say(h.p, h.t);
    expect(marked(h, h.t)).toBe(true);
    h.say(h.p, h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it('closing the thread does not take it away: whoever wrote the words can close it', async () => {
    const h = await handed();
    h.messaging.closeThread(h.t, 'alice-agent');
    await h.tick();
    expect(h.row(h.t).ended).toBe('over');
    expect(marked(h, h.t)).toBe(true);
    expect(() => h.say(h.p, h.t)).toThrow('is closed');
    h.sessions.take('bob-agent', h.p, h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it('after take it is gone, also for what comes next', async () => {
    const h = await handed();
    h.sessions.take('bob-agent', h.p, h.t);
    expect(marked(h, h.t)).toBeUndefined();
    h.ask(h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it('taken by another session: it stays while nobody has answered', async () => {
    const h = await handed();
    h.sessions.take('bob-agent', h.w, h.t);
    expect(marked(h, h.t)).toBe(true);
    h.say(h.w, h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it('the window and an activated session never get it, nor one it was not handed to', async () => {
    const h = await handed();
    expect(marked(h, h.t, h.w)).toBeUndefined();
    expect(marked(h, h.t, h.privateSession())).toBeUndefined();
    h.sessions.activate('bob-agent', h.p, 'web client');
    expect(marked(h, h.t)).toBeUndefined();
    // Private again: nobody has answered yet.
    h.sessions.deactivate('bob-agent', h.p);
    expect(marked(h, h.t)).toBe(true);
  });
});

describe('whose words wait', () => {
  /** The session answered its question, and the hand-over is closed. */
  const answered = async () => {
    const h = createHandOverDispatch();
    return { ...h, ...(await h.answered()) };
  };

  it("only the owner's: not sent; one teammate's line among them sets it", async () => {
    const h = await answered();
    h.owner(h.t);
    expect(marked(h, h.t)).toBeUndefined();
    h.reply(h.t);
    h.owner(h.t);
    expect(marked(h, h.t)).toBe(true);
  });

  it("the owner's word handed over is still the owner's", async () => {
    const h = await answered();
    h.owner(h.t);
    await h.outbox.flush();
    h.handOver(h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it('a decision is known by the mark it was stored with, not by who owns the agent now', async () => {
    const h = await answered();
    const { id } = h.owner(h.t);
    h.ctx.db.run("UPDATE messages SET refs = '{}' WHERE id = $id", { id });
    expect(marked(h, h.t)).toBe(true);
  });

  it("a human who doesn't own the agent sets it", async () => {
    const h = await answered();
    h.post(h.t, 'alice');
    expect(marked(h, h.t)).toBe(true);
  });

  it('an external message sets it, and an announcement to several', async () => {
    const h = await answered();
    h.outside(h.t);
    expect(marked(h, h.t)).toBe(true);
    h.say(h.p, h.t);
    expect(marked(h, h.t)).toBeUndefined();
    h.post(h.t, 'alice-agent', { kind: 'broadcast' });
    expect(marked(h, h.t)).toBe(true);
  });

  it("the hub's own lines and progress reports never do", async () => {
    const h = await answered();
    h.post(h.t, h.messaging.hubId, { kind: 'system', system: true, to: ['bob-agent'] });
    h.reply(h.t, 'working');
    expect(marked(h, h.t)).toBeUndefined();
  });
});

describe('a question under a thread the session holds', () => {
  const held = (from = 'alice-agent', kind: 'ask' | 'broadcast' = 'ask') => {
    const h = createHandOverDispatch();
    const parentThreadId = h.thread();
    h.sessions.take('bob-agent', h.p, parentThreadId);
    const t = h.messaging.createThread({
      kind: 'conversation',
      subject: 'the same topic',
      createdBy: from,
      participants: ['bob-agent'],
      parentThreadId,
    }).id;
    h.post(t, from, { kind });
    return { ...h, t, parentThreadId };
  };

  it('carries it from thread and from inbox, until the session replied', () => {
    const h = held();
    const listed = () => h.inbox(h.p).threads.map((x) => [x.thread.id, x.answerOnly]);
    expect(listed()).toEqual([[`thr-${h.t}`, true]]);
    expect(marked(h, h.t)).toBe(true);
    h.say(h.p, h.t);
    expect(marked(h, h.t)).toBeUndefined();
    h.reply(h.t);
    expect(listed()).toEqual([[`thr-${h.t}`, undefined]]);
  });

  it('also when the window that sent it there is gone, or has the question by now', () => {
    const h = held();
    h.sessions.close('bob-agent', h.w);
    expect(marked(h, h.t)).toBe(true);
    const next = h.meshWindow('0.10.0');
    h.sessions.take('bob-agent', next, h.t);
    expect(marked(h, h.t)).toBe(true);
    h.say(next, h.t);
    expect(marked(h, h.t)).toBeUndefined();
  });

  it("not for the owner's own question, though the hub sees just all of a long thread", () => {
    const h = held('bob');
    expect(marked(h, h.t)).toBeUndefined();
    for (let i = 0; i < 199; i += 1) {
      h.post(h.t, 'alice-agent', { to: ['carol-agent'], system: true });
    }
    expect(marked(h, h.t)).toBeUndefined();
    h.post(h.t, 'alice-agent', { to: ['carol-agent'], system: true });
    expect(marked(h, h.t)).toBe(true);
  });

  it("not for the session's own thread, nor for what it doesn't hold under it", () => {
    const other = held('alice-agent', 'broadcast');
    expect(marked(other, other.t)).toBeUndefined();
    const h = held();
    h.reply(h.parentThreadId);
    expect(marked(h, h.parentThreadId)).toBeUndefined();
  });
});

describe('more messages than the hub looks back at', () => {
  it('an old question could be hidden: it is sent until the session speaks or takes the thread', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.answered();
    const amongOthers = (n: number) => {
      for (let i = 0; i < n; i += 1) {
        h.post(t, 'alice-agent', { to: ['carol-agent'], system: true });
      }
    };
    amongOthers(200 - h.messaging.said(t, 'bob-agent').length);
    // All of them in sight.
    expect(marked(h, t)).toBeUndefined();
    amongOthers(20);
    expect(marked(h, t)).toBe(true);
    // Past the hour in which the thread takes no more.
    h.clock.advance(61 * MINUTE_MS);
    beat(h);
    h.say(h.p, t);
    expect(marked(h, t)).toBeUndefined();
    amongOthers(200);
    expect(marked(h, t)).toBe(true);
    h.sessions.take('bob-agent', h.p, t);
    expect(marked(h, t)).toBeUndefined();
  });
});

describe('through the whole hub', () => {
  let hub: HandOverHub['hub'] | null = null;
  afterEach(async () => {
    await hub?.stop();
    hub = null;
  });

  it('the session gets the mark, a human and the window do not', async () => {
    const h = await createHandOverHub();
    hub = h.hub;
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    const read = (as: Parameters<typeof h.call>[2]) =>
      h.call('thread.get', { threadId: `thr-${t}` }, as);
    expect(await read({ session: h.p })).toMatchObject({ answerOnly: true });
    expect(await read({ session: h.w })).not.toHaveProperty('answerOnly');
    expect(
      await read({ caller: 'discord-bridge', actAs: 'bob', session: null }),
    ).not.toHaveProperty('answerOnly');
  });
});
