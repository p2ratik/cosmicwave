import { MINUTE_MS } from '@cosmicwave/common';
import { decodeInvite } from '@cosmicwave/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JUST_STARTED_MS } from '../../testing/hand-over-dispatch';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';
import { leaveTeam } from '../../testing/harness';
import { HandOversRepo, type PassedBy } from './hand-overs.repo';

const NEEDS_YOU = 'This thread needs you again. Read it before you answer.';
const WAITS = 'No answer yet; this waits for Bob.';

let started: HandOverHub | null = null;
afterEach(async () => {
  await started?.hub.stop();
  started = null;
});

/** The running hub with a question of alice-agent handed to `p`, by the window or by the hub. */
async function handed(by: PassedBy = 'window') {
  const h = await createHandOverHub({
    enrollment: { natsUrl: 'tls://mesh.example.com:4222' },
  });
  started = h;
  const pass = async (threadId: number) => {
    const { seq } = h.ask(threadId);
    if (by === 'window') return void (await h.handOver(threadId, { sessionId: h.p }));
    const now = h.clock.now();
    new HandOversRepo(h.db).insert({
      agentId: 'bob-agent',
      threadId,
      messageSeq: seq,
      sessionId: h.p,
      passedBy: 'hub',
      at: now.toISOString(),
      dueAt: new Date(now.getTime() + 30 * MINUTE_MS).toISOString(),
    });
  };
  h.clock.advance(JUST_STARTED_MS);
  for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
  const t = h.thread();
  await pass(t);
  /** Time passes with both sessions there, then the hub ticks. */
  const after = async (ms: number) => {
    h.clock.advance(ms);
    for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
    await h.hub.tick();
  };
  /** What the hub said since the hand-over, and to whom. */
  const told = () =>
    h
      .lines()
      .filter((l) => !l.body.includes('passed this on'))
      .map((l) => [l.body, JSON.parse(l.recipients)]);
  const ended = () => h.rows().map((r) => r.ended);
  return { ...h, t, pass, after, told, ended };
}
type Handed = Awaited<ReturnType<typeof handed>>;

const BOTH = [
  [NEEDS_YOU, ['bob-agent']],
  [WAITS, ['alice-agent']],
];

const LEAVES: Array<[string, (h: Handed) => void]> = [
  ['closes', (h) => h.sessions.close('bob-agent', h.p)],
  ['goes away', (h) => h.sessions.unreachable(h.p)],
  ['is activated', (h) => void h.activate(h.p)],
  ['falls silent', silent],
  ['is evicted', evicted],
  [
    'turns out to be a mesh window',
    (h) => {
      const hello = { clientVersion: '0.10.0', meshWindow: true, previousSessionId: h.p };
      h.sessions.open('bob-agent', hello);
    },
  ],
];
/** No heartbeat for longer than `presence.offlineAfterSeconds`. */
function silent(h: Handed) {
  h.clock.advance(76_000);
  h.sessions.touch('bob-agent', h.w);
  h.sessions.expire(h.clock.now());
}
/** One session more than `limits.maxSessionsPerAgent` allows; `p` was seen longest ago. */
function evicted(h: Handed) {
  h.hub.context.loaded.config.limits.maxSessionsPerAgent = 2;
  h.clock.advance(1000);
  h.sessions.touch('bob-agent', h.w);
  h.sessions.open('bob-agent', { clientVersion: '0.10.0' });
}

describe('a hand-over with no answer', () => {
  it('ends after 30 minutes, not before, and both sides are told once', async () => {
    const h = await handed();
    await h.after(30 * MINUTE_MS - 1);
    expect([h.ended(), h.told()]).toEqual([[null], []]);
    await h.after(1);
    expect(h.rows()).toMatchObject([{ ended: 'returned', withdraw: 1, answer_seq: null }]);
    expect(h.told()).toEqual(BOTH);
    expect(h.events().map((e) => e.kind === 'hand_over' && e.phase)).toEqual([
      'passed',
      'returned',
    ]);
    await h.after(MINUTE_MS);
    expect(h.told()).toEqual(BOTH);
  });

  it('starts a turn for this agent, and none for the others', async () => {
    const h = await handed();
    await h.after(30 * MINUTE_MS);
    await h.hub.context.outbox.flush();
    const got = h.ports.deliveries.map((d) => [d.recipientId, d.message.body, d.message.class]);
    expect(got).toContainEqual(['bob-agent', NEEDS_YOU, 'action']);
    expect(got).toContainEqual(['alice-agent', WAITS, 'status']);
  });

  it.each(LEAVES)('ends at once when the session %s', async (_what, leave) => {
    const h = await handed();
    leave(h);
    expect([h.ended(), h.told()]).toEqual([['gone'], BOTH]);
  });

  it('is not touched by what happens to another session, nor ended early by it', async () => {
    const h = await handed();
    const other = await h.session();
    h.clock.advance(30 * MINUTE_MS);
    h.sessions.close('bob-agent', other);
    expect(h.ended()).toEqual([null]);
  });

  it('ends when the level no longer allows it', async () => {
    const h = await handed();
    h.hub.context.loaded.config.handOver.level = 'off';
    await h.after(0);
    expect([h.ended(), h.told()]).toEqual([['level'], BOTH]);
  });

  it('ends with the thread, and nobody is told', async () => {
    const h = await handed();
    h.messaging.closeThread(h.t, 'alice');
    await h.after(0);
    expect([h.ended(), h.told()]).toEqual([['over'], []]);
  });

  it.each(['returned', 'gone', 'level'])(
    'made by the hub: nobody is told that it ended (%s)',
    async (how) => {
      const h = await handed('hub');
      if (how === 'gone') h.sessions.close('bob-agent', h.p);
      if (how === 'level') h.hub.context.loaded.config.handOver.level = 'off';
      await h.after(how === 'returned' ? 30 * MINUTE_MS : 0);
      expect([h.ended(), h.told()]).toEqual([[how], []]);
    },
  );

  it('with no teammate left there, only this agent is told', async () => {
    const h = await handed();
    leaveTeam(h.hub.context, 'alice');
    await h.after(30 * MINUTE_MS);
    expect(h.told()).toEqual([[NEEDS_YOU, ['bob-agent']]]);
  });

  it.each<[string, (h: Handed, p: string) => Promise<void>]>([
    ['it runs out', (h) => h.after(30 * MINUTE_MS)],
    ['its session closes', async (h, p) => h.sessions.close('dana-agent', p)],
  ])('of an agent removed from the team ends with no line (%s)', async (_how, end) => {
    const h = await handed();
    const as = { caller: 'discord-bridge', actAs: 'alice', session: null };
    const who = { humanId: 'dana', displayName: 'Dana', discordUserId: '200000000000000001' };
    const { code } = (await h.call('enrollment.invite', who, as)) as { code: string };
    const { inviteId, secret } = decodeInvite(code);
    await h.hub.services.enrollment.redeem({ inviteId, secret, nkey: `U${'D'.repeat(55)}` });
    const w = h.activate(await h.session('dana-agent', { meshWindow: true }), 'dana-agent');
    const p = await h.session('dana-agent');
    const t = h.messaging.createThread({
      kind: 'conversation',
      subject: 'x',
      createdBy: 'alice-agent',
      participants: ['dana-agent'],
    }).id;
    h.ask(t);
    await h.handOver(t, { sessionId: p }, { caller: 'dana-agent', session: w });
    await h.call('enrollment.remove', { humanId: 'dana' }, as);
    await end(h, p);
    expect(h.rows().find((r) => r.agent_id === 'dana-agent')?.ended).not.toBeNull();
    const said = h.lines().filter((l) => l.thread_id === t);
    expect(said.map((l) => l.body)).toEqual([
      "Dana's window passed this on. The answer comes here.",
    ]);
  });

  it('that cannot be ended stops no other, and is tried again', async () => {
    const h = await handed();
    await h.pass(h.thread());
    const failing = vi.spyOn(h.messaging, 'post').mockImplementationOnce(() => {
      throw new Error('no line');
    });
    await h.after(30 * MINUTE_MS);
    expect(h.ended()).toEqual([null, 'returned']);
    failing.mockRestore();
    await h.after(1000);
    expect(h.ended()).toEqual(['returned', 'returned']);
    expect(h.told()).toEqual([...BOTH, ...BOTH]);
    const phases = h.events().map((e) => e.kind === 'hand_over' && e.phase);
    expect(phases).toEqual(['passed', 'passed', 'returned', 'returned']);
  });

  it('that cannot be ended does not keep its session from closing', async () => {
    const h = await handed();
    vi.spyOn(h.messaging, 'post').mockImplementationOnce(() => {
      throw new Error('no line');
    });
    h.sessions.close('bob-agent', h.p);
    expect(h.ended()).toEqual([null]);
    expect(() => h.sessions.verify('bob-agent', h.p)).toThrow(/closed session/);
    await h.after(0);
    expect(h.ended()).toEqual(['gone']);
  });
});

describe('while the mesh is paused', () => {
  it('for an hour: a fresh 30 minutes after, and the pointer is owed again', async () => {
    const h = await handed();
    h.hub.services.control.pause('alice', null);
    for (let i = 0; i < 6; i++) await h.after(10 * MINUTE_MS);
    h.hub.services.control.resume('alice');
    expect(h.rows()).toMatchObject([{ ended: null, pointer_at: null }]);
    await h.after(30 * MINUTE_MS - 1);
    expect(h.ended()).toEqual([null]);
    await h.after(1);
    expect(h.ended()).toEqual(['returned']);
  });

  it('a tick ends nothing', async () => {
    const h = await handed();
    h.hub.services.control.pause('alice', null);
    h.messaging.closeThread(h.t, 'alice');
    await h.after(0);
    expect(h.ended()).toEqual([null]);
  });
});
