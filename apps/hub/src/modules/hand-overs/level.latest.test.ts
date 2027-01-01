import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { describe, expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { joinTeam, leaveTeam } from '../../testing/harness';
import { createDispatchHarness, type DispatchHarness } from '../../testing/services';
import { tellLevel } from './level';

/** The next hub over the same database starts with that level, after `before` changed something. */
function start(level: HandOverLevel, last?: DispatchHarness, before = (_: DispatchHarness) => {}) {
  const kept = last && { db: last.ctx.db, clock: last.clock };
  const h = createDispatchHarness(testTeamConfig({ handOver: { level } }), kept);
  before(h);
  tellLevel(h.ctx, h);
  return h;
}
/** A team that has used its hub, with hand-overs off. */
function team() {
  const h = start('off');
  h.presence.touch('bob-agent');
  return h;
}
/** Bob's mesh window connects and gets what waited for it: the notices among that. */
async function notices(h: DispatchHarness) {
  const { id } = h.sessions.open('bob-agent', {
    clientVersion: '0.10.0',
    meshWindow: true,
  }).session;
  h.sessions.activate('bob-agent', id, 'mesh window');
  await h.outbox.flush();
  return h.transport.batches
    .flat()
    .filter((m) => m.body.startsWith("The team's hand-over level is now"));
}
/** The threads of those notices. */
const received = async (h: DispatchHarness) => (await notices(h)).map((m) => m.threadId);

it('an agent that was away over off, answer and off gets nothing', async () => {
  const last = start('off', start('answer', team()));
  expect(await received(last)).toEqual([]);
  expect(last.messaging.unreadThreadCount('bob-agent')).toBe(0);
});

it('an agent that was away over answer, off and answer gets one notice, the last', async () => {
  const last = start('answer', start('off', start('answer', team())));
  expect(await received(last)).toEqual(['thr-2']);
});

it('an agent that got the first notice is told of the second rise', async () => {
  const first = start('answer', team());
  expect(await received(first)).toEqual(['thr-1']);
  expect(await received(start('answer', start('off', first)))).toEqual(['thr-2']);
});

it('a restart with the same level keeps the notice for an agent that is away', async () => {
  expect(await received(start('answer', start('answer', team())))).toEqual(['thr-1']);
});

it('an agent that was off the team when the level fell gets nothing when it is back', async () => {
  const lowered = start('off', start('answer', team()), (h) => leaveTeam(h.ctx, 'bob'));
  expect(await received(start('off', lowered))).toEqual([]);
});

it('a notice that is out of date can still be read in its thread', () => {
  const last = start('off', start('answer', team()));
  expect(last.messaging.opening(1)?.body).toContain('is now **answer**');
  expect(last.messaging.participants(1)).toContain('bob-agent');
});

describe('the level falls from work to answer', () => {
  const NOW = "The team's hand-over level is now **answer** (it was work). Your mesh window may";

  it.each<[string, HandOverLevel[], string]>([
    ['work, answer', ['work', 'answer'], 'thr-2'],
    ['answer, work, answer', ['answer', 'work', 'answer'], 'thr-3'],
  ])(
    'an agent that was away over %s gets one notice, for answer',
    async (_levels, levels, thread) => {
      const last = levels.reduce((h, level) => start(level, h), team());
      const got = await notices(last);
      expect(got.map((m) => m.threadId)).toEqual([thread]);
      expect(got[0]?.body.startsWith(NOW)).toBe(true);
      expect(got[0]?.body).not.toContain('tasks');
    },
  );

  it('only who missed the notice gets one', async () => {
    const first = start('work', team());
    expect(await received(first)).toEqual(['thr-1']);
    const last = start('answer', first);
    expect(last.messaging.participants(2)).toEqual(
      expect.arrayContaining(['alice-agent', 'carol-agent']),
    );
    expect(last.messaging.participants(2)).not.toContain('bob-agent');
    expect(await received(last)).toEqual([]);
  });

  it('nobody missed it: nothing is posted, and a restart posts nothing', async () => {
    const first = start('work', team());
    for (const id of ['alice-agent', 'bob-agent', 'carol-agent']) {
      first.messaging.markRead(id, [first.messaging.opening(1)?.id ?? '']);
    }
    const last = start('answer', start('answer', first));
    expect(last.messaging.unreadThreadCount('alice-agent')).toBe(0);
    expect(() => last.messaging.thread(2)).toThrow();
  });

  it('then to off: nothing', async () => {
    const last = start('off', start('answer', start('work', team())));
    expect(await received(last)).toEqual([]);
  });

  it('an agent that joined since, or left the team, gets none', async () => {
    const last = start('answer', start('work', team()), (h) => {
      joinTeam(h.ctx, 'dana');
      leaveTeam(h.ctx, 'bob');
    });
    const told = last.messaging.participants(2);
    for (const id of ['bob-agent', 'dana-agent']) expect(told).not.toContain(id);
  });
});

it('an agent that was away over answer and work is told of questions too', async () => {
  const [notice] = await notices(start('work', start('answer', team())));
  expect(notice?.threadId).toBe('thr-2');
  expect(notice?.body).toContain("may now pass teammates' questions");
  expect(notice?.body).toContain("may now also pass teammates' tasks");
});
