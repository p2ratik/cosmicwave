import { afterEach, describe, expect, it } from 'vitest';
import type { As, HandOverHub } from '../../testing/hand-over-hub';
import { createHandOverHub } from '../../testing/hand-over-hub';

let open: HandOverHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async (overrides?: Record<string, unknown>) => {
  open = await createHandOverHub(overrides);
  return open;
};

interface Attempt {
  /** The thread; one question from alice-agent when left out. */
  thread?: number;
  /** The session named; bob's private one when left out. */
  to?: string;
  atMost?: 'off' | 'answer';
  as?: As;
}

/** The attempt is refused with that sentence, and leaves no trace. */
async function refused(h: HandOverHub, attempt: Attempt, why: RegExp | object) {
  let t = attempt.thread;
  if (t === undefined) {
    t = h.thread();
    h.ask(t);
  }
  const before = h.db.all('SELECT id FROM messages').length;
  const params = {
    sessionId: attempt.to ?? h.p,
    ...(attempt.atMost ? { atMost: attempt.atMost } : {}),
  };
  const call = h.handOver(t, params, attempt.as);
  if (why instanceof RegExp) {
    await expect(call).rejects.toMatchObject({
      code: 'forbidden',
      message: expect.stringMatching(why),
    });
  } else await expect(call).rejects.toMatchObject(why);
  expect(h.rows()).toEqual([]);
  expect(h.events()).toEqual([]);
  expect(h.db.all('SELECT id FROM messages')).toHaveLength(before);
}

type Case = [string, (h: HandOverHub) => Promise<Attempt> | Attempt, RegExp];

describe('who may hand over', () => {
  it.each<Case>([
    ['a private session', (h) => ({ as: { session: h.p } }), /Only the active mesh window/],
    [
      'an active session that is not the window',
      async (h) => ({ as: { session: h.activate(await h.session()) } }),
      /Only the active mesh window/,
    ],
    [
      'a window that is not activated',
      async (h) => ({ as: { session: await h.session('bob-agent', { meshWindow: true }) } }),
      /Only the active mesh window/,
    ],
    [
      'an older window',
      async (h) => {
        const old = { clientVersion: '0.9.0', meshWindow: true };
        return { as: { session: h.activate(await h.session('bob-agent', old)) } };
      },
      /too old to hand over/,
    ],
    [
      "another agent's window, though it takes part in the thread",
      async (h) => {
        const session = await h.session('alice-agent', { meshWindow: true });
        h.activate(session, 'alice-agent');
        return { as: { caller: 'alice-agent', session } };
      },
      /You opened this thread/,
    ],
  ])('refuses %s', async (_who, arrange, why) => {
    const h = await start();
    await refused(h, await arrange(h), why);
  });

  it.each<[string, (h: HandOverHub) => Promise<As> | As, object]>([
    [
      'the bridge acting as the human who owns the agent',
      () => ({ caller: 'discord-bridge', actAs: 'bob', session: null }),
      { code: 'forbidden', message: 'humans may not call session.hand_over' },
    ],
    [
      'the bridge acting as the agent',
      () => ({ caller: 'discord-bridge', actAs: 'bob-agent', session: null }),
      { code: 'forbidden' },
    ],
    [
      'a service',
      (h) => ({ caller: 'hermes', session: h.w }),
      { code: 'forbidden', message: 'services may not call session.hand_over' },
    ],
    [
      'an agent with the session of another',
      (h) => ({ caller: 'alice-agent', session: h.w }),
      { code: 'not_found' },
    ],
    ['an agent without a session', () => ({ session: null }), { code: 'invalid_request' }],
  ])('the router refuses %s, for the undo too', async (_who, as, why) => {
    const h = await start();
    const who = await as(h);
    await refused(h, { as: who }, why);
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await expect(h.undo(t, who)).rejects.toMatchObject({ code: (why as { code: string }).code });
    expect(h.rows()).toMatchObject([{ ended: null }]);
  });

  it('costs a call of the agent: past the burst it is refused', async () => {
    const h = await start({ limits: { rpcBurst: 4, rpcPerMinute: 1 } });
    const t = h.thread();
    h.ask(t);
    // The two sessions' hellos took two.
    await h.handOver(t);
    await h.undo(t);
    await refused(h, { thread: t }, { code: 'rate_limited' });
  });
});

describe('to whom', () => {
  it.each<Case>([
    [
      "another agent's session",
      async (h) => ({ to: await h.session('alice-agent') }),
      /No open session of your human has that id/,
    ],
    ['a session nobody has', () => ({ to: 's-000000000000' }), /No open session of your human/],
    [
      'an active one',
      async (h) => ({ to: h.activate(await h.session()) }),
      /That session is active on the mesh/,
    ],
    [
      'a window',
      async (h) => ({ to: await h.session('bob-agent', { meshWindow: true }) }),
      /A mesh window cannot be handed a thread/,
    ],
    ['the window itself', (h) => ({ to: h.w }), /A mesh window cannot be handed a thread/],
    [
      'one that is away',
      (h) => {
        h.sessions.unreachable(h.p);
        return {};
      },
      /cannot be reached now/,
    ],
    [
      'a closed one',
      (h) => {
        h.sessions.close('bob-agent', h.p);
        return {};
      },
      /No open session of your human/,
    ],
  ])('refuses %s', async (_whom, arrange, why) => {
    const h = await start();
    await refused(h, await arrange(h), why);
  });
});

describe('what', () => {
  const opened =
    (kind: Parameters<HandOverHub['thread']>[0], ask: Parameters<HandOverHub['ask']>[1]) =>
    (h: HandOverHub) => {
      const thread = h.thread(kind);
      h.ask(thread, ask);
      return { thread };
    };
  const NO_QUESTION = /Only a question from a teammate/;
  it.each<Case>([
    ['an external thread', opened('conversation', { trust: 'external' }), NO_QUESTION],
    ['a broadcast', opened('conversation', { kind: 'broadcast' }), NO_QUESTION],
    ['a plan', opened('planning', { kind: 'plan' }), NO_QUESTION],
    ['a review', opened('task', { kind: 'review' }), NO_QUESTION],
    ['an event', opened('event', { kind: 'event' }), NO_QUESTION],
    ['an escalation', opened('escalation', { kind: 'escalation' }), NO_QUESTION],
    ['a task', opened('task', { kind: 'task' }), NO_QUESTION],
    [
      'a thread another open session holds',
      async (h) => {
        const thread = h.thread();
        h.ask(thread);
        h.sessions.take('bob-agent', await h.session(), thread);
        return { thread };
      },
      /leave the answer to that session, or ask your human if it is gone\./,
    ],
    [
      'a thread another open session holds through its parent',
      async (h) => {
        const parent = h.thread();
        h.sessions.take('bob-agent', await h.session(), parent);
        const thread = h.thread('conversation', parent);
        h.ask(thread);
        return { thread };
      },
      /leave the answer to that session, or ask your human if it is gone\./,
    ],
    [
      'a thread with nothing unanswered',
      async (h) => {
        const thread = h.thread();
        h.ask(thread);
        await h.call('message.send', { kind: 'reply', threadId: `thr-${thread}`, body: 'done' });
        return { thread };
      },
      /finds no message here/,
    ],
    [
      'a question to somebody else',
      (h) => {
        const thread = h.messaging.createThread({
          kind: 'conversation',
          subject: 'x',
          createdBy: 'alice-agent',
          participants: ['carol-agent'],
        }).id;
        h.ask(thread);
        return { thread };
      },
      /finds no message here/,
    ],
    [
      'anything while paused',
      (h) => {
        h.hub.services.control.pause('alice', null);
        return {};
      },
      /The mesh is paused/,
    ],
    ['anything the laptop turned off', () => ({ atMost: 'off' }), /off on this laptop/],
  ])('refuses %s', async (_what, arrange, why) => {
    const h = await start();
    await refused(h, await arrange(h), why);
  });

  it("refuses everything when the team turned it off; atMost above the team's level changes nothing", async () => {
    const h = await start({ handOver: { level: 'off' } });
    await refused(h, {}, /off for this team/);
    await refused(h, { atMost: 'answer' }, /off for this team/);
  });

  it('a thread that does not exist', async () => {
    const h = await start();
    await refused(h, { thread: 99 }, { code: 'not_found' });
  });
});
