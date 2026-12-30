import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { leaveTeam } from '../../testing/harness';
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
/** Bob's mesh window connects and gets what waited for it: the threads of the notices among that. */
async function received(h: DispatchHarness) {
  const { id } = h.sessions.open('bob-agent', {
    clientVersion: '0.10.0',
    meshWindow: true,
  }).session;
  h.sessions.activate('bob-agent', id, 'mesh window');
  await h.outbox.flush();
  return h.transport.batches
    .flat()
    .filter((m) => m.body.startsWith("The team's hand-over level is now"))
    .map((m) => m.threadId);
}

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

it('a level that was kept without its notice still reads', () => {
  const first = team();
  first.ctx.db.run(`UPDATE settings SET value = '"answer"' WHERE key = 'hand_over_level'`);
  const next = start('answer', first);
  expect(next.messaging.opening(1)).toBeNull();
  expect(start('answer', start('off', next)).messaging.opening(1)).not.toBeNull();
});
