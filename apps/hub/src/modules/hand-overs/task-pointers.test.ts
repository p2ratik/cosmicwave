import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

const WORK = testTeamConfig({ handOver: { level: 'work' } });
const AT = '2026-10-16T09:00:00.000Z';

/** A row of a task handed to `p`, whose pointer the hub owes a window with that plugin. */
function owed(version: string) {
  const h = createHandOverDispatch(WORK);
  h.sessions.close('bob-agent', h.w);
  const window = h.meshWindow(version);
  const t = h.thread();
  const row = h.repo.insert({
    ...{ agentId: 'bob-agent', threadId: t, messageSeq: h.place(h.ask(t).id), sessionId: h.p },
    ...{ passedBy: 'window', at: AT, taskId: 7 },
    dueAt: new Date(h.clock.now().getTime() + 30 * MINUTE_MS).toISOString(),
  });
  if (!row) throw new Error('no row');
  return { ...h, window, t, id: row.id };
}

describe("the hub's own pointer to a task", () => {
  it('says that it is a task', async () => {
    const h = owed('0.11.0');
    await h.tick();
    expect(h.transport.relays.map((r) => r.relay.handOver)).toEqual([
      { returnMinutes: 30, task: true },
    ]);
    expect(h.row(h.t).pointer_at).not.toBeNull();
  });

  it('does not go to an older window, which would call it a question', async () => {
    const h = owed('0.10.0');
    await h.tick();
    expect(h.transport.relays).toEqual([]);
    expect(h.row(h.t)).toMatchObject({ ended: null, pointer_at: null });
  });

  it('refused by the window after the session took the task on by an earlier one: nothing ends', async () => {
    const h = owed('0.11.0');
    h.transport.relayAnswer = async () => {
      h.repo.takeOn(h.id, AT);
      return { forwarded: false, reason: 'not allowed on this laptop' };
    };
    await h.tick();
    expect(h.row(h.t)).toMatchObject({ ended: null, taken_at: AT });
    await h.tick();
    expect(h.transport.relays).toHaveLength(1);
  });
});

describe('a task that was taken on', () => {
  it('while its pointer was owed again: the pointer does not go', async () => {
    const h = owed('0.11.0');
    await h.tick();
    expect(h.transport.relays).toHaveLength(1);
    h.control.pause('alice', null);
    await h.tick();
    expect(h.row(h.t).pointer_at).toBeNull();
    h.repo.takeOn(h.id, AT);
    h.control.resume('alice');
    await h.tick();
    expect(h.transport.relays).toHaveLength(1);
    expect(h.row(h.t).ended).toBeNull();
  });

  it('survives a hub restart, which owes no pointer and brings no time limit back', async () => {
    const h = owed('0.11.0');
    await h.tick();
    h.repo.takeOn(h.id, AT);
    const before = h.row(h.t);
    const next = await h.restart(0, WORK);
    expect(h.row(h.t)).toEqual(before);
    for (const at of [31 * MINUTE_MS, 300 * MINUTE_MS]) {
      h.clock.advance(at);
      next.sessions.touch('bob-agent', h.p);
      next.sessions.touch('bob-agent', h.window);
      await h.tick(next);
    }
    expect(h.row(h.t)).toEqual(before);
    expect(next.transport.relays).toEqual([]);
  });
});

describe('a hub that starts with a lower level', () => {
  it('ends the row of a task, and leaves the one of a question', async () => {
    const h = owed('0.11.0');
    const t = h.thread();
    h.insert(t, h.ask(t).id, 'window');
    await h.restart(0, testTeamConfig({ handOver: { level: 'answer' } }));
    expect([h.row(h.t).ended, h.row(t).ended]).toEqual(['level', null]);
  });
});
